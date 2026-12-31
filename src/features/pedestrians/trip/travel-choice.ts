import type { Entity } from '@forge-ecs/core';
import { Position } from '@forge-ecs/movement';
import { ResidentData } from '../components/resident-data';
import { TravelUtility } from '../components/travel-utility';
import { ResidentTag } from '../tags/resident-tag';
import { TravelChoiceChannel } from '../travel-utility-domain';
import type { ResidentPurpose } from '../contracts';
import type { CityMap } from '../../../shared/contracts';
import type {
  PedestrianRuntimeContext,
  PedestrianRuntimePolicies,
  PedestrianExitPosition,
} from '../pedestrian-runtime-contract';
import type { createWalkingRouteIndex } from '../utils/walking-route-index';
import {
  choosePedestrianBlockEntrance,
  getBlockEntranceNodeIds,
  shortestWalkDistance,
} from '../utils/pedestrian-routes';
function updateTravelUtility(
  context: PedestrianRuntimeContext,
  entity: Entity,
  map: CityMap,
  policies: PedestrianRuntimePolicies,
): void {
  const { getCachedBusRoutePoints, getPolylineLength, getRouteLength } = policies;
  const resident = entity.read(ResidentData);
  const originStop = map.stops[resident.originStopIndex];
  const destinationStop = map.stops[resident.destinationStopIndex];

  if (!originStop || !destinationStop) {
    entity.ref(TravelUtility).walkScore = 1;
    entity.ref(TravelUtility).busScore = 0;
    return;
  }

  const walkDistance = shortestWalkDistance(
    context.walkRoutes,
    resident.currentNodeId,
    resident.destinationNodeId,
  );
  const approachDistance = shortestWalkDistance(
    context.walkRoutes,
    resident.currentNodeId,
    originStop.platformNodeId,
  );
  const exitDistance = shortestWalkDistance(
    context.walkRoutes,
    destinationStop.platformNodeId,
    resident.destinationNodeId,
  );
  const hopCount =
    (resident.destinationStopIndex - resident.originStopIndex + map.stops.length) %
    map.stops.length;
  let rideDistance = 0;

  for (let hop = 0; hop < hopCount; hop++) {
    rideDistance += getPolylineLength(
      getCachedBusRoutePoints(context, map, (resident.originStopIndex + hop) % map.stops.length),
    );
  }

  const routeDistance = getRouteLength(context, map);
  const loopSeconds =
    routeDistance / context.runtime.busSpeed + map.stops.length * context.runtime.stopDwellSeconds;
  const expectedWait = loopSeconds / (2 * context.runtime.busCount);
  const rideSeconds =
    rideDistance / context.runtime.busSpeed +
    Math.max(0, hopCount - 1) * context.runtime.stopDwellSeconds;
  const fullWalkSeconds = walkDistance / context.runtime.residentWalkSpeed;
  const fullBusSeconds =
    approachDistance / context.runtime.residentWalkSpeed +
    expectedWait +
    rideSeconds +
    exitDistance / context.runtime.residentWalkSpeed;
  const nearbyResidents = context.spatial.queryRadius(entity.read(Position), 3, {
    allTags: [ResidentTag],
    exclude: entity,
  }).length;
  const walkCrowdingSeconds = Math.min(1.5, nearbyResidents * 0.06);
  const walkEffortSeconds = Math.max(0, walkDistance - 12) * 0.8;
  const walkScore = 1 / (fullWalkSeconds + walkCrowdingSeconds + walkEffortSeconds + 1);
  const busScore = hopCount > 0 && Number.isFinite(fullBusSeconds) ? 1 / (fullBusSeconds + 1) : 0;

  entity.ref(TravelUtility).walkScore = walkScore;
  entity.ref(TravelUtility).busScore = busScore;
}

/** Recomputes walking and transit utility for a resident using this world's policy bindings. */
export function prepareResidentTravel(
  context: PedestrianRuntimeContext,
  entity: Entity,
  map: CityMap,
  policies: PedestrianRuntimePolicies,
): void {
  updateTravelUtility(context, entity, map, policies);
}
export function beginNextTrip(
  context: PedestrianRuntimeContext,
  entity: Entity,
  map: CityMap,
  policies: PedestrianRuntimePolicies,
  exitPosition?: PedestrianExitPosition,
): void {
  const { nextRandom } = policies;
  const resident = entity.ref(ResidentData);
  const entrance = map.nodes.find((node) => node.id === resident.currentNodeId);
  const nextPurpose: ResidentPurpose =
    resident.currentPurpose === 'home' ? (nextRandom(context) < 0.18 ? 'park' : 'work') : 'home';
  if (!entrance) {
    return;
  }
  let destinationNodeId =
    nextPurpose === 'home'
      ? resident.homeNodeId
      : nextPurpose === 'work'
        ? resident.workNodeId
        : resident.parkNodeId;
  if (nextPurpose === 'park') {
    const parkBlock = map.blocks.find(
      (block) =>
        block.kind === 'park' && getBlockEntranceNodeIds(block).includes(resident.parkNodeId),
    );
    const selectedEntrance = parkBlock
      ? choosePedestrianBlockEntrance(map, parkBlock, entrance.id, context.walkRoutes)
      : undefined;
    if (selectedEntrance) {
      destinationNodeId = selectedEntrance.id;
    }
  }
  const destinationEntrance = map.nodes.find((node) => node.id === destinationNodeId);

  if (!entrance || !destinationEntrance) {
    return;
  }
  const nextOrigin = nearestStopIndex(map, entrance.id, context.walkRoutes);
  const nextDestination = nearestStopIndex(map, destinationEntrance.id, context.walkRoutes);
  const originStop = map.stops[nextOrigin];

  if (!originStop || nextOrigin < 0 || nextDestination < 0) {
    return;
  }

  resident.originStopIndex = nextOrigin;
  resident.destinationStopIndex = nextDestination;
  resident.currentNodeId = entrance.id;
  resident.nextWalkNodeId = exitPosition?.nextNodeId ?? '';
  resident.destinationNodeId = destinationEntrance.id;
  resident.originStopNodeId = originStop.platformNodeId;
  resident.tripIntent = nextPurpose;
  resident.stage = 'choosing';
  resident.arrivalDelay = 0;
  const position = entity.ref(Position);
  if (exitPosition) {
    position.x = exitPosition.x;
    position.y = exitPosition.y;
    context.exposedResidents.push(entity);
  }
  context.spatial.update(entity);
  prepareResidentTravel(context, entity, map, policies);
  context.travelAI.request(entity, TravelChoiceChannel);
}

function nearestStopIndex(
  map: CityMap,
  nodeId: string,
  routes: ReturnType<typeof createWalkingRouteIndex>,
): number {
  let nearestIndex = -1;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (let index = 0; index < map.stops.length; index++) {
    const stop = map.stops[index];

    if (!stop) {
      continue;
    }

    const candidateDistance = shortestWalkDistance(routes, nodeId, stop.platformNodeId);

    if (candidateDistance < nearestDistance) {
      nearestIndex = index;
      nearestDistance = candidateDistance;
    }
  }

  return nearestIndex;
}
