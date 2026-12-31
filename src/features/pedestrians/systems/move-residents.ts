import { all, type Entity, type World } from '@forge-ecs/core';
import { CrowdBody, type CrowdCorridor } from '@forge-ecs/crowd';
import { Position } from '@forge-ecs/movement';
import { WaitingAt } from '../../transit/relations/passenger-relations';
import { ResidentData } from '../components/resident-data';
import type { CityMap, Point2 } from '../../../shared/contracts';
import type {
  PedestrianRuntimeContext,
  PedestrianRuntimePolicies,
} from '../pedestrian-runtime-contract';
import { pedestrianRadius, queueSlotPosition } from '../utils/pedestrian-crowd';
import {
  observePedestrianAttempt,
  resetPedestrianStallTimer,
} from '../recovery/pedestrian-recovery';
import {
  directionOnPolyline,
  getBlockEntranceNodeIds,
  getResidentWalkPath,
  getStopQueueMaxDistance,
  rotationYFromPlanarDirection,
} from '../utils/pedestrian-routes';
import { beginNextTrip } from '../trip/travel-choice';
import {
  findSafeBuildingExitPosition,
  relocateStalledResident,
} from '../recovery/sidewalk-placement';
export function moveResidents(
  context: PedestrianRuntimeContext,
  world: World,
  map: CityMap,
  dt: number,
  policies: PedestrianRuntimePolicies,
): void {
  const { isCrosswalkSafe, getCachedBusRoutePoints, seededSpeedMultiplier } = policies;
  const residents = [...world.query(all(Position, ResidentData)).iterate()].sort(
    (left, right) =>
      Number(context.waitWatchdog.isRecovering(right.id)) -
        Number(context.waitWatchdog.isRecovering(left.id)) || left.id - right.id,
  );
  context.exposedResidents.length = 0;
  for (const residentEntity of context.residentEntities) {
    if (!residentEntity.isAlive) {
      context.pedestrianCrowd.remove(residentEntity);
      continue;
    }
    residentEntity.ref(CrowdBody).priority = context.waitWatchdog.isRecovering(residentEntity.id)
      ? 1
      : 0;
    const stage = residentEntity.read(ResidentData).stage;
    if (
      stage === 'riding' ||
      stage === 'inside-building' ||
      residentEntity.read(ResidentData).recoveryFadeRemaining > 0
    ) {
      context.pedestrianCrowd.remove(residentEntity);
    } else {
      context.pedestrianCrowd.update(residentEntity);
    }
  }

  for (const entity of residents) {
    const resident = entity.read(ResidentData);
    if (resident.stage !== 'waiting' && resident.stage !== 'curb-wait') {
      continue;
    }
    const stop = resident.stage === 'waiting' ? map.stops[resident.originStopIndex] : undefined;
    const crosswalk =
      resident.stage === 'curb-wait' ? context.crosswalksById.get(resident.crosswalkId) : undefined;
    const anchor =
      stop?.platformPosition ?? context.nodesById.get(resident.currentNodeId)?.position;
    if (!anchor || (!stop && !crosswalk)) {
      continue;
    }
    let tangent: Point2;
    if (stop) {
      tangent = directionOnPolyline(getCachedBusRoutePoints(context, map, stop.routeIndex), 0);
    } else {
      const path = getResidentWalkPath(context, resident);
      const nextNode = context.nodesById.get(path[1] ?? '');
      const currentNode = context.nodesById.get(resident.currentNodeId);
      if (!currentNode || !nextNode) {
        continue;
      }
      const directionX = nextNode.position.x - currentNode.position.x;
      const directionY = nextNode.position.y - currentNode.position.y;
      const length = Math.max(0.0001, Math.hypot(directionX, directionY));
      tangent = { x: directionX / length, y: directionY / length };
    }
    const radius = pedestrianRadius(context.runtime.seed, entity.id);
    const queueId = stop?.id ?? crosswalk?.id;
    if (!queueId) {
      continue;
    }
    const slot = context.pedestrianQueueSlots.acquire(queueId, entity.id);
    const maxDistance = stop ? getStopQueueMaxDistance(map, anchor, tangent) : 1.7;
    const slotPosition = queueSlotPosition(anchor, tangent, slot, radius, maxDistance);
    if (!slotPosition) {
      continue;
    }
    const position = entity.ref(Position);
    const maxMoveDistance = context.runtime.residentWalkSpeed * resident.speedMultiplier * dt;
    const queueMovement = boundedMovement(position, slotPosition, maxMoveDistance);
    const resolvedSlot = resolvePedestrianMovement(
      context,
      entity,
      queueMovement,
      {
        origin: anchor,
        tangent: { x: -tangent.x, y: -tangent.y },
        halfWidth: 0.72,
        maxLateralAdjustment: Math.min(0.1, maxMoveDistance),
        preferredSide: 1,
      },
      context.waitWatchdog.isRecovering(entity.id),
    );
    const queueMoveX = resolvedSlot.x - position.x;
    const queueMoveY = resolvedSlot.y - position.y;
    position.x = resolvedSlot.x;
    position.y = resolvedSlot.y;
    if (Math.hypot(queueMoveX, queueMoveY) > 0.0001) {
      entity.ref(ResidentData).rotationY = rotationYFromPlanarDirection({
        x: queueMoveX,
        y: queueMoveY,
      });
    }
    context.pedestrianCrowd.update(entity);
    context.spatial.update(entity);
  }

  for (const entity of residents) {
    const resident = entity.ref(ResidentData);

    if (resident.recoveryFadeRemaining > 0) {
      const recoveryStep = observePedestrianAttempt(resident, 0, 0, dt);
      if (recoveryStep === 'relocate') {
        if (!relocateStalledResident(context, map, entity, policies.nextRandom)) {
          resident.recoveryFadeRemaining = Math.min(0.001, Math.max(dt, 0.001));
          context.pedestrianCrowd.remove(entity);
          context.spatial.remove(entity);
        }
      }
      continue;
    }

    const isWalking =
      resident.stage === 'walking-to-stop' ||
      resident.stage === 'walking-to-destination' ||
      resident.stage === 'crossing';
    if (!isWalking) {
      resetPedestrianStallTimer(resident);
    }

    if (resident.stage === 'curb-wait') {
      resident.curbWaitRemaining = Math.max(0, resident.curbWaitRemaining - dt);

      if (
        resident.curbWaitRemaining > 0 ||
        !isCrosswalkSafe(
          context,
          map,
          resident.crosswalkId,
          context.waitWatchdog.isRecovering(entity.id),
        )
      ) {
        continue;
      }

      resident.stage = 'crossing';
      context.pedestrianQueueSlots.release(resident.crosswalkId, entity.id);
    }

    if (
      resident.stage !== 'walking-to-stop' &&
      resident.stage !== 'walking-to-destination' &&
      resident.stage !== 'crossing'
    ) {
      if (resident.stage === 'inside-building') {
        resident.buildingDwellRemaining = Math.max(0, resident.buildingDwellRemaining - dt);
        if (resident.buildingDwellRemaining <= 0) {
          const exit = findSafeBuildingExitPosition(context, entity);
          if (exit) {
            beginNextTrip(context, entity, map, policies, exit);
          } else {
            resident.buildingDwellRemaining = dt;
          }
        }
        continue;
      }
      if (resident.stage === 'arrived') {
        resident.arrivalDelay -= dt;

        if (resident.arrivalDelay <= 0) {
          beginNextTrip(context, entity, map, policies);
        }
      }
      continue;
    }

    const targetNode = context.nodesById.get(resident.targetNodeId);

    if (!targetNode) {
      resident.stage = 'unreachable';
      continue;
    }

    const path = getResidentWalkPath(context, resident);

    if (path.length < 2) {
      resident.stage = 'unreachable';
      continue;
    }

    const nextNode = context.nodesById.get(path[1] ?? '');

    if (!nextNode) {
      resident.stage = 'unreachable';
      continue;
    }

    const nextEdge = context.walkEdgesByPair.get(`${resident.currentNodeId}>${nextNode.id}`);

    if (nextEdge?.crosswalkId && resident.stage !== 'crossing') {
      if (resident.crosswalkId !== nextEdge.crosswalkId) {
        resident.crosswalkId = nextEdge.crosswalkId;
        resident.curbWaitRemaining = 0.9;
        resident.resumeStage = resident.stage;
        resident.stage = 'curb-wait';
        context.pedestrianQueueSlots.acquire(resident.crosswalkId, entity.id);
        continue;
      }

      if (
        !isCrosswalkSafe(
          context,
          map,
          nextEdge.crosswalkId,
          context.waitWatchdog.isRecovering(entity.id),
        )
      ) {
        continue;
      }

      resident.stage = 'crossing';
    }

    const position = entity.ref(Position);
    const fromNode = context.nodesById.get(resident.currentNodeId);
    if (!fromNode) {
      resident.stage = 'unreachable';
      continue;
    }
    const segmentX = nextNode.position.x - fromNode.position.x;
    const segmentY = nextNode.position.y - fromNode.position.y;
    const segmentLength = Math.max(0.0001, Math.hypot(segmentX, segmentY));
    const direction = { x: segmentX / segmentLength, y: segmentY / segmentLength };
    const currentAlong = Math.max(
      0,
      Math.min(
        segmentLength,
        (position.x - fromNode.position.x) * direction.x +
          (position.y - fromNode.position.y) * direction.y,
      ),
    );
    const desiredAlong = Math.min(
      segmentLength,
      currentAlong + context.runtime.residentWalkSpeed * resident.speedMultiplier * dt,
    );
    const maximumMove = context.runtime.residentWalkSpeed * resident.speedMultiplier * dt;
    const normal = { x: -direction.y, y: direction.x };
    const currentLateral =
      (position.x - fromNode.position.x) * normal.x + (position.y - fromNode.position.y) * normal.y;
    const lateralLimit = Math.min(0.1, maximumMove);
    const lateralMove = clamp(0.28 - currentLateral, -lateralLimit, lateralLimit);
    const forwardMove = Math.min(
      desiredAlong - currentAlong,
      Math.sqrt(Math.max(0, maximumMove * maximumMove - lateralMove * lateralMove)),
    );
    const desiredMovement = {
      x: direction.x * forwardMove + normal.x * lateralMove,
      y: direction.y * forwardMove + normal.y * lateralMove,
    };
    const resolved = resolvePedestrianMovement(
      context,
      entity,
      desiredMovement,
      {
        origin: fromNode.position,
        tangent: direction,
        halfWidth: 0.72,
        maxLateralAdjustment: lateralLimit,
      },
      context.waitWatchdog.isRecovering(entity.id),
      direction,
      maximumMove,
    );
    const previousPosition = { x: position.x, y: position.y };
    position.x = resolved.x;
    position.y = resolved.y;
    const displacementX = resolved.x - previousPosition.x;
    const displacementY = resolved.y - previousPosition.y;
    const recoveryStep = observePedestrianAttempt(
      resident,
      Math.hypot(desiredMovement.x, desiredMovement.y),
      Math.hypot(displacementX, displacementY),
      dt,
    );
    if (recoveryStep === 'fadeout') {
      context.pedestrianCrowd.remove(entity);
      context.spatial.remove(entity);
      const exposedIndex = context.exposedResidents.indexOf(entity);
      if (exposedIndex >= 0) {
        context.exposedResidents.splice(exposedIndex, 1);
      }
      continue;
    }
    if (Math.hypot(displacementX, displacementY) > 0.0001) {
      resident.rotationY = rotationYFromPlanarDirection({ x: displacementX, y: displacementY });
    }
    context.pedestrianCrowd.update(entity);
    context.spatial.update(entity);
    const resolvedAlong =
      (resolved.x - fromNode.position.x) * direction.x +
      (resolved.y - fromNode.position.y) * direction.y;
    const remaining = segmentLength - resolvedAlong;

    if (remaining <= 0.045) {
      resident.currentNodeId = nextNode.id;
      resident.nextWalkNodeId = '';

      if (resident.stage === 'crossing') {
        resident.stage = resident.resumeStage;
        resident.crosswalkId = '';
      }

      if (resident.currentNodeId !== resident.targetNodeId) {
        continue;
      }

      if (resident.stage === 'walking-to-stop') {
        const stopEntity = context.stopEntities[resident.originStopIndex];

        if (stopEntity) {
          resident.stage = 'waiting';
          resident.queueSequence = context.sequence++;
          entity.link(WaitingAt, stopEntity);
          const stop = map.stops[resident.originStopIndex];
          if (stop) {
            context.pedestrianQueueSlots.acquire(stop.id, entity.id);
          }
        }
      } else {
        resident.currentPurpose = resident.tripIntent;
        if (resident.currentPurpose === 'park') {
          resident.stage = 'arrived';
          resident.arrivalDelay = 2.5;
        } else {
          resident.stage = 'inside-building';
          context.pedestrianCrowd.remove(entity);
          const building = map.blocks.find(
            (block) =>
              block.kind !== 'park' &&
              getBlockEntranceNodeIds(block).includes(resident.destinationNodeId),
          );
          if (building) {
            position.x = building.center.x;
            position.y = building.center.y;
          }
          resident.buildingDwellRemaining =
            3 + seededSpeedMultiplier(context.runtime.seed, entity.id, 0xb11d, 0, 1) * 5;
        }
        resident.tripCount++;
        context.completedTrips++;

        if (resident.currentTripAlighted) {
          resident.completedTransitTrips++;
          context.completedTransitTrips++;
          resident.currentTripAlighted = false;
        }
      }
    }
  }
}

function resolvePedestrianMovement(
  context: PedestrianRuntimeContext,
  entity: Entity,
  desiredMovement: Point2,
  corridor: CrowdCorridor,
  recovering: boolean,
  recoveryDirection?: Point2,
  maximumMove = Math.hypot(desiredMovement.x, desiredMovement.y),
): Point2 {
  const request = {
    desiredMovement,
    maxLateralAdjustment: corridor.maxLateralAdjustment,
    corridor,
  };
  const resolved = context.pedestrianCrowd.resolve(entity, request);
  let movement = resolved.movement;

  if (recovering && resolved.blockedReason === 'neighbor' && recoveryDirection && maximumMove > 0) {
    const retreat = context.pedestrianCrowd.resolve(entity, {
      ...request,
      desiredMovement: {
        x: -recoveryDirection.x * maximumMove,
        y: -recoveryDirection.y * maximumMove,
      },
    });
    if (retreat.blockedReason === 'none') {
      movement = retreat.movement;
    }
  }

  const position = entity.read(Position);
  return { x: position.x + movement.x, y: position.y + movement.y };
}

function boundedMovement(from: Point2, to: Point2, maximumDistance: number): Point2 {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const length = Math.hypot(x, y);
  const scale = length > maximumDistance && length > 0 ? maximumDistance / length : 1;
  return { x: x * scale, y: y * scale };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
