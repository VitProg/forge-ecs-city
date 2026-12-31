import type { Entity, World } from '@forge-ecs/core';
import { Position, PreviousPosition, PreviousRotation, Rotation } from '@forge-ecs/movement';
import { followPath, PathFollowing } from '@forge-ecs/path-following';
import type { RuntimeConfig } from '../../../app/config';
import type { CityMap, Point2 } from '../../../shared/contracts';
import type { CarRoutePlan } from '../../contracts/context';
import { recordCityBuildOperation as recordBuildOperation } from '../../generation/city-build-progress';
import type { CityBuildProgressState } from '../../generation/city-build-progress';
import type { GenerationWorkProgress } from '../../generation/generation-task-controller';
import { CarData } from '../components/car-data';
import type { createCityTrafficClearance } from '../policies/city-traffic-clearance';
import { chooseNextRoadEdge, chooseRoadDestinationPlan } from '../utils/traffic-route-planning';
import { prepareCarPath } from '../prepared-car-path';
import { seededSpeedMultiplier } from '../../generation/deterministic-random';
import {
  directionVectorOfRoadEdge,
  positionOnRoadEdge,
  rotationYFromPlanarDirection,
} from '../utils/vehicle-route-geometry';

/** Dependencies for deterministic car placement and entity creation. */
export interface CreateCarEntitiesOptions {
  readonly world: World;
  readonly map: CityMap;
  readonly nodesById: ReadonlyMap<string, CityMap['nodes'][number]>;
  readonly settings: RuntimeConfig;
  readonly progress: CityBuildProgressState;
  readonly busEntities: readonly Entity[];
  readonly clearance: Pick<
    ReturnType<typeof createCityTrafficClearance>,
    'isSafeInitialTrafficPosition'
  >;
  readonly getCachedCarTurnPath: (
    incoming: CityMap['edges'][number],
    outgoing: CityMap['edges'][number],
    laneOffset: number,
    nodesById: ReadonlyMap<string, CityMap['nodes'][number]>,
  ) => readonly Point2[];
  readonly random: () => number;
}

/** Cars and their initial planned road routes created by one setup pass. */
export interface CreateCarEntitiesResult {
  readonly carEntities: Entity[];
  readonly carPlans: Map<number, CarRoutePlan>;
}

const CAR_LANE_OFFSET = 0.56;

/** Creates cars, preserving deterministic placement order and staged progress. */
export function* createCarEntities(
  options: CreateCarEntitiesOptions,
): Generator<GenerationWorkProgress, CreateCarEntitiesResult, void> {
  const {
    world,
    map,
    nodesById,
    settings,
    progress,
    busEntities,
    clearance,
    getCachedCarTurnPath,
    random,
  } = options;
  const roadEdges = map.edges.filter((edge) => edge.mode === 'road');
  const busIds = new Set(busEntities.map((entity) => entity.id));
  const carEntities: Entity[] = [];
  const carPlans = new Map<number, CarRoutePlan>();

  for (let index = 0; index < settings.carCount; index += 1) {
    let roadEdge: CityMap['edges'][number] | undefined;
    let roadPosition: Point2 | undefined;
    for (let attempt = 0; attempt < 96; attempt += 1) {
      const candidateEdge = roadEdges[Math.floor(random() * roadEdges.length)];
      if (!candidateEdge) {
        yield* recordBuildOperation(progress, 'car-placement-attempts');
        continue;
      }
      const candidateProgress = random() * 0.65;
      const candidatePosition = positionOnRoadEdge(
        map,
        candidateEdge,
        candidateProgress,
        CAR_LANE_OFFSET,
        nodesById,
      );
      const candidateDirection = directionVectorOfRoadEdge(map, candidateEdge, nodesById);
      if (
        !clearance.isSafeInitialTrafficPosition(
          candidatePosition,
          candidateDirection,
          [...busEntities, ...carEntities],
          busIds,
        )
      ) {
        yield* recordBuildOperation(progress, 'car-placement-attempts');
        continue;
      }
      roadEdge = candidateEdge;
      roadPosition = candidatePosition;
      yield* recordBuildOperation(progress, 'car-placement-attempts');
      break;
    }

    if (!roadEdge || !roadPosition) {
      yield* recordBuildOperation(progress, 'car-skipped');
      continue;
    }

    const initialDirection = directionVectorOfRoadEdge(map, roadEdge, nodesById);
    const initialRotation = rotationYFromPlanarDirection(initialDirection);
    const speedMultiplier = seededSpeedMultiplier(settings.seed, index, 0xca71, 0.95, 1.05);
    const selectedPlan = chooseRoadDestinationPlan(roadEdges, roadEdge, random);
    const nextRoadEdgeId =
      selectedPlan?.edgeIds[1] ??
      chooseNextRoadEdge(roadEdges, roadEdge.to, roadEdge.from, random)?.id;
    const initialNextRoadEdge = map.edges.find((candidate) => candidate.id === nextRoadEdgeId);
    const car = world
      .newEntity()
      .set(Position, { x: roadPosition.x, y: roadPosition.y })
      .set(PreviousPosition, { x: roadPosition.x, y: roadPosition.y })
      .set(Rotation, { angle: -initialRotation })
      .set(PreviousRotation, { angle: -initialRotation })
      .set(PathFollowing, {
        path: undefined,
        distance: 0,
        speed: 6.1 * speedMultiplier,
        maxDistancePerUpdate: Number.POSITIVE_INFINITY,
        paused: false,
        arrived: false,
      })
      .set(CarData, {
        speedMultiplier,
        roadEdgeId: roadEdge.id,
        nextRoadEdgeId: nextRoadEdgeId ?? '',
        previousNodeId: roadEdge.from,
        lane: CAR_LANE_OFFSET,
        stopped: false,
        yielding: false,
        waitReason: undefined,
        deadlockReleaseTick: -1,
        arrivalTick: -1,
        stallSinceTick: -1,
        reservationNodeId: '',
        reservationGranted: false,
        reservationApproach: 'north',
        reservationExit: 'north',
        insideJunction: false,
      });

    if (initialNextRoadEdge) {
      followPath(
        car,
        prepareCarPath(
          roadPosition,
          getCachedCarTurnPath(roadEdge, initialNextRoadEdge, CAR_LANE_OFFSET, nodesById),
        ),
        { speed: 6.1 * speedMultiplier },
      );
    }

    carEntities.push(car);
    if (selectedPlan) {
      carPlans.set(car.id, { ...selectedPlan, cursor: 0 });
    }
    yield* recordBuildOperation(progress, 'car-entities');
  }

  return { carEntities, carPlans };
}
