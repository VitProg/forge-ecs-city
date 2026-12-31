import { Position } from '@forge-ecs/movement';
import type { Entity } from '@forge-ecs/core';
import { OnBus, WaitingAt } from '../../transit/relations/passenger-relations';
import { ResidentData } from '../components/resident-data';
import type { CityMap, Point2 } from '../../../shared/contracts';
import type { PedestrianRuntimeContext } from '../pedestrian-runtime-contract';
import { pedestrianRadius, pedestrianSeparation } from '../utils/pedestrian-crowd';
import { resetPedestrianRecoveryRoute } from './pedestrian-recovery';
import { distance } from '../utils/pedestrian-routes';
export function findSafeBuildingExitPosition(
  context: PedestrianRuntimeContext,
  residentEntity: Entity,
): (Point2 & { readonly nextNodeId: string }) | undefined {
  return findSafeWalkExitPosition(
    context,
    residentEntity.read(ResidentData).currentNodeId,
    residentEntity,
  );
}

export function relocateStalledResident(
  context: PedestrianRuntimeContext,
  map: CityMap,
  residentEntity: Entity,
  nextRandom: (context: PedestrianRuntimeContext) => number,
): boolean {
  const resident = residentEntity.ref(ResidentData);
  const currentNodeId = resident.currentNodeId;
  const targetNodeId = resident.targetNodeId;
  if (!targetNodeId) {
    return false;
  }
  const sidewalkNodes = map.nodes.filter(
    (node) =>
      node.kind === 'sidewalk' &&
      Number.isFinite(context.walkRoutes.distance(currentNodeId, node.id)),
  );
  if (sidewalkNodes.length === 0) {
    return false;
  }

  const startIndex = Math.floor(nextRandom(context) * sidewalkNodes.length);
  for (let offset = 0; offset < sidewalkNodes.length; offset += 1) {
    const candidate = sidewalkNodes[(startIndex + offset) % sidewalkNodes.length];
    if (!candidate) {
      continue;
    }
    const route = context.walkRoutes.path(candidate.id, targetNodeId);
    const nextNodeId = route[1];
    if (!nextNodeId) {
      continue;
    }
    const freePosition = findSafeWalkExitPosition(
      context,
      candidate.id,
      residentEntity,
      nextNodeId,
    );
    if (!freePosition) {
      continue;
    }

    for (let index = 0; index < map.stops.length; index += 1) {
      const stop = map.stops[index];
      const stopEntity = context.stopEntities[index];
      if (stop && stopEntity) {
        residentEntity.unlink(WaitingAt, stopEntity);
        context.pedestrianQueueSlots.release(stop.id, residentEntity.id);
      }
    }
    for (const crosswalk of map.crosswalks) {
      context.pedestrianQueueSlots.release(crosswalk.id, residentEntity.id);
    }
    for (const busEntity of context.busEntities) {
      residentEntity.unlink(OnBus, busEntity);
    }

    resetPedestrianRecoveryRoute(resident, candidate.id, nextNodeId, targetNodeId);
    const position = residentEntity.ref(Position);
    position.x = freePosition.x;
    position.y = freePosition.y;
    context.pedestrianCrowd.update(residentEntity);
    context.spatial.update(residentEntity);
    const exposedIndex = context.exposedResidents.indexOf(residentEntity);
    if (exposedIndex >= 0) {
      context.exposedResidents.splice(exposedIndex, 1);
    }
    return true;
  }
  return false;
}

export function findSafeWalkExitPosition(
  context: PedestrianRuntimeContext,
  entranceNodeId: string,
  residentEntity: Entity,
  requiredNextNodeId?: string,
): (Point2 & { readonly nextNodeId: string }) | undefined {
  const entrance = context.nodesById.get(entranceNodeId);
  if (!entrance) {
    return undefined;
  }
  const radius = pedestrianRadius(context.runtime.seed, residentEntity.id);
  const outgoing = (context.walkEdgesByFrom.get(entrance.id) ?? [])
    .filter((edge) => !edge.crosswalkId && (!requiredNextNodeId || edge.to === requiredNextNodeId))
    .slice()
    .sort((left, right) => left.id.localeCompare(right.id));
  for (const edge of outgoing) {
    const next = context.nodesById.get(edge.to);
    if (!next) {
      continue;
    }
    const length = distance(entrance.position, next.position);
    for (const offset of [0, 0.55, 1.1, 1.65]) {
      const fraction = Math.min(0.9, offset / Math.max(length, 0.0001));
      const candidate = {
        x: entrance.position.x + (next.position.x - entrance.position.x) * fraction,
        y: entrance.position.y + (next.position.y - entrance.position.y) * fraction,
      };
      const nearbyResidents = context.spatial
        .queryRadius(candidate, radius + 0.35)
        .concat(context.exposedResidents);
      const hasClearance = nearbyResidents.every((other) => {
        if (
          !other.isAlive ||
          other.id === residentEntity.id ||
          other.read(ResidentData).stage === 'riding' ||
          other.read(ResidentData).stage === 'inside-building'
        ) {
          return true;
        }
        return (
          distance(candidate, other.read(Position)) >=
          pedestrianSeparation(radius, pedestrianRadius(context.runtime.seed, other.id))
        );
      });
      if (hasClearance) {
        return { ...candidate, nextNodeId: next.id };
      }
    }
  }
  return undefined;
}
