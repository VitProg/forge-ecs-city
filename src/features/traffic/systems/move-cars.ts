import type { Entity, World } from '@forge-ecs/core';
import type { CityMap, Point2, VehicleWaitReason } from '../../../shared/contracts';
import type { CarRoutePlan, SimulationContext } from '../../contracts/context';
import { advancePath, followPath, PathFollowing } from '@forge-ecs/path-following';
import { chooseRoadDestinationPlan, chooseNextRoadEdge } from '../../../simulation/traffic-policy';
import type { CardinalDirection } from '../../../simulation/traffic-policy';
import { Position } from '@forge-ecs/movement';
import { CarData } from '../components/car-data';
import { prepareCarPath, readCarPathProgress } from '../prepared-car-path';

const CAR_HALF_LENGTH = 0.8;
const CAR_TURN_ENTRY_DISTANCE = 1.8;
const CROSSWALK_STOP_MARGIN = 0.35;
const STOP_LINE_EPSILON = 0.001;

type CarMovementState = Readonly<{
  roadEdgeId: string;
  nextRoadEdgeId: string;
  lane: number;
  turnProgress: number;
  edgeProgress: number;
}>;

/** Runtime geometry and safety policies used by car movement. */
export interface CarMovementPolicy {
  createCarRemainingRoutePoints(
    context: SimulationContext,
    map: CityMap,
    car: CarMovementState,
    position: Point2,
  ): Point2[];
  constrainMoveForTrafficLeader(
    context: SimulationContext,
    map: CityMap,
    follower: Entity,
    followerPath: readonly Point2[],
    desiredMove: number,
    followerHalfLength: number,
  ): number;
  getRoadEdgeLength(
    map: CityMap,
    edge: CityMap['edges'][number],
    nodesById: SimulationContext['nodesById'],
  ): number;
  directionOfRoadEdge(
    map: CityMap,
    edge: Pick<CityMap['edges'][number], 'from' | 'to'>,
    nodesById: SimulationContext['nodesById'],
  ): CardinalDirection;
  vehicleRouteCrossesCrosswalk(
    context: SimulationContext,
    map: CityMap,
    vehicleId: number,
    crosswalk: CityMap['crosswalks'][number],
  ): boolean;
  getJunctionStopLineDistance(
    context: SimulationContext,
    map: CityMap,
    nodeId: string,
    vehicleKind: 'car',
  ): number;
  distanceToCrosswalk(
    path: readonly Point2[],
    crosswalk: CityMap['crosswalks'][number],
  ): number | undefined;
  createVehicleTurnPath(
    map: CityMap,
    incoming: CityMap['edges'][number],
    outgoing: CityMap['edges'][number],
    laneOffset: number,
    nodesById: SimulationContext['nodesById'],
  ): readonly Point2[];
  positionOnRoadEdge(
    map: CityMap,
    edge: CityMap['edges'][number],
    progress: number,
    laneOffset: number,
    nodesById: SimulationContext['nodesById'],
  ): Point2;
}

export function moveCars(
  context: SimulationContext,
  world: World,
  map: CityMap,
  dt: number,
  decisions: ReadonlyMap<string, 'yield' | 'enter' | 'inside'>,
  policy: CarMovementPolicy,
): void {
  const {
    createCarRemainingRoutePoints,
    constrainMoveForTrafficLeader,
    getRoadEdgeLength,
    directionOfRoadEdge,
    vehicleRouteCrossesCrosswalk,
    getJunctionStopLineDistance,
    distanceToCrosswalk,
    createVehicleTurnPath,
    positionOnRoadEdge,
  } = policy;
  const cars = context.carEntities
    .filter((entity) => entity.isAlive)
    .map((entity) => {
      const data = entity.read(CarData);
      const edge = context.roadEdgesById.get(data.roadEdgeId);
      const following = entity.read(PathFollowing);
      const progress = edge
        ? readCarPathProgress(
            following,
            positionOnRoadEdge(map, edge, 0, data.lane, context.nodesById),
            positionOnRoadEdge(map, edge, 1, data.lane, context.nodesById),
            getRoadEdgeLength(map, edge, context.nodesById),
          )
        : { edgeProgress: 0, turnProgress: -1 };

      return {
        entity,
        data,
        position: entity.read(Position),
        following,
        edgeProgress: progress.edgeProgress,
        turnProgress: progress.turnProgress,
      };
    })
    .sort((left, right) => left.entity.id - right.entity.id);

  if (cars.length === 0) {
    return;
  }

  const roadEdges = [...context.roadEdgesById.values()];
  const edgeById = context.roadEdgesById;
  const speedDistance = 6.1 * dt;
  const desiredMoves = new Map<number, number>();

  for (const car of cars) {
    const data = car.entity.ref(CarData);
    const edge = edgeById.get(data.roadEdgeId);
    const nextEdge = edgeById.get(data.nextRoadEdgeId);

    if (car.turnProgress >= 0) {
      const followingDistance = constrainMoveForTrafficLeader(
        context,
        map,
        car.entity,
        createCarRemainingRoutePoints(
          context,
          map,
          { ...data, edgeProgress: car.edgeProgress, turnProgress: car.turnProgress },
          car.position,
        ),
        speedDistance * data.speedMultiplier,
        CAR_HALF_LENGTH,
      );
      desiredMoves.set(car.entity.id, followingDistance);
      data.yielding = followingDistance + 0.0001 < speedDistance * data.speedMultiplier;
      data.waitReason = data.yielding ? 'downstream' : undefined;
      continue;
    }

    if (!edge || !nextEdge) {
      desiredMoves.set(car.entity.id, 0);
      continue;
    }

    const edgeLength = getRoadEdgeLength(map, edge, context.nodesById);
    const distanceToJunction = edgeLength * (1 - car.edgeProgress);
    const decision = decisions.get(String(car.entity.id));
    let moveDistance = speedDistance * data.speedMultiplier;
    let yielding = false;
    let waitReason: VehicleWaitReason | undefined = context.downstreamBlocked.has(
      String(car.entity.id),
    )
      ? 'downstream'
      : undefined;

    if (decision === 'enter' && !data.insideJunction) {
      data.reservationGranted = true;
      data.reservationNodeId = edge.to;
      data.reservationApproach = directionOfRoadEdge(map, edge, context.nodesById);
      data.reservationExit = directionOfRoadEdge(map, nextEdge, context.nodesById);
    }

    if (
      data.reservationGranted &&
      !data.insideJunction &&
      !context.waitWatchdog.isRecovering(car.entity.id) &&
      context.requestedCrosswalks.some(
        (crosswalk) =>
          crosswalk.junctionNodeId === data.reservationNodeId &&
          vehicleRouteCrossesCrosswalk(context, map, car.entity.id, crosswalk),
      )
    ) {
      data.reservationGranted = false;
      data.reservationNodeId = '';
      data.arrivalTick = -1;
      waitReason = 'pedestrian';
    }

    const hasReservation = data.reservationGranted && data.reservationNodeId === edge.to;

    const junctionStopLineDistance = getJunctionStopLineDistance(context, map, edge.to, 'car');

    if (distanceToJunction <= junctionStopLineDistance && !hasReservation && !data.insideJunction) {
      moveDistance = Math.min(
        moveDistance,
        Math.max(0, distanceToJunction - junctionStopLineDistance),
      );
      yielding = true;
      waitReason ??= context.junctionWaitReasons.get(String(car.entity.id)) ?? 'junction-occupied';
    }

    const carPath = createCarRemainingRoutePoints(
      context,
      map,
      { ...data, edgeProgress: car.edgeProgress, turnProgress: car.turnProgress },
      car.position,
    );
    for (const crosswalk of context.requestedCrosswalks) {
      if (
        context.waitWatchdog.isRecovering(car.entity.id) &&
        !context.activeCrosswalks.includes(crosswalk)
      ) {
        continue;
      }
      if (data.insideJunction) {
        continue;
      }
      const crossingDistance = distanceToCrosswalk(carPath, crosswalk);
      if (crossingDistance === undefined) {
        continue;
      }
      const limit = Math.max(0, crossingDistance - CAR_HALF_LENGTH - CROSSWALK_STOP_MARGIN);
      if (limit + STOP_LINE_EPSILON < moveDistance) {
        moveDistance = Math.min(moveDistance, limit);
        yielding = true;
        waitReason = 'pedestrian';
      }
    }

    for (const leader of cars) {
      if (leader.entity.id === car.entity.id || leader.data.roadEdgeId !== data.roadEdgeId) {
        continue;
      }

      if (leader.edgeProgress > car.edgeProgress) {
        const gap = (leader.edgeProgress - car.edgeProgress) * edgeLength;
        const leaderLimit = Math.max(0, gap - 1.6);
        if (leaderLimit + STOP_LINE_EPSILON < moveDistance) {
          yielding = true;
          waitReason = 'following';
        }
        moveDistance = Math.min(moveDistance, leaderLimit);
      }
    }

    const followingDistance = constrainMoveForTrafficLeader(
      context,
      map,
      car.entity,
      createCarRemainingRoutePoints(
        context,
        map,
        { ...data, edgeProgress: car.edgeProgress, turnProgress: car.turnProgress },
        car.position,
      ),
      moveDistance,
      CAR_HALF_LENGTH,
    );
    if (followingDistance + 0.0001 < moveDistance) {
      moveDistance = followingDistance;
      yielding = true;
      waitReason = 'downstream';
    }

    desiredMoves.set(car.entity.id, moveDistance);
    data.yielding = yielding;
    data.waitReason = data.deadlockReleaseTick === context.tick ? 'deadlock-release' : waitReason;

    if (distanceToJunction <= junctionStopLineDistance + 0.4) {
      if (moveDistance <= 0.0001) {
        if (data.stallSinceTick < 0) {
          data.stallSinceTick = context.tick;
        }
      } else {
        data.stallSinceTick = -1;
      }
    } else {
      data.stallSinceTick = -1;
    }
  }

  context.carsMoved = 0;

  for (const car of cars) {
    const data = car.entity.ref(CarData);
    const edge = edgeById.get(data.roadEdgeId);
    const nextEdge = edgeById.get(data.nextRoadEdgeId);
    const moveDistance = desiredMoves.get(car.entity.id) ?? 0;
    const following = car.entity.ref(PathFollowing);
    const distanceToPathEnd = following.path
      ? Math.max(0, following.path.length - following.distance)
      : 0;

    if (!edge || !nextEdge) {
      continue;
    }

    const edgeLength = getRoadEdgeLength(map, edge, context.nodesById);
    const enteredTurn =
      data.reservationGranted &&
      edgeLength * (1 - car.edgeProgress) - moveDistance <= CAR_TURN_ENTRY_DISTANCE &&
      !data.insideJunction;

    if (enteredTurn) {
      data.insideJunction = true;
      data.reservationGranted = false;
      data.reservationNodeId = edge.to;
      data.reservationApproach = directionOfRoadEdge(map, edge, context.nodesById);
      data.reservationExit = directionOfRoadEdge(map, nextEdge, context.nodesById);
    }

    advancePath(world, car.entity, dt, moveDistance);
    data.stopped = moveDistance <= 0.0001;

    if (moveDistance > 0) {
      context.carsMoved++;
    }

    if (!following.arrived) {
      continue;
    }

    const distanceAfterTurn = Math.max(0, moveDistance - distanceToPathEnd);

    data.previousNodeId = nextEdge.from;
    data.roadEdgeId = nextEdge.id;
    data.insideJunction = false;
    data.reservationGranted = false;
    data.reservationNodeId = '';
    data.arrivalTick = -1;
    data.stallSinceTick = -1;
    data.nextRoadEdgeId = advanceCarRoutePlan(context, roadEdges, car.entity.id, nextEdge);

    const followingEdge = edgeById.get(data.nextRoadEdgeId);
    if (followingEdge?.from === nextEdge.to) {
      const position = car.entity.read(Position);
      const turnPath = createVehicleTurnPath(
        map,
        nextEdge,
        followingEdge,
        data.lane,
        context.nodesById,
      );
      const preparedPath = prepareCarPath(position, turnPath);
      followPath(car.entity, preparedPath, { speed: 6.1 * data.speedMultiplier });
      if (distanceAfterTurn > 0) {
        advancePath(world, car.entity, dt, distanceAfterTurn);
      }
    }
  }
}

function advanceCarRoutePlan(
  context: SimulationContext,
  roadEdges: readonly CityMap['edges'][number][],
  carId: number,
  traversedEdge: CityMap['edges'][number],
): string {
  const existing = context.carPlans.get(carId);
  let plan: CarRoutePlan | undefined;
  if (
    existing &&
    existing.edgeIds[existing.cursor + 1] === traversedEdge.id &&
    traversedEdge.to !== existing.goalNodeId
  ) {
    plan = { ...existing, cursor: existing.cursor + 1 };
  } else {
    const next = chooseRoadDestinationPlan(roadEdges, traversedEdge, () => nextRandom(context));
    plan = next ? { ...next, cursor: 0 } : undefined;
  }
  if (!plan) {
    context.carPlans.delete(carId);
    return (
      chooseNextRoadEdge(roadEdges, traversedEdge.to, traversedEdge.from, () => nextRandom(context))
        ?.id ?? ''
    );
  }
  context.carPlans.set(carId, plan);
  return plan.edgeIds[plan.cursor + 1] ?? '';
}

function nextRandom(context: SimulationContext): number {
  context.randomState ^= context.randomState << 13;
  context.randomState ^= context.randomState >>> 17;
  context.randomState ^= context.randomState << 5;
  return (context.randomState >>> 0) / 0x100000000;
}
