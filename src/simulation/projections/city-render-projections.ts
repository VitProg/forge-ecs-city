import { all, type Entity, type World } from '@forge-ecs/core';
import { Position, PreviousPosition, PreviousRotation, Rotation } from '@forge-ecs/movement';
import { PathFollowing } from '@forge-ecs/path-following';
import { NodeData } from '../../features/city-map/components/node-data';
import { ResidentData } from '../../features/pedestrians/components/resident-data';
import { pedestrianRadius } from '../../features/pedestrians/utils/pedestrian-crowd';
import { BusData } from '../../features/transit/components/bus-data';
import { WaitingAt, OnBus } from '../../features/transit/relations/passenger-relations';
import { CarData } from '../../features/traffic/components/car-data';
import {
  readCarPathProgress,
  type CarPathProgress,
} from '../../features/traffic/prepared-car-path';
import {
  createVehicleTurnPath,
  getPolylineLength,
  getRemainingPolylinePoints,
  getRoadEdgeLength,
  positionOnRoadEdge,
  resamplePolyline,
} from '../../features/traffic/utils/vehicle-route-geometry';
import type { SimulationContext } from '../../features/contracts/context';
import type {
  CityMap,
  CityRenderFrame,
  CityStats,
  Point2,
  RenderEntityRecord,
  RenderPickableActor,
  RenderPose,
  RenderStopRecord,
  SelectedDebugRecord,
  SelectedStopRecord,
  VehicleWaitReason,
} from '../../shared/contracts';

type SimulationWorld = World;
type SimEntity = Entity;
const EMPTY_RENDER_ENTITIES: readonly RenderEntityRecord[] = [];

/** Projects current interpolated actor poses for pointer picking. */
export function readPickableActors(
  world: SimulationWorld,
  alpha: number,
): readonly RenderPickableActor[] {
  const actors: RenderPickableActor[] = [];
  world
    .query(all(Position, PreviousPosition, ResidentData))
    .forEachEntityComponents((entity, position, previous, resident) => {
      if (resident.stage === 'inside-building') {
        return;
      }
      actors.push({
        id: entity.id,
        kind: 'resident',
        x: previous.x + (position.x - previous.x) * alpha,
        z: previous.y + (position.y - previous.y) * alpha,
      });
    });
  world
    .query(all(Position, PreviousPosition, Rotation, PreviousRotation, BusData))
    .forEachEntityComponents((entity, position, previous) => {
      actors.push({
        id: entity.id,
        kind: 'bus',
        x: previous.x + (position.x - previous.x) * alpha,
        z: previous.y + (position.y - previous.y) * alpha,
      });
    });
  world
    .query(all(Position, PreviousPosition, Rotation, PreviousRotation, CarData))
    .forEachEntityComponents((entity, position, previous) => {
      actors.push({
        id: entity.id,
        kind: 'car',
        x: previous.x + (position.x - previous.x) * alpha,
        z: previous.y + (position.y - previous.y) * alpha,
      });
    });
  return actors;
}

/** Reads one immutable render snapshot from ECS-owned simulation data. */
export function readCityRenderFrame(
  world: SimulationWorld,
  context: SimulationContext,
  map: CityMap,
  alpha: number,
  includeEntityRecords: boolean,
): CityRenderFrame {
  const entities: RenderEntityRecord[] | undefined = includeEntityRecords ? [] : undefined;
  let arrivedResidents = 0;
  let unreachableResidents = 0;
  let waitingResidents = 0;
  let onboardResidents = 0;
  const waitingByStop = new Map<string, number>();

  world
    .query(all(Position, PreviousPosition, ResidentData))
    .forEachEntityComponents((entity, position, previous, resident) => {
      if (resident.stage === 'arrived') {
        arrivedResidents++;
      } else if (resident.stage === 'unreachable') {
        unreachableResidents++;
      } else if (resident.stage === 'waiting') {
        waitingResidents++;
        const stopId = map.stops[resident.originStopIndex]?.id;
        if (stopId) {
          waitingByStop.set(stopId, (waitingByStop.get(stopId) ?? 0) + 1);
        }
      } else if (resident.stage === 'riding') {
        onboardResidents++;
      }
      entities?.push({
        id: entity.id,
        kind: 'resident',
        crowdRadius: pedestrianRadius(context.runtime.seed, entity.id),
        visible: resident.stage !== 'inside-building',
        previous: toPose(previous.x, previous.y, resident.previousRotationY),
        current: toPose(position.x, position.y, resident.rotationY),
        stage: resident.stage,
        state: resident.stage,
        targetId: resident.crosswalkId || resident.targetNodeId,
        stopId: map.stops[resident.originStopIndex]?.id,
        destinationId: map.stops[resident.destinationStopIndex]?.id,
        travelMode: resident.travelMode,
        queueSequence: resident.queueSequence >= 0 ? resident.queueSequence : undefined,
        completedTrips: resident.tripCount,
        transitBoardings: resident.transitBoardings,
        transitAlightings: resident.transitAlightings,
        completedTransitTrips: resident.completedTransitTrips,
        selected:
          context.selectedEntity?.kind === 'resident' && context.selectedEntity.id === entity.id,
      });
    });

  world
    .query(all(Position, PreviousPosition, Rotation, PreviousRotation, BusData))
    .forEachEntityComponents((entity, position, previous, rotation, previousRotation, bus) => {
      entities?.push({
        id: entity.id,
        kind: 'bus',
        previous: toPose(previous.x, previous.y, -previousRotation.angle),
        current: toPose(position.x, position.y, -rotation.angle),
        state: bus.yielding ? 'yielding' : bus.atStop ? 'at-stop' : 'driving',
        waitReason: bus.waitReason,
        selected: context.selectedEntity?.kind === 'bus' && context.selectedEntity.id === entity.id,
        targetId: map.stops[bus.nextRouteIndex]?.id,
        stopId: map.stops[bus.routeIndex]?.id,
        routeIndex: bus.routeIndex,
        junctionId: bus.insideJunction ? bus.reservationNodeId : undefined,
        junctionApproach: bus.insideJunction ? bus.reservationApproach : undefined,
        junctionExit: bus.insideJunction ? bus.reservationExit : undefined,
        insideJunction: bus.insideJunction,
        passengerCount: world.sources(OnBus, entity).length,
        capacity: context.runtime.busCapacity,
      });
    });

  world
    .query(all(Position, PreviousPosition, Rotation, PreviousRotation, CarData))
    .forEachEntityComponents((entity, position, previous, rotation, previousRotation, car) => {
      entities?.push({
        id: entity.id,
        kind: 'car',
        previous: toPose(previous.x, previous.y, -previousRotation.angle),
        current: toPose(position.x, position.y, -rotation.angle),
        state: car.yielding ? 'yielding' : car.stopped ? 'stopped' : 'driving',
        waitReason: car.waitReason,
        selected: context.selectedEntity?.kind === 'car' && context.selectedEntity.id === entity.id,
        roadEdgeId: car.roadEdgeId,
        nextRoadEdgeId: car.nextRoadEdgeId,
        previousNodeId: car.previousNodeId,
        junctionId: car.insideJunction ? car.reservationNodeId : undefined,
        junctionApproach: car.insideJunction ? car.reservationApproach : undefined,
        junctionExit: car.insideJunction ? car.reservationExit : undefined,
        insideJunction: car.insideJunction,
      });
    });

  const stats: CityStats = {
    ecsEntities: world.entityCount,
    tick: context.tick,
    simulatedSeconds: context.tick * context.runtime.fixedStepSeconds,
    residents: context.residentEntities.length,
    arrivedResidents,
    unreachableResidents,
    waitingResidents,
    onboardResidents,
    completedTrips: context.completedTrips,
    completedTransitTrips: context.completedTransitTrips,
    buses: context.busEntities.length,
    cars: context.carEntities.length,
    totalCapacity: context.busEntities.length * context.runtime.busCapacity,
  };

  const crossings = map.crosswalks.map((crosswalk) => {
    const occupancy = context.crossingOccupancy.get(crosswalk.id);
    const waitingCount = occupancy?.waitingCount ?? 0;
    const crossingCount = occupancy?.crossingCount ?? 0;
    const phase = crossingCount > 0 ? 'crossing' : waitingCount > 0 ? 'curb-wait' : 'clear';
    return { crosswalkId: crosswalk.id, phase, waitingCount, crossingCount } as const;
  });
  const stops: RenderStopRecord[] = map.stops.flatMap((stop) => {
    const entity = context.nodeEntities.get(stop.platformNodeId);
    if (!entity?.isAlive) {
      return [];
    }
    return [
      {
        id: entity.id,
        stopId: stop.id,
        name: stop.name,
        position: toPose(stop.position.x, stop.position.y, 0),
        platformPosition: toPose(stop.platformPosition.x, stop.platformPosition.y, 0),
        waitingCount: waitingByStop.get(stop.id) ?? 0,
        selected:
          context.selectedEntity?.kind === 'stop' && context.selectedEntity.id === entity.id,
      },
    ];
  });
  const selectedDebug = createSelectedDebug(world, context, map);
  const selectedStop = createSelectedStop(world, context, map);

  return {
    map,
    alpha: Math.max(0, Math.min(1, alpha)),
    entities: entities ?? EMPTY_RENDER_ENTITIES,
    stops,
    selectedStop,
    crossings,
    selectedDebug,
    stats,
  };
}

function createSelectedDebug(
  world: SimulationWorld,
  context: SimulationContext,
  map: CityMap,
): SelectedDebugRecord | undefined {
  const selected = context.selectedEntity;

  if (!selected) {
    return undefined;
  }

  if (selected.kind === 'stop') {
    return undefined;
  }

  const entity =
    selected.kind === 'resident'
      ? context.residentEntities.find((candidate) => candidate.id === selected.id)
      : selected.kind === 'bus'
        ? context.busEntities.find((candidate) => candidate.id === selected.id)
        : context.carEntities.find((candidate) => candidate.id === selected.id);

  if (!entity?.isAlive) {
    context.selectedEntity = undefined;
    return undefined;
  }

  const position = entity.read(Position);
  let remainingPoints: Point2[] = [{ x: position.x, y: position.y }];
  let targetId: string | undefined;
  let reason: VehicleWaitReason | undefined;
  let status: string;
  let destinationId: string | undefined;
  let stopId: string | undefined;
  let travelMode: SelectedDebugRecord['travelMode'];
  let routeIndex: number | undefined;
  let queueSequence: number | undefined;
  let passengerCount: number | undefined;
  let capacity: number | undefined;
  let previousPose: RenderPose;
  let currentPose: RenderPose;
  let visible = true;

  if (selected.kind === 'resident') {
    const resident = entity.read(ResidentData);
    status = resident.stage;
    visible = resident.stage !== 'inside-building';
    const previousPosition = entity.read(PreviousPosition);
    previousPose = toPose(previousPosition.x, previousPosition.y, resident.previousRotationY);
    currentPose = toPose(position.x, position.y, resident.rotationY);
    targetId = resident.crosswalkId || resident.targetNodeId;
    destinationId = map.stops[resident.destinationStopIndex]?.id;
    stopId = map.stops[resident.originStopIndex]?.id;
    travelMode = resident.travelMode;
    queueSequence = resident.queueSequence >= 0 ? resident.queueSequence : undefined;

    if (resident.stage !== 'riding' && resident.targetNodeId) {
      const path = getResidentWalkPath(context, resident);
      remainingPoints = [
        { x: position.x, y: position.y },
        ...path
          .slice(1)
          .map((nodeId) => context.nodesById.get(nodeId)?.position)
          .filter((point): point is Point2 => point !== undefined),
      ];
    } else if (resident.stage === 'riding') {
      targetId = map.stops[resident.destinationStopIndex]?.id;
    }
  } else if (selected.kind === 'bus') {
    const bus = entity.read(BusData);
    const previousPosition = entity.read(PreviousPosition);
    const previousRotation = entity.read(PreviousRotation);
    const rotation = entity.read(Rotation);
    previousPose = toPose(previousPosition.x, previousPosition.y, -previousRotation.angle);
    currentPose = toPose(position.x, position.y, -rotation.angle);
    status = bus.yielding ? 'yielding' : bus.atStop ? 'at-stop' : 'driving';
    routeIndex = bus.routeIndex;
    passengerCount = world.sources(OnBus, entity).length;
    capacity = context.runtime.busCapacity;
    stopId = map.stops[bus.routeIndex]?.id;
    const route = getCachedBusRoutePoints(context, map, bus.routeIndex);
    remainingPoints = getRemainingPolylinePoints(
      route,
      getPolylineLength(route) * bus.edgeProgress,
      position,
    );
    targetId = map.stops[bus.nextRouteIndex]?.id;
    reason = bus.waitReason;
  } else {
    const car = entity.read(CarData);
    const previousPosition = entity.read(PreviousPosition);
    const previousRotation = entity.read(PreviousRotation);
    const rotation = entity.read(Rotation);
    previousPose = toPose(previousPosition.x, previousPosition.y, -previousRotation.angle);
    currentPose = toPose(position.x, position.y, -rotation.angle);
    status = car.yielding ? 'yielding' : car.stopped ? 'stopped' : 'driving';
    const progress = readCityCarPathProgress(context, map, entity, car);
    remainingPoints = createCarGoalRoutePoints(
      context,
      map,
      entity.id,
      car,
      position,
      progress.turnProgress,
    );
    targetId =
      context.carPlans.get(entity.id)?.goalNodeId ??
      (car.nextRoadEdgeId || context.roadEdgesById.get(car.roadEdgeId)?.to);
    reason = car.waitReason;
  }

  return {
    id: selected.id,
    kind: selected.kind,
    previous: previousPose,
    current: currentPose,
    visible,
    status,
    destinationId,
    stopId,
    travelMode,
    routeIndex,
    queueSequence,
    passengerCount,
    capacity,
    targetId,
    reason,
    remainingPoints: remainingPoints.slice(0, 32),
  };
}

function createSelectedStop(
  world: SimulationWorld,
  context: SimulationContext,
  map: CityMap,
): SelectedStopRecord | undefined {
  const selected = context.selectedEntity;
  if (selected?.kind !== 'stop') {
    return undefined;
  }
  const entity = context.stopEntities.find(
    (candidate) => candidate.id === selected.id && candidate.isAlive,
  );
  const platformNodeId = entity?.read(NodeData).key;
  const stop = platformNodeId
    ? map.stops.find((candidate) => candidate.platformNodeId === platformNodeId)
    : undefined;
  if (!entity || !stop) {
    context.selectedEntity = undefined;
    return undefined;
  }
  const waitingCount = world.sources(WaitingAt, entity).length;
  const busesAtStop: number[] = [];
  const approachingBusIds: number[] = [];
  const busHeadings: Array<{ readonly id: number; readonly rotationY: number }> = [];
  for (const busEntity of context.busEntities) {
    const bus = busEntity.read(BusData);
    if (bus.atStop && bus.routeIndex === stop.routeIndex) {
      busesAtStop.push(busEntity.id);
      busHeadings.push({ id: busEntity.id, rotationY: -busEntity.read(Rotation).angle });
    } else if (!bus.atStop && bus.nextRouteIndex === stop.routeIndex) {
      approachingBusIds.push(busEntity.id);
      busHeadings.push({ id: busEntity.id, rotationY: -busEntity.read(Rotation).angle });
    }
  }
  return {
    id: entity.id,
    stopId: stop.id,
    name: stop.name,
    waitingCount,
    busesAtStop,
    approachingBusIds,
    busHeadings,
    position: toPose(stop.position.x, stop.position.y, 0),
    platformPosition: toPose(stop.platformPosition.x, stop.platformPosition.y, 0),
  };
}

/** Derives current road progress from the shared path's authoritative distance. */
function readCityCarPathProgress(
  context: SimulationContext,
  map: CityMap,
  entity: SimEntity,
  car: ReturnType<typeof CarData.create>,
): CarPathProgress {
  const edge = context.roadEdgesById.get(car.roadEdgeId);

  if (!edge) {
    return { edgeProgress: 0, turnProgress: -1 };
  }

  return readCarPathProgress(
    entity.read(PathFollowing),
    positionOnRoadEdge(map, edge, 0, car.lane, context.nodesById),
    positionOnRoadEdge(map, edge, 1, car.lane, context.nodesById),
    getRoadEdgeLength(map, edge, context.nodesById),
  );
}

/** Builds one continuous car route through its already-selected turn. */
function createCarRemainingRoutePoints(
  context: SimulationContext,
  map: CityMap,
  car: Pick<ReturnType<typeof CarData.create>, 'roadEdgeId' | 'nextRoadEdgeId' | 'lane'> & {
    readonly turnProgress: number;
  },
  position: Point2,
): Point2[] {
  const edge = context.roadEdgesById.get(car.roadEdgeId);
  const nextEdge = context.roadEdgesById.get(car.nextRoadEdgeId);
  const remaining: Point2[] = [{ x: position.x, y: position.y }];

  if (!edge) {
    return remaining;
  }

  if (nextEdge && nextEdge.from === edge.to) {
    const turnPath = createVehicleTurnPath(map, edge, nextEdge, car.lane, context.nodesById);

    if (car.turnProgress >= 0) {
      remaining.push(...getRemainingPolylinePoints(turnPath, car.turnProgress, position).slice(1));
    } else {
      const curveEntry = turnPath[0];
      if (curveEntry) {
        remaining.push(curveEntry);
      }
      remaining.push(...turnPath.slice(1));
    }

    const nextEdgeEnd = positionOnRoadEdge(map, nextEdge, 1, car.lane, context.nodesById);
    remaining.push(nextEdgeEnd);
  } else {
    remaining.push(positionOnRoadEdge(map, edge, 1, car.lane, context.nodesById));
  }

  return remaining.slice(0, 32);
}

/** Builds the selected car's actual planned route using sampled lane-aware turns. */
function createCarGoalRoutePoints(
  context: SimulationContext,
  map: CityMap,
  carId: number,
  car: Pick<ReturnType<typeof CarData.create>, 'roadEdgeId' | 'nextRoadEdgeId' | 'lane'>,
  position: Point2,
  turnProgress: number,
): Point2[] {
  const plan = context.carPlans.get(carId);
  if (!plan) {
    return createCarRemainingRoutePoints(context, map, { ...car, turnProgress }, position);
  }
  const routeEdges = plan.edgeIds
    .slice(plan.cursor)
    .map((edgeId) => context.roadEdgesById.get(edgeId))
    .filter((edge): edge is CityMap['edges'][number] => edge !== undefined);
  if (routeEdges.length === 0) {
    return [{ x: position.x, y: position.y }];
  }

  const points: Point2[] = [{ x: position.x, y: position.y }];
  let firstFollowingEdgeIndex = 1;
  const currentEdge = routeEdges[0];
  const nextEdge = routeEdges[1];
  if (!currentEdge) {
    return points;
  }

  if (turnProgress >= 0 && nextEdge) {
    const turnPath = createVehicleTurnPath(map, currentEdge, nextEdge, car.lane, context.nodesById);
    points.push(...getRemainingPolylinePoints(turnPath, turnProgress, position).slice(1));
    points.push(positionOnRoadEdge(map, nextEdge, 1, car.lane, context.nodesById));
    firstFollowingEdgeIndex = 2;
  } else if (nextEdge) {
    const turnPath = createVehicleTurnPath(map, currentEdge, nextEdge, car.lane, context.nodesById);
    points.push(...turnPath);
    points.push(positionOnRoadEdge(map, nextEdge, 1, car.lane, context.nodesById));
    firstFollowingEdgeIndex = 2;
  } else {
    points.push(positionOnRoadEdge(map, currentEdge, 1, car.lane, context.nodesById));
  }

  for (let index = firstFollowingEdgeIndex; index < routeEdges.length; index += 1) {
    const incoming = routeEdges[index - 1];
    const outgoing = routeEdges[index];
    if (!incoming || !outgoing) {
      continue;
    }
    const turnPath = createVehicleTurnPath(map, incoming, outgoing, car.lane, context.nodesById);
    points.push(...turnPath.slice(1));
    points.push(positionOnRoadEdge(map, outgoing, 1, car.lane, context.nodesById));
  }

  return resamplePolyline(points, 32);
}

function getResidentWalkPath(
  context: SimulationContext,
  resident: Readonly<{ currentNodeId: string; nextWalkNodeId: string; targetNodeId: string }>,
): readonly string[] {
  const firstNodeId = resident.nextWalkNodeId;
  if (
    firstNodeId &&
    firstNodeId !== resident.currentNodeId &&
    context.walkEdgesByPair.has(resident.currentNodeId + '>' + firstNodeId)
  ) {
    const continuation = getWalkPath(context, firstNodeId, resident.targetNodeId);
    if (continuation.length > 0) {
      return [resident.currentNodeId, ...continuation];
    }
  }
  return getWalkPath(context, resident.currentNodeId, resident.targetNodeId);
}

/** Finds and caches a shortest walk route between two graph nodes. */
function getWalkPath(
  context: SimulationContext,
  fromNodeId: string,
  toNodeId: string,
): readonly string[] {
  return context.walkRoutes.path(fromNodeId, toNodeId);
}

/** Returns the total length of the directed four-stop bus route. */
function getCachedBusRoutePoints(
  context: SimulationContext,
  map: CityMap,
  routeIndex: number,
): readonly Point2[] {
  return context.busRoutePoints[routeIndex] ?? getBusRoutePoints(map, routeIndex);
}

/** Returns the ordered polyline for one bus and car route segment. */
function getBusRoutePoints(map: CityMap, routeIndex: number): Point2[] {
  const from = map.stops[routeIndex];
  const to = map.stops[(routeIndex + 1) % map.stops.length];

  if (!from || !to) {
    return [{ x: 0, y: 0 }];
  }

  const edge = map.edges.find(
    (candidate) =>
      candidate.mode === 'bus' && candidate.from === from.nodeId && candidate.to === to.nodeId,
  );
  return [from.position, ...(edge?.via ?? []), to.position];
}

/** Builds an interpolation pose from planar coordinates. */
function toPose(x: number, y: number, rotationY: number): RenderPose {
  return {
    x,
    z: y,
    rotationY,
  };
}
