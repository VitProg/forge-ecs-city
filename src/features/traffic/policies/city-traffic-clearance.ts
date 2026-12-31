import type { Entity } from '@forge-ecs/core';
import { Position, Rotation } from '@forge-ecs/movement';
import { PathFollowing } from '@forge-ecs/path-following';
import type { CityMap, Point2 } from '../../../shared/contracts';
import { distanceToCrosswalk, vehicleOverlapsCrosswalk } from '../utils/crosswalk-geometry';
import {
  constrainFollowerAdvance,
  prepareTrafficPath,
  type CardinalDirection,
} from './traffic-policy';
import { findBusJunctionApproach } from '../../transit/systems/find-bus-junction-approach';
import type { BusRouteGeometry } from '../../transit/systems/find-bus-junction-approach';
import { BusData } from '../../transit/components/bus-data';
import { CarData } from '../components/car-data';
import type { SimulationContext } from '../../contracts/context';
import { readCarPathProgress } from '../prepared-car-path';
import {
  createVehicleTurnPath,
  directionOfRoadEdge,
  directionOnPolyline,
  directionVectorOfRoadEdge,
  getPolylineLength,
  getRemainingPolylinePoints,
  getRoadEdgeLength,
  pointOnPolyline,
  positionOnRoadEdge,
  resamplePolyline,
} from '../utils/vehicle-route-geometry';

const CAR_HALF_LENGTH = 0.8;
const BUS_HALF_LENGTH = 1.1;
const CROSSWALK_STOP_MARGIN = 0.35;
const CROSSWALK_SCAN_DISTANCE = 8.5;
const STOP_LINE_EPSILON = 0.001;
const TRAFFIC_LANE_MATCH_TOLERANCE = 0.85;
const TRAFFIC_MERGE_APPROACH_TOLERANCE = 1.5;
const TRAFFIC_BODY_GAP = 0.55;
const TRAFFIC_RECOVERY_BODY_GAP = 0.05;

/** Builds clearance policies using the runtime's cached and raw bus route geometry. */
export function createCityTrafficClearance(geometry: BusRouteGeometry) {
  function readCarProgress(
    context: SimulationContext,
    map: CityMap,
    entity: Entity,
    car: ReturnType<typeof CarData.create>,
  ) {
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
        remaining.push(
          ...getRemainingPolylinePoints(turnPath, car.turnProgress, position).slice(1),
        );
      } else {
        const curveEntry = turnPath[0];
        if (curveEntry) {
          remaining.push(curveEntry);
        }
        remaining.push(...turnPath.slice(1));
      }
      remaining.push(positionOnRoadEdge(map, nextEdge, 1, car.lane, context.nodesById));
    } else {
      remaining.push(positionOnRoadEdge(map, edge, 1, car.lane, context.nodesById));
    }
    return remaining.slice(0, 32);
  }

  function createVehicleRemainingPath(
    context: SimulationContext,
    map: CityMap,
    vehicle: Entity,
    isBus: boolean,
  ): readonly Point2[] {
    const cached = context.trafficPaths.get(vehicle.id);
    if (cached) {
      return cached;
    }
    const position = vehicle.read(Position);
    let points: Point2[];
    if (isBus) {
      const bus = vehicle.read(BusData);
      const route = geometry.getCachedBusRoutePoints(context, map, bus.routeIndex);
      points = getRemainingPolylinePoints(
        route,
        getPolylineLength(route) * bus.edgeProgress,
        position,
      );
    } else {
      const car = vehicle.read(CarData);
      const progress = readCarProgress(context, map, vehicle, car);
      points = createCarRemainingRoutePoints(
        context,
        map,
        { ...car, turnProgress: progress.turnProgress },
        position,
      );
    }
    const bounded = resamplePolyline(points, 12);
    context.trafficPaths.set(vehicle.id, bounded);
    return bounded;
  }

  function getCarDistanceToJunction(
    context: SimulationContext,
    map: CityMap,
    carEntity: Entity,
  ): number {
    const car = carEntity.read(CarData);
    const edge = context.roadEdgesById.get(car.roadEdgeId);
    if (!edge) {
      return Number.POSITIVE_INFINITY;
    }
    const progress = readCarProgress(context, map, carEntity, car);
    return getRoadEdgeLength(map, edge, context.nodesById) * (1 - progress.edgeProgress);
  }

  function getCrosswalkStopLineDistance(
    map: CityMap,
    crosswalk: CityMap['crosswalks'][number],
    vehicleKind: 'car' | 'bus',
  ): number {
    const junction = map.nodes.find((node) => node.id === crosswalk.junctionNodeId);
    const halfLength = vehicleKind === 'car' ? CAR_HALF_LENGTH : BUS_HALF_LENGTH;
    if (!junction) {
      return crosswalk.width / 2 + halfLength + CROSSWALK_STOP_MARGIN;
    }
    const center = {
      x: (crosswalk.from.x + crosswalk.to.x) * 0.5,
      y: (crosswalk.from.y + crosswalk.to.y) * 0.5,
    };
    return (
      distance(junction.position, center) + crosswalk.width / 2 + halfLength + CROSSWALK_STOP_MARGIN
    );
  }

  function getJunctionStopLineDistance(
    context: SimulationContext,
    map: CityMap,
    junctionNodeId: string,
    vehicleKind: 'car' | 'bus',
  ): number {
    const key = `${vehicleKind}:${junctionNodeId}`;
    const cached = context.junctionStopDistances.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const junction = map.nodes.find((node) => node.id === junctionNodeId);
    let maximumDistance = 0;
    if (junction) {
      for (const crosswalk of map.crosswalks) {
        if (crosswalk.junctionNodeId === junctionNodeId) {
          maximumDistance = Math.max(
            maximumDistance,
            getCrosswalkStopLineDistance(map, crosswalk, vehicleKind),
          );
        }
      }
    } else {
      const fallback = vehicleKind === 'car' ? 2.5 : 3.5;
      context.junctionStopDistances.set(key, fallback);
      return fallback;
    }
    const halfLength = vehicleKind === 'car' ? CAR_HALF_LENGTH : BUS_HALF_LENGTH;
    const result = maximumDistance || halfLength + CROSSWALK_STOP_MARGIN;
    context.junctionStopDistances.set(key, result);
    return result;
  }

  function vehicleRouteCrossesCrosswalk(
    context: SimulationContext,
    map: CityMap,
    vehicleId: number,
    crosswalk: CityMap['crosswalks'][number],
  ): boolean {
    const bus = context.busEntities.find((entity) => entity.id === vehicleId);
    const vehicle = bus ?? context.carEntities.find((entity) => entity.id === vehicleId);
    return (
      vehicle !== undefined &&
      distanceToCrosswalk(
        createVehicleRemainingPath(context, map, vehicle, bus !== undefined),
        crosswalk,
      ) !== undefined
    );
  }

  function hasDownstreamRoom(context: SimulationContext, map: CityMap, vehicleId: string): boolean {
    const id = Number(vehicleId);
    const car = context.carEntities.find((entity) => entity.id === id);
    const bus = context.busEntities.find((entity) => entity.id === id);
    let exitPosition: Point2;
    let exitDirection: Point2;
    let clearanceDistance: number;
    const halfLength = bus ? BUS_HALF_LENGTH : CAR_HALF_LENGTH;
    if (car) {
      const data = car.read(CarData);
      const edge = context.roadEdgesById.get(data.nextRoadEdgeId);
      if (!edge) {
        return false;
      }
      clearanceDistance =
        getJunctionStopLineDistance(context, map, edge.from, 'car') -
        CROSSWALK_STOP_MARGIN +
        TRAFFIC_RECOVERY_BODY_GAP;
      const length = getRoadEdgeLength(map, edge, context.nodesById);
      if (length < clearanceDistance + CAR_HALF_LENGTH) {
        return false;
      }
      exitPosition = positionOnRoadEdge(
        map,
        edge,
        clearanceDistance / length,
        data.lane,
        context.nodesById,
      );
      exitDirection = directionVectorOfRoadEdge(map, edge, context.nodesById);
    } else if (bus) {
      const data = bus.read(BusData);
      const approach = findBusJunctionApproach(context, map, data, geometry, 3.5);
      if (!approach) {
        return true;
      }
      const route = geometry.getCachedBusRoutePoints(context, map, data.routeIndex);
      clearanceDistance =
        getJunctionStopLineDistance(context, map, approach.nodeId, 'bus') -
        CROSSWALK_STOP_MARGIN +
        TRAFFIC_RECOVERY_BODY_GAP;
      const exitDistance = approach.routeDistance + clearanceDistance;
      if (getPolylineLength(route) < exitDistance) {
        return false;
      }
      exitPosition = pointOnPolyline(route, exitDistance);
      exitDirection = directionOnPolyline(route, exitDistance);
    } else {
      return false;
    }
    for (const other of [...context.carEntities, ...context.busEntities]) {
      if (!other.isAlive || other.id === id) {
        continue;
      }
      const otherBus = context.busEntities.includes(other);
      const rotationY = -other.read(Rotation).angle;
      const heading = { x: Math.cos(rotationY), y: -Math.sin(rotationY) };
      if (heading.x * exitDirection.x + heading.y * exitDirection.y < 0.7) {
        continue;
      }
      const position = other.read(Position);
      const deltaX = position.x - exitPosition.x;
      const deltaY = position.y - exitPosition.y;
      const along = deltaX * exitDirection.x + deltaY * exitDirection.y;
      const lateral = Math.abs(deltaX * exitDirection.y - deltaY * exitDirection.x);
      const otherHalfLength = otherBus ? BUS_HALF_LENGTH : CAR_HALF_LENGTH;
      if (
        lateral <= TRAFFIC_LANE_MATCH_TOLERANCE &&
        along > -clearanceDistance - otherHalfLength &&
        along + STOP_LINE_EPSILON <
          halfLength +
            otherHalfLength +
            (context.waitWatchdog.isRecovering(id) ? TRAFFIC_RECOVERY_BODY_GAP : TRAFFIC_BODY_GAP)
      ) {
        return false;
      }
    }
    return true;
  }

  function constrainMoveForTrafficLeader(
    context: SimulationContext,
    map: CityMap,
    follower: Entity,
    followerPath: readonly Point2[],
    desiredMove: number,
    followerHalfLength: number,
  ): number {
    let allowedMove = desiredMove;
    let followerGeometry = context.preparedTrafficPaths.get(followerPath);
    if (!followerGeometry) {
      followerGeometry = prepareTrafficPath(followerPath);
      context.preparedTrafficPaths.set(followerPath, followerGeometry);
    }
    for (const leader of [...context.carEntities, ...context.busEntities]) {
      if (!leader.isAlive || leader.id === follower.id) {
        continue;
      }
      const isBus = context.busEntities.some((bus) => bus.id === leader.id);
      const leaderPath = createVehicleRemainingPath(context, map, leader, isBus);
      const leaderHalfLength = isBus ? BUS_HALF_LENGTH : CAR_HALF_LENGTH;
      let leaderGeometry = context.preparedTrafficPaths.get(leaderPath);
      if (!leaderGeometry) {
        leaderGeometry = prepareTrafficPath(leaderPath);
        context.preparedTrafficPaths.set(leaderPath, leaderGeometry);
      }
      allowedMove = constrainFollowerAdvance(
        followerPath,
        leaderPath,
        allowedMove,
        followerHalfLength,
        leaderHalfLength,
        TRAFFIC_LANE_MATCH_TOLERANCE,
        TRAFFIC_MERGE_APPROACH_TOLERANCE,
        context.waitWatchdog.isRecovering(follower.id)
          ? TRAFFIC_RECOVERY_BODY_GAP
          : TRAFFIC_BODY_GAP,
        followerGeometry,
        leaderGeometry,
      );
    }
    return allowedMove;
  }

  function isSafeInitialTrafficPosition(
    position: Point2,
    direction: Point2,
    existingVehicles: readonly Entity[],
    busIds: ReadonlySet<number>,
  ): boolean {
    for (const vehicle of existingVehicles) {
      if (!vehicle.isAlive) {
        continue;
      }
      const isBus = busIds.has(vehicle.id);
      const rotationY = -vehicle.read(Rotation).angle;
      const otherDirection = { x: Math.cos(rotationY), y: -Math.sin(rotationY) };
      if (direction.x * otherDirection.x + direction.y * otherDirection.y < 0.7) {
        continue;
      }
      const otherPosition = vehicle.read(Position);
      const deltaX = otherPosition.x - position.x;
      const deltaY = otherPosition.y - position.y;
      const longitudinal = deltaX * direction.x + deltaY * direction.y;
      const lateral = Math.abs(deltaX * direction.y - deltaY * direction.x);
      const otherHalfLength = isBus ? BUS_HALF_LENGTH : CAR_HALF_LENGTH;
      if (
        lateral <= TRAFFIC_LANE_MATCH_TOLERANCE &&
        Math.abs(longitudinal) < CAR_HALF_LENGTH + otherHalfLength + TRAFFIC_BODY_GAP
      ) {
        return false;
      }
    }
    return true;
  }

  function isCrosswalkSafe(
    context: SimulationContext,
    map: CityMap,
    crosswalkId: string,
    recovering = false,
  ): boolean {
    const crosswalk = context.crosswalksById.get(crosswalkId);
    if (!crosswalk) {
      return false;
    }
    for (const vehicle of [...context.carEntities, ...context.busEntities]) {
      if (!vehicle.isAlive) {
        continue;
      }
      const isBus = context.busEntities.includes(vehicle);
      const data = isBus ? vehicle.read(BusData) : vehicle.read(CarData);
      const halfLength = isBus ? BUS_HALF_LENGTH : CAR_HALF_LENGTH;
      const rotationY = -vehicle.read(Rotation).angle;
      const heading = { x: Math.cos(rotationY), y: -Math.sin(rotationY) };
      if (vehicleOverlapsCrosswalk(vehicle.read(Position), heading, halfLength, crosswalk)) {
        return false;
      }
      const crossingDistance = distanceToCrosswalk(
        createVehicleRemainingPath(context, map, vehicle, isBus),
        crosswalk,
      );
      if (crossingDistance === undefined || crossingDistance > CROSSWALK_SCAN_DISTANCE) {
        continue;
      }
      if (data.insideJunction || (data.reservationGranted && !recovering)) {
        return false;
      }
      const stopped = isBus
        ? vehicle.read(BusData).yielding || vehicle.read(BusData).atStop
        : vehicle.read(CarData).stopped;
      // The body-overlap test above is authoritative for a stationary vehicle.
      // A car already nearer than the preferred stop margin must not deadlock a clear crosswalk.
      if (!stopped && !recovering) {
        return false;
      }
    }
    return true;
  }

  return {
    getCarDistanceToJunction,
    readCarPathProgress: readCarProgress,
    createCarRemainingRoutePoints,
    getCachedBusRoutePoints: geometry.getCachedBusRoutePoints,
    getCrosswalkStopLineDistance,
    getJunctionStopLineDistance,
    vehicleRouteCrossesCrosswalk,
    hasDownstreamRoom,
    constrainMoveForTrafficLeader,
    isSafeInitialTrafficPosition,
    isCrosswalkSafe,
    createVehicleRemainingPath,
    getStopLineDistance: getJunctionStopLineDistance,
    directionOfRoadEdge: (
      map: CityMap,
      edge: Pick<CityMap['edges'][number], 'from' | 'to'>,
      context: SimulationContext,
    ): CardinalDirection => directionOfRoadEdge(map, edge, context.nodesById),
    findBusJunctionApproach: (
      context: SimulationContext,
      map: CityMap,
      bus: Readonly<Pick<ReturnType<typeof BusData.create>, 'routeIndex' | 'edgeProgress'>>,
      maximumDistance: number,
    ) => findBusJunctionApproach(context, map, bus, geometry, maximumDistance),
    distanceToCrosswalk,
  };
}

function distance(left: Point2, right: Point2): number {
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  return Math.sqrt(dx * dx + dy * dy);
}
