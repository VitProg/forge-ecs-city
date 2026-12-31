import type { Entity, World } from '@forge-ecs/core';
import type { CityMap, Point2, VehicleWaitReason } from '../../../shared/contracts';
import type { SimulationContext } from '../../contracts/context';
import type { CardinalDirection } from '../../../simulation/traffic-policy';
import { Position } from '@forge-ecs/movement';
import { advancePath, followPath, PathFollowing, preparePath } from '@forge-ecs/path-following';
import type { PathSection, PreparedPath } from '@forge-ecs/path-following';
import { BusData } from '../components/bus-data';

const BUS_HALF_LENGTH = 1.1;
const CROSSWALK_STOP_MARGIN = 0.35;
const STOP_LINE_EPSILON = 0.001;
type BusApproach = Readonly<{
  nodeId: string;
  distance: number;
  routeDistance: number;
}>;

/** Runtime geometry and safety policies used by bus movement. */
export interface BusMovementPolicy {
  getCachedBusRoutePoints(
    context: SimulationContext,
    map: CityMap,
    routeIndex: number,
  ): readonly Point2[];
  getPolylineLength(points: readonly Point2[]): number;
  findBusJunctionApproach(
    context: SimulationContext,
    map: CityMap,
    bus: Readonly<{ routeIndex: number; edgeProgress: number }>,
    maximumDistance: number,
  ):
    | (BusApproach & { approachDirection: CardinalDirection; exitDirection: CardinalDirection })
    | undefined;
  getJunctionStopLineDistance(
    context: SimulationContext,
    map: CityMap,
    nodeId: string,
    vehicleKind: 'bus',
  ): number;
  vehicleRouteCrossesCrosswalk(
    context: SimulationContext,
    map: CityMap,
    vehicleId: number,
    crosswalk: CityMap['crosswalks'][number],
  ): boolean;
  getRemainingPolylinePoints(
    points: readonly Point2[],
    routeDistance: number,
    currentPosition: Point2,
  ): Point2[];
  distanceToCrosswalk(
    path: readonly Point2[],
    crosswalk: CityMap['crosswalks'][number],
  ): number | undefined;
  constrainMoveForTrafficLeader(
    context: SimulationContext,
    map: CityMap,
    follower: Entity,
    followerPath: readonly Point2[],
    desiredMove: number,
    followerHalfLength: number,
  ): number;
  pointOnPolyline(points: readonly Point2[], routeDistance: number): Point2;
  directionOnPolyline(points: readonly Point2[], routeDistance: number): Point2;
  rotationYFromPlanarDirection(direction: Point2): number;
}

export function moveBuses(
  context: SimulationContext,
  world: World,
  map: CityMap,
  dt: number,
  decisions: ReadonlyMap<string, 'yield' | 'enter' | 'inside'>,
  policy: BusMovementPolicy,
): void {
  const {
    getCachedBusRoutePoints,
    getPolylineLength,
    findBusJunctionApproach,
    getJunctionStopLineDistance,
    vehicleRouteCrossesCrosswalk,
    getRemainingPolylinePoints,
    distanceToCrosswalk,
    constrainMoveForTrafficLeader,
  } = policy;
  for (const entity of context.busEntities) {
    if (!entity.isAlive) {
      continue;
    }
    const bus = entity.ref(BusData);

    if (bus.atStop) {
      bus.waitReason = undefined;
      bus.dwellRemaining -= dt;

      if (bus.dwellRemaining <= 0) {
        bus.atStop = false;
        bus.edgeProgress = 0;
        bus.nextRouteIndex = (bus.routeIndex + 1) % map.stops.length;
      }
      continue;
    }

    const from = map.stops[bus.routeIndex];
    const to = map.stops[bus.nextRouteIndex];

    if (!from || !to) {
      continue;
    }

    const points = getCachedBusRoutePoints(context, map, bus.routeIndex);
    const length = getPolylineLength(points);
    let following = entity.has(PathFollowing) ? entity.ref(PathFollowing) : undefined;
    if (!following?.path || following.arrived) {
      const startDistance = length * bus.edgeProgress;
      const remainingPoints = getRemainingPolylinePoints(
        points,
        startDistance,
        entity.read(Position),
      );
      const path = prepareBusPath(remainingPoints);
      followPath(entity, path, { speed: context.runtime.busSpeed });
      following = entity.ref(PathFollowing);
    }
    if (!following) {
      continue;
    }
    const activePath = following.path;
    if (!activePath) {
      continue;
    }
    const routeDistance = Math.min(length, length - activePath.length + following.distance);
    const approach = findBusJunctionApproach(context, map, bus, 3.5);
    let moveDistance = context.runtime.busSpeed * dt;
    let yielding = false;
    let waitReason: VehicleWaitReason | undefined = context.downstreamBlocked.has(String(entity.id))
      ? 'downstream'
      : undefined;

    if (
      bus.insideJunction &&
      routeDistance - bus.reservationDistance >=
        getJunctionStopLineDistance(context, map, bus.reservationNodeId, 'bus')
    ) {
      bus.insideJunction = false;
      bus.reservationGranted = false;
      bus.reservationNodeId = '';
      bus.arrivalTick = -1;
      bus.stallSinceTick = -1;
    }

    const decision = decisions.get(String(entity.id));

    if (approach && decision === 'enter' && !bus.insideJunction) {
      bus.reservationGranted = true;
      bus.reservationNodeId = approach.nodeId;
      bus.reservationApproach = approach.approachDirection;
      bus.reservationExit = approach.exitDirection;
    }

    if (
      bus.reservationGranted &&
      !bus.insideJunction &&
      !context.waitWatchdog.isRecovering(entity.id) &&
      context.requestedCrosswalks.some(
        (crosswalk) =>
          crosswalk.junctionNodeId === bus.reservationNodeId &&
          vehicleRouteCrossesCrosswalk(context, map, entity.id, crosswalk),
      )
    ) {
      bus.reservationGranted = false;
      bus.reservationNodeId = '';
      bus.arrivalTick = -1;
      waitReason = 'pedestrian';
    }

    const hasReservation = bus.reservationGranted && bus.reservationNodeId === approach?.nodeId;

    if (approach && !hasReservation && !bus.insideJunction) {
      const stopLineDistance = getJunctionStopLineDistance(context, map, approach.nodeId, 'bus');
      moveDistance = Math.min(moveDistance, Math.max(0, approach.distance - stopLineDistance));
      yielding = true;
      waitReason ??= context.junctionWaitReasons.get(String(entity.id)) ?? 'junction-occupied';
    }

    const busPath = getRemainingPolylinePoints(points, routeDistance, entity.read(Position));
    for (const crosswalk of context.requestedCrosswalks) {
      if (
        context.waitWatchdog.isRecovering(entity.id) &&
        !context.activeCrosswalks.includes(crosswalk)
      ) {
        continue;
      }
      if (bus.insideJunction) {
        continue;
      }
      const crossingDistance = distanceToCrosswalk(busPath, crosswalk);
      if (crossingDistance === undefined) {
        continue;
      }
      const limit = Math.max(0, crossingDistance - BUS_HALF_LENGTH - CROSSWALK_STOP_MARGIN);
      if (limit + STOP_LINE_EPSILON < moveDistance) {
        moveDistance = Math.min(moveDistance, limit);
        yielding = true;
        waitReason = 'pedestrian';
      }
    }

    const followingDistance = constrainMoveForTrafficLeader(
      context,
      map,
      entity,
      getRemainingPolylinePoints(points, routeDistance, entity.read(Position)),
      moveDistance,
      BUS_HALF_LENGTH,
    );
    if (followingDistance + 0.0001 < moveDistance) {
      moveDistance = followingDistance;
      yielding = true;
      waitReason = 'downstream';
    }

    bus.yielding = yielding;
    bus.waitReason = bus.deadlockReleaseTick === context.tick ? 'deadlock-release' : waitReason;

    if (
      approach &&
      approach.distance <= getJunctionStopLineDistance(context, map, approach.nodeId, 'bus') + 0.4
    ) {
      if (moveDistance <= 0.0001) {
        if (bus.stallSinceTick < 0) {
          bus.stallSinceTick = context.tick;
        }
      } else {
        bus.stallSinceTick = -1;
      }
    } else {
      bus.stallSinceTick = -1;
    }

    const nextRouteDistance = Math.min(length, routeDistance + moveDistance);

    if (
      approach &&
      (decision === 'enter' || (hasReservation && decision === 'inside')) &&
      routeDistance < approach.routeDistance &&
      nextRouteDistance >= approach.routeDistance
    ) {
      bus.insideJunction = true;
      bus.reservationGranted = false;
      bus.reservationNodeId = approach.nodeId;
      bus.reservationApproach = approach.approachDirection;
      bus.reservationExit = approach.exitDirection;
      bus.reservationDistance = approach.routeDistance;
    }

    advancePath(world, entity, dt, moveDistance);
    bus.edgeProgress = Math.min(length, length - activePath.length + following.distance) / length;

    if (following.arrived) {
      bus.routeIndex = bus.nextRouteIndex;
      bus.atStop = true;
      bus.dwellRemaining = context.runtime.stopDwellSeconds;
    }
  }
}

/** Подготавливает автобусный путь для общего исполнителя движения. */
function prepareBusPath(points: readonly Point2[]): PreparedPath {
  const sections: PathSection[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (start && end) {
      sections.push({ kind: 'line', start, end });
    }
  }
  return preparePath(sections);
}
