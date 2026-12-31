import { normalizeConfig, type RuntimeConfig } from '../app/config';
import { CityMovementFeature } from '../features/movement/movement-feature';
import { CityMapFeature } from '../features/city-map/city-map-feature';
import { createPedestriansFeature } from '../features/pedestrians/pedestrians-feature';
import { createTrafficFeature } from '../features/traffic/traffic-feature';
import { moveCars as moveCarEntities } from '../features/traffic/systems/move-cars';
import type { CarMovementPolicy } from '../features/traffic/systems/move-cars';
import { resolveJunctionTraffic } from '../features/traffic/systems/resolve-junction-traffic';
import { createTransitFeature } from '../features/transit/transit-feature';
import { moveBuses as moveBusEntities } from '../features/transit/systems/move-buses';
import type { BusMovementPolicy } from '../features/transit/systems/move-buses';
import {
  findBusJunctionApproach,
  type BusRouteGeometry,
} from '../features/transit/systems/find-bus-junction-approach';
import { createSimulationLifecycleFeature } from '../features/simulation/simulation-lifecycle-feature';
import type { CarRoutePlan, SimulationContext } from '../features/contracts/context';
import { ResidentDomain, TravelChoiceChannel } from '../features/pedestrians/travel-utility-domain';
import { Position, PreviousPosition, PreviousRotation, Rotation } from '@forge-ecs/movement';
import { followPath, PathFollowing } from '@forge-ecs/path-following';
import { NodeData } from '../features/city-map/components/node-data';
import { CityStaticVisual } from '../features/city-map/components/static-visual-data';
import { CityStopVisual } from '../features/city-map/components/city-stop-visual';
import { CityRoadSurfaceVisual } from '../features/city-map/components/road-surface-visual';
import { CityParkVisual } from '../features/city-map/components/park-visual';
import { CityCrosswalkVisual } from '../features/city-map/components/crosswalk-visual';
import { CityRoadJunctionVisual } from '../features/city-map/components/road-junction-visual';
import { CityGroundVisual } from '../features/city-map/components/ground-visual';
import { CityEntranceVisual } from '../features/city-map/components/entrance-visual';
import { createCityStaticVisualLayout } from '../features/city-map/static-visual-layout';
import { createCityRoadSurfaceLayout } from '../features/city-map/road-surface-layout';
import { createCityParkVisualLayout } from '../features/city-map/park-visual-layout';
import { createCityCrosswalkVisualLayout } from '../features/city-map/crosswalk-visual-layout';
import { createCityRoadJunctionVisualLayout } from '../features/city-map/road-junction-visual-layout';
import { createCityGroundVisualLayout } from '../features/city-map/ground-visual-layout';
import { createCityEntranceVisualLayout } from '../features/city-map/entrance-visual-layout';
import { ResidentData } from '../features/pedestrians/components/resident-data';
import { TravelUtility } from '../features/pedestrians/components/travel-utility';
import { ResidentTag } from '../features/pedestrians/tags/resident-tag';
import type { ResidentPurpose, ResidentStage } from '../features/pedestrians/contracts';
import { BusData } from '../features/transit/components/bus-data';
import { CarData } from '../features/traffic/components/car-data';
import { WaitingAt, OnBus } from '../features/transit/relations/passenger-relations';
import { all, createWorld, type Entity, type FeatureDef, type World } from '@forge-ecs/core';
import { createUtilityAI } from '@forge-ecs/utility-ai';
import { createSpatialIndex } from '@forge-ecs/spatial';
import { createCrowdResolver, CrowdBody } from '@forge-ecs/crowd';
import type { CrowdCorridor, CrowdResolver } from '@forge-ecs/crowd';
import {
  prepareCarPath,
  readCarPathProgress,
  type CarPathProgress,
} from '../features/traffic/prepared-car-path';
import {
  PedestrianQueueSlots,
  pedestrianCrowdBody,
  pedestrianRadius,
  pedestrianSeparation,
  queueSlotPosition,
} from './pedestrian-crowd';
import { createInitialResidentPlacements } from './resident-initialization';
import { distanceToCrosswalk, vehicleOverlapsCrosswalk } from './crosswalk-geometry';
import { createWaitWatchdog } from './wait-watchdog';
import type {
  CityBlockRecord,
  CityMap,
  CityRenderFrame,
  CitySimulation,
  CitySimulationConfig,
  CityStats,
  Point2,
  RenderEntityRecord,
  RenderPickableActor,
  RenderPose,
  RenderStopRecord,
  SelectedDebugRecord,
  SelectedStopRecord,
  VehicleWaitReason,
} from '../shared/contracts';
import { createFixedCityMap } from './city-map';
import { createWalkingRouteIndex } from './walking-route-index';
import {
  observePedestrianAttempt,
  resetPedestrianRecoveryRoute,
  resetPedestrianStallTimer,
} from './pedestrian-recovery';
import type { GenerationWorkProgress } from '../features/generation/generation-task-controller';
import {
  constrainFollowerAdvance,
  prepareTrafficPath,
  chooseRoadDestinationPlan,
  chooseNextRoadEdge,
  type CardinalDirection,
} from './traffic-policy';

const EMPTY_RENDER_ENTITIES: readonly RenderEntityRecord[] = [];

const CAR_HALF_LENGTH = 0.8;
const CAR_TURN_ENTRY_DISTANCE = 1.8;
const CAR_TURN_EXIT_DISTANCE = 2.4;
const TRAFFIC_LANE_OFFSET = 0.56;
const CAR_LANE_OFFSET = TRAFFIC_LANE_OFFSET;
const BUS_HALF_LENGTH = 1.1;
const BUS_LANE_OFFSET = TRAFFIC_LANE_OFFSET;
const CROSSWALK_STOP_MARGIN = 0.35;
const STOP_LINE_EPSILON = 0.001;
const CROSSWALK_SCAN_DISTANCE = 8.5;
const TRAFFIC_LANE_MATCH_TOLERANCE = 0.85;
const TRAFFIC_MERGE_APPROACH_TOLERANCE = 1.5;
const TRAFFIC_BODY_GAP = 0.55;
const TRAFFIC_RECOVERY_BODY_GAP = 0.05;
const busRouteGeometry: BusRouteGeometry = {
  getCachedBusRoutePoints,
  getPolylineLength,
  getBusRoutePoints,
};
type SimulationWorld = World;
type SimEntity = Entity;

interface BuildProgressState {
  operationsCompleted: number;
  phase: string;
  phaseOperationsCompleted: number;
}

function createBuildProgressState(): BuildProgressState {
  return { operationsCompleted: 0, phase: 'runtime-setup', phaseOperationsCompleted: 0 };
}

function* recordBuildOperation(
  state: BuildProgressState,
  phase: string,
): Generator<GenerationWorkProgress, void, void> {
  if (state.phase !== phase) {
    state.phase = phase;
    state.phaseOperationsCompleted = 0;
  }
  state.operationsCompleted += 1;
  state.phaseOperationsCompleted += 1;
  yield {
    phase: state.phase,
    operationsCompleted: state.operationsCompleted,
    phaseOperationsCompleted: state.phaseOperationsCompleted,
  };
}

function drainRuntimeGenerator<T>(generator: Generator<GenerationWorkProgress, T, void>): T {
  let step = generator.next();
  while (!step.done) {
    step = generator.next();
  }
  return step.value;
}

function drainCitySimulationGenerator(
  generator: Generator<GenerationWorkProgress, CitySimulation, void>,
): CitySimulation {
  return drainRuntimeGenerator(generator);
}

/** Projects pickable actor poses from live ECS components for one pointer tap. */
function readPickableActors(world: SimulationWorld, alpha: number): readonly RenderPickableActor[] {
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

/** Creates a seeded headless city simulation by draining the shared staged builder. */
export function createCitySimulation(
  config: CitySimulationConfig = {},
  mapOverride?: CityMap,
  presentationFeature?: FeatureDef,
): CitySimulation {
  return drainCitySimulationGenerator(
    createCitySimulationGenerator(config, mapOverride, presentationFeature),
  );
}

/** Builds a simulation in resumable entity and derived-state stages. */
export function* createCitySimulationGenerator(
  config: CitySimulationConfig = {},
  mapOverride?: CityMap,
  presentationFeature?: FeatureDef,
): Generator<GenerationWorkProgress, CitySimulation, void> {
  let runtime = normalizeConfig(config);
  let map = resolveSimulationMap(runtime, mapOverride);
  let disposed = false;
  let accumulator = 0;
  let world!: SimulationWorld;
  let context!: SimulationContext;
  let cachedFrame: CityRenderFrame | undefined;
  let cachedSelection = '';
  let cachedEntityRecordsIncluded = true;
  const generationProgress = createBuildProgressState();
  const ecsWorldListeners = new Set<(activeWorld: World | undefined) => void>();
  const notifyEcsWorldChanged = (activeWorld: World | undefined): void => {
    for (const listener of [...ecsWorldListeners]) {
      listener(activeWorld);
    }
  };

  const createRuntime = function* (
    settings: RuntimeConfig,
    cityMap: CityMap,
    progress: BuildProgressState,
  ): Generator<
    GenerationWorkProgress,
    {
      world: SimulationWorld;
      context: SimulationContext;
    },
    void
  > {
    const map = cityMap;
    const resolveJunctions = (context: SimulationContext, cityMap: CityMap) => {
      return resolveJunctionTraffic(context, cityMap, {
        getCarDistanceToJunction(runtimeContext, mapForPolicy, carEntity) {
          const car = carEntity.read(CarData);
          const edge = runtimeContext.roadEdgesById.get(car.roadEdgeId);
          if (!edge) {
            return Number.POSITIVE_INFINITY;
          }
          const progress = readCityCarPathProgress(runtimeContext, mapForPolicy, carEntity, car);
          return (
            getRoadEdgeLength(mapForPolicy, edge, runtimeContext.nodesById) *
            (1 - progress.edgeProgress)
          );
        },
        getStopLineDistance(runtimeContext, mapForPolicy, nodeId, vehicleKind) {
          return getJunctionStopLineDistance(runtimeContext, mapForPolicy, nodeId, vehicleKind);
        },
        directionOfRoadEdge(mapForPolicy, edge, runtimeContext) {
          return directionOfRoadEdge(mapForPolicy, edge, runtimeContext.nodesById);
        },
        findBusJunctionApproach(runtimeContext, mapForPolicy, bus, maximumDistance) {
          return findBusJunctionApproach(
            runtimeContext,
            mapForPolicy,
            bus,
            busRouteGeometry,
            maximumDistance,
          );
        },
        vehicleRouteCrossesCrosswalk(runtimeContext, mapForPolicy, vehicleId, crosswalk) {
          return vehicleRouteCrossesCrosswalk(runtimeContext, mapForPolicy, vehicleId, crosswalk);
        },
        hasDownstreamRoom(runtimeContext, mapForPolicy, vehicleId) {
          return hasDownstreamRoom(runtimeContext, mapForPolicy, vehicleId);
        },
      });
    };
    const carTurnPointsByKey = new Map<string, readonly Point2[]>();
    const getCachedCarTurnPath = (
      incoming: CityMap['edges'][number],
      outgoing: CityMap['edges'][number],
      laneOffset: number,
      nodesById: SimulationContext['nodesById'],
    ): readonly Point2[] => {
      const key = JSON.stringify([incoming.id, outgoing.id, laneOffset]);
      const cached = carTurnPointsByKey.get(key);

      if (cached) {
        return cached;
      }

      const points = Object.freeze(
        createVehicleTurnPath(map, incoming, outgoing, laneOffset, nodesById).map((point) =>
          Object.freeze({ x: point.x, y: point.y }),
        ),
      );
      carTurnPointsByKey.set(key, points);

      return points;
    };
    const carMovementPolicy: CarMovementPolicy = {
      createCarRemainingRoutePoints,
      constrainMoveForTrafficLeader,
      getRoadEdgeLength(mapForPolicy, edge, nodesById) {
        return getRoadEdgeLength(mapForPolicy, edge, nodesById);
      },
      directionOfRoadEdge(mapForPolicy, edge, nodesById) {
        return directionOfRoadEdge(mapForPolicy, edge, nodesById);
      },
      vehicleRouteCrossesCrosswalk,
      getJunctionStopLineDistance,
      distanceToCrosswalk,
      createVehicleTurnPath(_map, incoming, outgoing, laneOffset, nodesById) {
        return getCachedCarTurnPath(incoming, outgoing, laneOffset, nodesById);
      },
      positionOnRoadEdge,
    };
    const busMovementPolicy: BusMovementPolicy = {
      getCachedBusRoutePoints,
      getPolylineLength,
      findBusJunctionApproach(context, cityMap, bus, maximumDistance) {
        return findBusJunctionApproach(context, cityMap, bus, busRouteGeometry, maximumDistance);
      },
      getJunctionStopLineDistance,
      vehicleRouteCrossesCrosswalk,
      getRemainingPolylinePoints,
      distanceToCrosswalk,
      constrainMoveForTrafficLeader,
      pointOnPolyline,
      directionOnPolyline,
      rotationYFromPlanarDirection,
    };
    const ecs = createWorld();
    const contextRef: { current: SimulationContext | undefined } = { current: undefined };
    const getContext = (): SimulationContext => {
      const current = contextRef.current;

      if (!current) {
        throw new Error('Simulation context is not ready yet');
      }

      return current;
    };

    ecs
      .addFeature(CityMovementFeature)
      .addFeature(CityMapFeature)
      .addFeature(
        createPedestriansFeature({
          map,
          getContext,
          moveResidents,
          syncResidentSpatialIndex,
        }),
      )
      .addFeature(
        createTransitFeature({
          map,
          getContext,
          moveBuses(context, runtimeWorld, cityMap, dt, decisions) {
            moveBusEntities(context, runtimeWorld, cityMap, dt, decisions, busMovementPolicy);
          },
          syncPassengersToBuses,
          processBusStops,
        }),
      )
      .addFeature(
        createTrafficFeature({
          map,
          getContext,
          refreshCrossingOccupancy,
          resolveJunctionTraffic: resolveJunctions,
          moveCars(context, world, cityMap, dt, decisions) {
            moveCarEntities(context, world, cityMap, dt, decisions, carMovementPolicy);
          },
        }),
      )
      .addFeature(createSimulationLifecycleFeature({ map, getContext, updateWaitWatchdogs }));

    if (presentationFeature) {
      ecs.addFeature(presentationFeature);
    }

    const spatial = createSpatialIndex(ecs, {
      position: Position,
      readPosition(position) {
        return position;
      },
      cellSize: 4,
    });
    const travelAI = createUtilityAI(ecs, ResidentDomain, -100);
    let runtimeTransferred = false;
    let pedestrianCrowd: CrowdResolver | undefined;

    try {
      // The world is registered before generation starts. Updates run only after assembly.
      // Each runtime owns its temporary decisions; no state is shared between worlds.
      ecs.initialize();
      pedestrianCrowd = createCrowdResolver(ecs, {
        cellSize: 1.5,
        maxBodyRadius: 0.22 / 1.5,
        maxPersonalClearance: 0.08 / 1.5,
      });
      if (!pedestrianCrowd) {
        throw new Error('Pedestrian crowd resolver was not created');
      }

      const nodeEntities = new Map<string, SimEntity>();
      const nodesById = new Map(map.nodes.map((node) => [node.id, node]));
      const roadNodesByPosition = new Map(
        map.nodes
          .filter((node) => node.kind === 'road')
          .map((node) => [`${node.position.x},${node.position.y}`, node]),
      );
      const edgesById = new Map(map.edges.map((edge) => [edge.id, edge]));
      const crosswalksById = new Map(map.crosswalks.map((crosswalk) => [crosswalk.id, crosswalk]));
      const stopEntities: SimEntity[] = [];
      const busEntities: SimEntity[] = [];
      const residentEntities: SimEntity[] = [];
      const carEntities: SimEntity[] = [];
      const walkEdgesByFrom = new Map<string, CityMap['edges'][number][]>();
      const walkEdgesByPair = new Map<string, CityMap['edges'][number]>();

      for (const edge of map.edges) {
        if (edge.mode === 'walk') {
          const outgoing = walkEdgesByFrom.get(edge.from) ?? [];
          outgoing.push(edge);
          walkEdgesByFrom.set(edge.from, outgoing);
          walkEdgesByPair.set(`${edge.from}>${edge.to}`, edge);
        }
        yield* recordBuildOperation(progress, 'walk-edge-index');
      }

      for (const node of map.nodes) {
        const entity = ecs
          .newEntity()
          .set(Position, { x: node.position.x, y: node.position.y })
          .set(PreviousPosition, { x: node.position.x, y: node.position.y })
          .set(NodeData, { key: node.id, kind: node.kind });

        nodeEntities.set(node.id, entity);
        yield* recordBuildOperation(progress, 'map-node-entities');
      }

      const groundDescriptor = createCityGroundVisualLayout(map);
      ecs
        .newEntity()
        .set(Position, { x: groundDescriptor.position.x, y: groundDescriptor.position.y })
        .set(CityGroundVisual, groundDescriptor.visual);
      yield* recordBuildOperation(progress, 'ground-visual-entity');

      for (const descriptor of createCityStaticVisualLayout(map)) {
        ecs
          .newEntity()
          .set(Position, { x: descriptor.position.x, y: descriptor.position.y })
          .set(CityStaticVisual, descriptor.visual);
        yield* recordBuildOperation(progress, 'static-visual-entities');
      }

      for (const descriptor of createCityRoadSurfaceLayout(map)) {
        ecs
          .newEntity()
          .set(Position, { x: descriptor.position.x, y: descriptor.position.y })
          .set(CityRoadSurfaceVisual, descriptor.visual);
        yield* recordBuildOperation(progress, 'road-surface-entities');
      }

      for (const descriptor of createCityParkVisualLayout(map)) {
        ecs
          .newEntity()
          .set(Position, { x: descriptor.position.x, y: descriptor.position.y })
          .set(Rotation, { angle: -descriptor.rotationY })
          .set(CityParkVisual, descriptor.visual);
        yield* recordBuildOperation(progress, 'park-visual-entities');
      }

      for (const descriptor of createCityCrosswalkVisualLayout(map)) {
        ecs
          .newEntity()
          .set(Position, { x: descriptor.position.x, y: descriptor.position.y })
          .set(CityCrosswalkVisual, descriptor.visual);
        yield* recordBuildOperation(progress, 'crosswalk-visual-entities');
      }

      for (const descriptor of createCityRoadJunctionVisualLayout(map)) {
        const entity = nodeEntities.get(descriptor.visual.nodeId);
        if (entity) {
          entity.set(CityRoadJunctionVisual, descriptor.visual);
        }
        yield* recordBuildOperation(progress, 'road-junction-visuals');
      }

      for (const descriptor of createCityEntranceVisualLayout(map)) {
        const entity = nodeEntities.get(descriptor.visual.entranceNodeId);
        if (entity) {
          entity.set(CityEntranceVisual, descriptor.visual);
        }
        yield* recordBuildOperation(progress, 'entrance-visuals');
      }

      for (const stop of map.stops) {
        const entity = nodeEntities.get(stop.platformNodeId);

        if (entity) {
          const sideX = stop.platformPosition.x - stop.position.x;
          const sideY = stop.platformPosition.y - stop.position.y;
          const sideLength = Math.max(0.001, Math.hypot(sideX, sideY));
          entity.set(CityStopVisual, {
            stopId: stop.id,
            rotationY: Math.atan2(sideX / sideLength, sideY / sideLength),
          });
          stopEntities.push(entity);
        }
        yield* recordBuildOperation(progress, 'stop-references');
      }

      const random = createRandom(settings.seed);
      const homeBlocks = map.blocks.filter((block) => block.kind === 'housing');
      const workBlocks = map.blocks.filter((block) => block.kind === 'work');
      const parkBlocks = map.blocks.filter((block) => block.kind === 'park');
      const walkRoutes = createWalkingRouteIndex(map);
      const initialPlacements = createInitialResidentPlacements(
        map,
        settings.residentCount,
        settings.seed,
        {
          busCount: settings.busCount,
          busCapacity: settings.busCapacity,
        },
      );
      const initialPlacementByIndex = new Map(
        initialPlacements.map((placement) => [placement.residentIndex, placement]),
      );
      const initialRiders: Array<{ resident: SimEntity; busIndex: number }> = [];
      const initialQueueSlots = new PedestrianQueueSlots();

      for (let index = 0; index < settings.residentCount; index++) {
        const placement = initialPlacementByIndex.get(index);
        const homeBlock = homeBlocks[Math.floor(random() * homeBlocks.length)];
        const workBlock = workBlocks[Math.floor(random() * workBlocks.length)];
        const parkBlock = parkBlocks[Math.floor(random() * parkBlocks.length)];
        const randomTripIntent: ResidentPurpose = random() < 0.18 ? 'park' : 'work';
        const plannedNode = placement
          ? map.nodes.find((node) => node.id === placement.targetNodeId)
          : undefined;
        const plannedBlock = plannedNode
          ? map.blocks.find((block) => getBlockEntranceNodeIds(block).includes(plannedNode.id))
          : undefined;
        const tripIntent: ResidentPurpose =
          (placement?.stage === 'walking' || placement?.stage === 'inside-building') && plannedBlock
            ? plannedBlock.kind === 'park'
              ? 'park'
              : plannedBlock.kind === 'work'
                ? 'work'
                : 'home'
            : randomTripIntent;
        const destinationBlock =
          placement?.stage === 'walking' || placement?.stage === 'inside-building'
            ? plannedBlock
            : tripIntent === 'park'
              ? parkBlock
              : workBlock;
        const homeNode = homeBlock
          ? map.nodes.find((node) => node.id === homeBlock.entranceNodeId)
          : undefined;
        const workNode = workBlock
          ? map.nodes.find((node) => node.id === workBlock.entranceNodeId)
          : undefined;
        const parkNode =
          parkBlock && homeNode
            ? chooseBlockEntrance(map, parkBlock, homeNode.id, walkRoutes)
            : undefined;
        const destinationNode = destinationBlock
          ? plannedNode &&
            (placement?.stage === 'walking' || placement?.stage === 'inside-building')
            ? plannedNode
            : tripIntent === 'park'
              ? parkNode
              : map.nodes.find((node) => node.id === destinationBlock.entranceNodeId)
          : undefined;
        const placedOriginStopIndex =
          placement?.stage === 'waiting'
            ? (placement.stopIndex ?? -1)
            : placement?.stage === 'riding'
              ? (map.stops.find((stop) => stop.nodeId === placement.fromNodeId)?.routeIndex ?? -1)
              : placement
                ? nearestStopIndex(map, placement.currentNodeId, walkRoutes)
                : -1;
        const originStopIndex =
          placedOriginStopIndex >= 0
            ? placedOriginStopIndex
            : homeNode
              ? nearestStopIndex(map, homeNode.id, walkRoutes)
              : -1;
        const destinationStopIndex =
          placement?.stage === 'riding'
            ? (placement.stopIndex ?? -1)
            : destinationNode
              ? nearestStopIndex(map, destinationNode.id, walkRoutes)
              : -1;
        const originStop = map.stops[originStopIndex];

        if (
          !homeNode ||
          !workNode ||
          !parkNode ||
          !destinationNode ||
          !originStop ||
          destinationStopIndex < 0
        ) {
          yield* recordBuildOperation(progress, 'resident-skipped');
          continue;
        }

        const initialSpawn = placement
          ? { position: placement.position, currentNodeId: placement.currentNodeId }
          : initialResidentWalkPosition(map, walkEdgesByFrom, homeNode.id, 0);
        const homePosition = initialSpawn.position;
        const initialStage: ResidentStage =
          placement?.stage === 'waiting'
            ? 'waiting'
            : placement?.stage === 'riding'
              ? 'riding'
              : placement?.stage === 'inside-building'
                ? 'inside-building'
                : 'walking-to-destination';
        const initialPurpose =
          placement?.stage === 'inside-building' && plannedBlock
            ? plannedBlock.kind === 'work'
              ? 'work'
              : 'home'
            : 'home';
        const resident = ecs
          .newEntity()
          .set(Position, { x: homePosition.x, y: homePosition.y })
          .set(PreviousPosition, { x: homePosition.x, y: homePosition.y })
          .set(CrowdBody, {
            ...pedestrianCrowdBody(pedestrianRadius(settings.seed, index)),
            priority: 0,
          })
          .set(TravelUtility, { walkScore: 0, busScore: 0 })
          .set(ResidentData, {
            currentNodeId: initialSpawn.currentNodeId,
            nextWalkNodeId: placement?.stage === 'walking' ? (placement.toNodeId ?? '') : '',
            speedMultiplier: seededSpeedMultiplier(settings.seed, index, 0x4a19, 0.85, 1.15),
            rotationY: 0,
            previousRotationY: 0,
            homeNodeId: homeNode.id,
            workNodeId: workNode.id,
            parkNodeId: parkNode.id,
            destinationNodeId: destinationNode.id,
            originStopNodeId: originStop.platformNodeId,
            targetNodeId: placement?.targetNodeId ?? destinationNode.id,
            travelMode:
              placement?.stage === 'waiting' || placement?.stage === 'riding' ? 'bus' : 'walk',
            currentPurpose: initialPurpose,
            tripIntent,
            originStopIndex,
            destinationStopIndex,
            stage: initialStage,
            crosswalkId: '',
            curbWaitRemaining: 0,
            resumeStage: 'walking-to-stop',
            queueSequence: placement?.stage === 'waiting' ? index : -1,
            tripCount: 0,
            transitBoardings: placement?.stage === 'riding' ? 1 : 0,
            transitAlightings: 0,
            completedTransitTrips: 0,
            currentTripOnBus: placement?.stage === 'riding',
            currentTripAlighted: false,
            arrivalDelay: 0,
            stalledWalkSeconds: 0,
            recoveryFadeRemaining: 0,
            buildingDwellRemaining:
              placement?.stage === 'inside-building' ? (placement.dwellSeconds ?? 5) : 0,
          })
          .setTag(ResidentTag);

        residentEntities.push(resident);
        if (placement?.stage === 'waiting') {
          const stopEntity = nodeEntities.get(originStop.platformNodeId);
          if (stopEntity) {
            resident.link(WaitingAt, stopEntity);
            initialQueueSlots.acquire(originStop.id, resident.id);
          }
        } else if (placement?.stage === 'riding') {
          initialRiders.push({ resident, busIndex: placement.busIndex ?? 0 });
        }
        yield* recordBuildOperation(progress, 'resident-entities');
      }

      for (let index = 0; index < settings.busCount; index++) {
        const ridingPlacement = initialPlacements.find(
          (placement) => placement.stage === 'riding' && placement.busIndex === index,
        );
        const fromStop = ridingPlacement
          ? map.stops.find((stop) => stop.nodeId === ridingPlacement.fromNodeId)
          : undefined;
        const routeIndex = fromStop?.routeIndex ?? index % map.stops.length;
        const firstStop = map.stops[routeIndex];

        if (!firstStop) {
          yield* recordBuildOperation(progress, 'bus-skipped');
          continue;
        }

        const initialRoute = createBusLaneRoutePoints(map, routeIndex);
        const routeProgress = ridingPlacement?.routeProgress ?? 0;
        const position = ridingPlacement
          ? pointOnPolyline(initialRoute, getPolylineLength(initialRoute) * routeProgress)
          : (initialRoute[0] ?? firstStop.position);
        const initialDirection = directionOnPolyline(
          initialRoute,
          getPolylineLength(initialRoute) * routeProgress,
        );
        const initialRotation = rotationYFromPlanarDirection(initialDirection);
        const bus = ecs
          .newEntity()
          .set(Position, { x: position.x, y: position.y })
          .set(PreviousPosition, { x: position.x, y: position.y })
          .set(Rotation, { angle: -initialRotation })
          .set(PreviousRotation, { angle: -initialRotation })
          .set(BusData, {
            routeIndex,
            nextRouteIndex: (routeIndex + 1) % map.stops.length,
            edgeProgress: routeProgress,
            dwellRemaining: ridingPlacement ? 0 : settings.stopDwellSeconds,
            atStop: !ridingPlacement,
            yielding: false,
            waitReason: undefined,
            deadlockReleaseTick: -1,
            arrivalTick: -1,
            stallSinceTick: -1,
            reservationNodeId: '',
            reservationGranted: false,
            reservationApproach: 'north',
            reservationExit: 'north',
            reservationDistance: 0,
            insideJunction: false,
          });

        busEntities.push(bus);
        yield* recordBuildOperation(progress, 'bus-entities');
      }

      for (const rider of initialRiders) {
        const bus = busEntities[rider.busIndex];
        if (bus) {
          rider.resident.link(OnBus, bus);
        }
        yield* recordBuildOperation(progress, 'rider-links');
      }

      const roadEdges = map.edges.filter((edge) => edge.mode === 'road');
      const busIds = new Set(busEntities.map((entity) => entity.id));
      const carPlans = new Map<number, CarRoutePlan>();

      for (let index = 0; index < settings.carCount; index++) {
        let roadEdge: CityMap['edges'][number] | undefined;
        let roadPosition: Point2 | undefined;
        for (let attempt = 0; attempt < 96; attempt++) {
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
            !isSafeInitialTrafficPosition(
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
        const car = ecs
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

      contextRef.current = {
        nodesById,
        roadNodesByPosition,
        edgesById,
        crosswalksById,
        nodeEntities,
        stopEntities,
        busEntities,
        residentEntities,
        residentRows: new Map(
          residentEntities.map((entity) => {
            return [entity.id, { entity, data: entity.ref(ResidentData) }] as const;
          }),
        ),
        carEntities,
        walkRoutes,
        walkEdgesByFrom,
        walkEdgesByPair,
        roadEdgesById: new Map(
          map.edges.filter((edge) => edge.mode === 'road').map((edge) => [edge.id, edge]),
        ),
        busRoutePoints: map.stops.map((_stop, index) => createBusLaneRoutePoints(map, index)),
        carPlans,
        trafficPaths: new Map(),
        preparedTrafficPaths: new WeakMap(),
        exposedResidents: [],
        pedestrianCrowd,
        waitWatchdog: createWaitWatchdog(30, 3),
        pedestrianQueueSlots: initialQueueSlots,
        crossingOccupancy: new Map(
          map.crosswalks.map((crosswalk) => [
            crosswalk.id,
            { waitingCount: 0, crossingCount: 0, requestCount: 0 },
          ]),
        ),
        requestedCrosswalks: [],
        activeCrosswalks: [],
        downstreamBlocked: new Set(),
        junctionWaitReasons: new Map(),
        junctionStopDistances: new Map(),
        spatial,
        travelAI,
        runtime: settings,
        junctionDecisions: new Map(),
        randomState: settings.seed >>> 0,
        tick: 0,
        // Initial stop queues already use resident indices as their arrival order.
        sequence: settings.residentCount,
        completedTrips: 0,
        completedTransitTrips: 0,
        selectedEntity: undefined,
        carsMoved: 0,
      };
      const runtimeContext = getContext();

      for (const resident of residentEntities) {
        spatial.update(resident);
        travelAI.add(resident);
        yield* recordBuildOperation(progress, 'resident-index');
      }

      for (const resident of residentEntities) {
        updateTravelUtility(runtimeContext, resident, map);
        travelAI.request(resident, TravelChoiceChannel);
        yield* recordBuildOperation(progress, 'resident-travel-requests');
      }

      runtimeTransferred = true;
      return {
        world: ecs,
        context: runtimeContext,
      };
    } finally {
      if (!runtimeTransferred) {
        pedestrianCrowd?.dispose();
        travelAI.dispose();
        spatial.dispose();
        ecs.dispose();
      }
    }
  };

  const replaceRuntime = (settings: RuntimeConfig, mapOverride?: CityMap): void => {
    const nextMap = resolveSimulationMap(settings, mapOverride);
    const created = drainRuntimeGenerator(
      createRuntime(settings, nextMap, createBuildProgressState()),
    );

    const previousWorld = world;
    const previousContext = context;
    runtime = settings;
    map = nextMap;
    accumulator = 0;
    world = created.world;
    context = created.context;

    try {
      notifyEcsWorldChanged(world);
    } finally {
      previousContext.travelAI.dispose();
      previousContext.spatial.dispose();
      previousContext.pedestrianCrowd.dispose();
      previousWorld.dispose();
    }
  };

  const initial = yield* createRuntime(runtime, map, generationProgress);
  world = initial.world;
  context = initial.context;

  const api: CitySimulation = {
    get map() {
      return map;
    },
    onEcsWorldChanged(listener) {
      ensureActive();
      ecsWorldListeners.add(listener);
      try {
        listener(world);
      } catch (error) {
        ecsWorldListeners.delete(listener);
        throw error;
      }
      return () => ecsWorldListeners.delete(listener);
    },
    advance(realDeltaSeconds, timeScale = 1) {
      ensureActive();
      assertFiniteNonNegative(realDeltaSeconds, 'realDeltaSeconds');
      assertFiniteNonNegative(timeScale, 'timeScale');
      accumulator += realDeltaSeconds * timeScale;
      let steps = 0;
      const maxSteps = 240;

      while (accumulator >= runtime.fixedStepSeconds && steps < maxSteps) {
        api.step();
        accumulator -= runtime.fixedStepSeconds;
        steps++;
      }

      if (steps === maxSteps && accumulator > runtime.fixedStepSeconds * 240) {
        accumulator = runtime.fixedStepSeconds * 240;
      }

      return steps;
    },
    step() {
      ensureActive();
      world.update(runtime.fixedStepSeconds);
    },
    reset(partialConfig = {}, mapOverride) {
      ensureActive();
      replaceRuntime(normalizeConfig({ ...runtime, ...partialConfig }), mapOverride);
    },
    readFrame(options = {}) {
      ensureActive();
      const includeEntityRecords = options.includeEntityRecords !== false;
      const alpha = Math.max(0, Math.min(1, accumulator / runtime.fixedStepSeconds));
      world.render(alpha);
      const selection = context.selectedEntity
        ? context.selectedEntity.kind + ':' + context.selectedEntity.id
        : '';
      if (
        cachedFrame &&
        cachedFrame.map === map &&
        cachedFrame.stats.tick === context.tick &&
        cachedSelection === selection &&
        cachedEntityRecordsIncluded === includeEntityRecords
      ) {
        return { ...cachedFrame, alpha };
      }
      cachedFrame = readFrame(world, context, map, alpha, includeEntityRecords);
      cachedSelection = selection;
      cachedEntityRecordsIncluded = includeEntityRecords;
      return cachedFrame;
    },
    readPickableActors(alpha) {
      ensureActive();
      if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
        throw new RangeError('alpha must be a finite value between 0 and 1.');
      }
      return readPickableActors(world, alpha);
    },
    selectEntity(kind, id) {
      ensureActive();

      if (kind === undefined || id === undefined) {
        context.selectedEntity = undefined;
        return;
      }

      const selectedEntities =
        kind === 'resident'
          ? context.residentEntities
          : kind === 'bus'
            ? context.busEntities
            : kind === 'car'
              ? context.carEntities
              : context.stopEntities;
      const selected = selectedEntities.find((entity) => entity.id === id && entity.isAlive);

      if (!selected) {
        throw new RangeError(`Cannot select missing ${kind} entity ${id}`);
      }

      context.selectedEntity = { kind, id };
    },
    dispose() {
      if (!disposed) {
        disposed = true;
        try {
          notifyEcsWorldChanged(undefined);
        } finally {
          ecsWorldListeners.clear();
          context.travelAI.dispose();
          context.spatial.dispose();
          context.pedestrianCrowd.dispose();
          world.dispose();
        }
      }
    },
  };

  function ensureActive(): void {
    if (disposed) {
      throw new Error('City simulation is disposed');
    }
  }

  return api;
}

/** Observes route progress rather than position jitter when timing emergency recovery. */
function updateWaitWatchdogs(
  context: SimulationContext,
  map: CityMap,
  dt: number,
  world: SimulationWorld,
): void {
  world.query(all(Position)).forEachColumns((ids, position) => {
    const x = position.x;
    const y = position.y;
    for (const id of ids) {
      const row = context.residentRows.get(id);
      if (!row) {
        continue;
      }
      const entity = row.entity;
      const resident = row.data;
      const walking =
        resident.stage === 'walking-to-stop' ||
        resident.stage === 'walking-to-destination' ||
        resident.stage === 'crossing';
      const path = walking ? getResidentWalkPath(context, resident) : [];
      const from = context.nodesById.get(path[0] ?? '');
      const to = context.nodesById.get(path[1] ?? '');
      const length = from && to ? Math.max(0.0001, distance(from.position, to.position)) : 1;
      const progress =
        from && to
          ? ((x[id] - from.position.x) * (to.position.x - from.position.x) +
              (y[id] - from.position.y) * (to.position.y - from.position.y)) /
            length
          : 0;
      context.waitWatchdog.observe(
        entity.id,
        walking
          ? resident.currentNodeId + '>' + (to?.id ?? resident.targetNodeId)
          : resident.stage + ':' + resident.currentNodeId,
        progress,
        dt,
        !walking,
      );
    }
  });
  for (const entity of context.carEntities) {
    const car = entity.read(CarData);
    const edge = context.roadEdgesById.get(car.roadEdgeId);
    const progress = readCityCarPathProgress(context, map, entity, car);
    context.waitWatchdog.observe(
      entity.id,
      car.roadEdgeId + (progress.turnProgress >= 0 ? ':turn' : ':straight'),
      progress.turnProgress >= 0
        ? progress.turnProgress
        : progress.edgeProgress * (edge?.length ?? 1),
      dt,
    );
  }
  for (const entity of context.busEntities) {
    const bus = entity.read(BusData);
    context.waitWatchdog.observe(
      entity.id,
      'bus-route:' + bus.routeIndex,
      bus.edgeProgress * getPolylineLength(getCachedBusRoutePoints(context, map, bus.routeIndex)),
      dt,
      bus.atStop,
    );
  }
}

/** Refreshes the world-owned spatial index after each complete simulation tick. */
function syncResidentSpatialIndex(context: SimulationContext): void {
  for (const resident of context.residentEntities) {
    if (resident.isAlive && resident.read(ResidentData).recoveryFadeRemaining <= 0) {
      context.spatial.update(resident);
    }
  }
}

/** Moves pedestrians towards their current graph destination. */
function moveResidents(
  context: SimulationContext,
  world: SimulationWorld,
  map: CityMap,
  dt: number,
): void {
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
        if (!relocateStalledResident(context, map, entity)) {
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
            beginNextTrip(context, entity, map, exit);
          } else {
            resident.buildingDwellRemaining = dt;
          }
        }
        continue;
      }
      if (resident.stage === 'arrived') {
        resident.arrivalDelay -= dt;

        if (resident.arrivalDelay <= 0) {
          beginNextTrip(context, entity, map);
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

/** Resolves one bounded step through Crowd while leaving position ownership in City. */
function resolvePedestrianMovement(
  context: SimulationContext,
  entity: SimEntity,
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

/** Caps a displacement vector at the current simulation step's movement budget. */
function boundedMovement(from: Point2, to: Point2, maximumDistance: number): Point2 {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const length = Math.hypot(x, y);
  const scale = length > maximumDistance && length > 0 ? maximumDistance / length : 1;
  return { x: x * scale, y: y * scale };
}

/** Clamps a scalar to an inclusive interval. */
function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/** Moves buses along the directed four-stop loop. */

/** Keeps riding resident positions attached to the authoritative bus position. */
function syncPassengersToBuses(context: SimulationContext, world: SimulationWorld): void {
  for (const busEntity of context.busEntities) {
    if (!busEntity.isAlive) {
      continue;
    }

    const busPosition = busEntity.read(Position);
    const passengers = world.sources(OnBus, busEntity);

    for (let index = 0; index < passengers.length; index++) {
      const passenger = passengers[index];

      if (!passenger) {
        continue;
      }

      const angle = (index / Math.max(1, passengers.length)) * Math.PI * 2;
      const passengerPosition = passenger.ref(Position);
      passengerPosition.x = busPosition.x + Math.cos(angle) * 0.28;
      passengerPosition.y = busPosition.y + Math.sin(angle) * 0.28;
    }
  }
}

/** Allows a pedestrian to enter only after nearby vehicles can stop before the crossing. */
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
    const path = createVehicleRemainingPath(context, map, vehicle, isBus);
    const crossingDistance = distanceToCrosswalk(path, crosswalk);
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
    // A car already nearer than the preferred stopping margin must not deadlock a clear zebra.
    if (!stopped && !recovering) {
      return false;
    }
  }
  return true;
}

/** Checks a vehicle's actual route rather than blocking its entire junction. */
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

  const centerX = (crosswalk.from.x + crosswalk.to.x) * 0.5;
  const centerY = (crosswalk.from.y + crosswalk.to.y) * 0.5;
  return (
    distance(junction.position, { x: centerX, y: centerY }) +
    crosswalk.width / 2 +
    halfLength +
    CROSSWALK_STOP_MARGIN
  );
}

function getJunctionStopLineDistance(
  context: SimulationContext,
  map: CityMap,
  junctionNodeId: string,
  vehicleKind: 'car' | 'bus',
): number {
  const key = vehicleKind + ':' + junctionNodeId;
  const cached = context.junctionStopDistances.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const value = calculateJunctionStopLineDistance(map, junctionNodeId, vehicleKind);
  context.junctionStopDistances.set(key, value);
  return value;
}

function calculateJunctionStopLineDistance(
  map: CityMap,
  junctionNodeId: string,
  vehicleKind: 'car' | 'bus',
): number {
  const junction = map.nodes.find((node) => node.id === junctionNodeId);

  if (!junction) {
    return vehicleKind === 'car' ? 2.5 : 3.5;
  }

  let maximumDistance = 0;

  for (const crosswalk of map.crosswalks) {
    if (crosswalk.junctionNodeId !== junctionNodeId) {
      continue;
    }

    maximumDistance = Math.max(
      maximumDistance,
      getCrosswalkStopLineDistance(map, crosswalk, vehicleKind),
    );
  }

  const halfLength = vehicleKind === 'car' ? CAR_HALF_LENGTH : BUS_HALF_LENGTH;
  return maximumDistance || halfLength + CROSSWALK_STOP_MARGIN;
}

/** Returns the normalized vehicle heading at a distance along a route polyline. */
function directionOnPolyline(points: readonly Point2[], routeDistance: number): Point2 {
  let remaining = routeDistance;

  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];

    if (!from || !to) {
      continue;
    }

    const length = distance(from, to);

    if (remaining <= length || index === points.length - 1) {
      return {
        x: (to.x - from.x) / Math.max(length, 0.0001),
        y: (to.y - from.y) / Math.max(length, 0.0001),
      };
    }

    remaining -= length;
  }

  return { x: 1, y: 0 };
}

/** Requires enough space on the actual exit lane for a car or bus to clear the crossing. */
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
    const approach = findBusJunctionApproach(context, map, data, busRouteGeometry, 3.5);
    if (!approach) {
      return true;
    }
    const route = getCachedBusRoutePoints(context, map, data.routeIndex);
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

/** Rebuilds per-crosswalk requests once after all resident stage transitions. */
function refreshCrossingOccupancy(context: SimulationContext): void {
  for (const occupancy of context.crossingOccupancy.values()) {
    occupancy.waitingCount = 0;
    occupancy.crossingCount = 0;
    occupancy.requestCount = 0;
  }

  const requestedCrosswalks: CityMap['crosswalks'][number][] = [];
  const activeCrosswalks: CityMap['crosswalks'][number][] = [];

  for (const residentEntity of context.residentEntities) {
    if (!residentEntity.isAlive) {
      continue;
    }

    const resident = residentEntity.read(ResidentData);
    const occupancy = context.crossingOccupancy.get(resident.crosswalkId);

    if (!occupancy) {
      continue;
    }

    if (resident.stage === 'curb-wait') {
      occupancy.waitingCount++;

      if (resident.curbWaitRemaining <= 0) {
        occupancy.requestCount++;
      }
    } else if (resident.stage === 'crossing') {
      occupancy.crossingCount++;
      occupancy.requestCount++;
    }
  }

  for (const [crosswalkId, occupancy] of context.crossingOccupancy) {
    if (occupancy.requestCount === 0) {
      continue;
    }

    const crosswalk = context.crosswalksById.get(crosswalkId);

    if (crosswalk) {
      requestedCrosswalks.push(crosswalk);

      if (occupancy.crossingCount > 0) {
        activeCrosswalks.push(crosswalk);
      }
    }
  }

  context.requestedCrosswalks = requestedCrosswalks;
  context.activeCrosswalks = activeCrosswalks;
}

/** Alights selected passengers first, then boards the FIFO queue within capacity. */
function processBusStops(
  context: SimulationContext,
  world: SimulationWorld,
  map: CityMap,
  dt: number,
): void {
  void dt;

  for (const busEntity of context.busEntities) {
    if (!busEntity.isAlive) {
      continue;
    }
    const bus = busEntity.read(BusData);

    if (!bus.atStop) {
      continue;
    }

    const stop = map.stops[bus.routeIndex];

    if (!stop) {
      continue;
    }

    const stopEntity = context.nodeEntities.get(stop.platformNodeId);

    if (!stopEntity) {
      continue;
    }

    const passengers = world.sources(OnBus, busEntity);

    for (const passenger of passengers) {
      const resident = passenger.ref(ResidentData);

      if (resident.destinationStopIndex === bus.routeIndex) {
        const exit = findSafeWalkExitPosition(context, stop.platformNodeId, passenger);
        if (!exit) {
          continue;
        }
        passenger.unlink(OnBus, busEntity);
        resident.stage = 'walking-to-destination';
        resident.currentNodeId = stop.platformNodeId;
        resident.nextWalkNodeId = exit.nextNodeId;
        resident.targetNodeId = resident.destinationNodeId;
        const platformPosition = passenger.ref(Position);
        platformPosition.x = exit.x;
        platformPosition.y = exit.y;
        passenger.ref(PreviousPosition).x = exit.x;
        passenger.ref(PreviousPosition).y = exit.y;
        resident.transitAlightings++;
        resident.currentTripOnBus = false;
        resident.currentTripAlighted = true;
        context.exposedResidents.push(passenger);
      }
    }

    const occupied = world.sources(OnBus, busEntity).length;
    const waiting = world
      .sources(WaitingAt, stopEntity)
      .slice()
      .sort(
        (left, right) =>
          left.read(ResidentData).queueSequence - right.read(ResidentData).queueSequence,
      );
    let seatsRemaining = Math.max(0, context.runtime.busCapacity - occupied);

    for (const passenger of waiting) {
      if (seatsRemaining <= 0) {
        break;
      }
      const resident = passenger.read(ResidentData);

      if (resident.stage !== 'waiting') {
        continue;
      }
      context.pedestrianQueueSlots.release(stop.id, passenger.id);
      passenger.unlink(WaitingAt, stopEntity);
      passenger.link(OnBus, busEntity);
      const boardingResident = passenger.ref(ResidentData);
      boardingResident.stage = 'riding';
      boardingResident.transitBoardings++;
      boardingResident.currentTripOnBus = true;
      seatsRemaining--;
    }
  }
}

/** Creates a new repeat journey after a short destination dwell. */
function beginNextTrip(
  context: SimulationContext,
  entity: SimEntity,
  map: CityMap,
  exitPosition?: Point2 & { readonly nextNodeId: string },
): void {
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
      ? chooseBlockEntrance(map, parkBlock, entrance.id, context.walkRoutes)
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
  updateTravelUtility(context, entity, map);
  context.travelAI.request(entity, TravelChoiceChannel);
}

/** Reads a fresh immutable render snapshot from ECS-owned entities. */
function readFrame(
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

function resamplePolyline(points: readonly Point2[], maximumPoints: number): Point2[] {
  if (points.length <= maximumPoints) {
    return [...points];
  }
  const totalLength = getPolylineLength(points);
  if (totalLength <= 0.0001) {
    return [points[0] ?? { x: 0, y: 0 }];
  }
  const sampled: Point2[] = [];
  for (let index = 0; index < maximumPoints; index += 1) {
    sampled.push(pointOnPolyline(points, (totalLength * index) / (maximumPoints - 1)));
  }
  return sampled;
}

/** Avoids placing a new vehicle inside another same-direction traffic envelope. */
function isSafeInitialTrafficPosition(
  position: Point2,
  direction: Point2,
  existingVehicles: readonly SimEntity[],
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

/** Limits one vehicle so its body cannot pass a slower vehicle on the same lane. */
function constrainMoveForTrafficLeader(
  context: SimulationContext,
  map: CityMap,
  follower: SimEntity,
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
  const leaders = [...context.carEntities, ...context.busEntities];

  for (const leader of leaders) {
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
      context.waitWatchdog.isRecovering(follower.id) ? TRAFFIC_RECOVERY_BODY_GAP : TRAFFIC_BODY_GAP,
      followerGeometry,
      leaderGeometry,
    );
  }

  return allowedMove;
}

function createVehicleRemainingPath(
  context: SimulationContext,
  map: CityMap,
  vehicle: SimEntity,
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
    const route = getCachedBusRoutePoints(context, map, bus.routeIndex);
    points = getRemainingPolylinePoints(
      route,
      getPolylineLength(route) * bus.edgeProgress,
      position,
    );
  } else {
    const car = vehicle.read(CarData);
    const progress = readCityCarPathProgress(context, map, vehicle, car);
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

function getRemainingPolylinePoints(
  points: readonly Point2[],
  routeDistance: number,
  currentPosition: Point2,
): Point2[] {
  const remaining = [{ x: currentPosition.x, y: currentPosition.y }];
  let distanceFromStart = 0;

  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];

    if (!previous || !current) {
      continue;
    }

    distanceFromStart += distance(previous, current);

    if (distanceFromStart > routeDistance + 0.001) {
      remaining.push(current);
    }
  }

  return remaining.slice(0, 32);
}

/** Builds an interpolation pose from planar coordinates. */
function toPose(x: number, y: number, rotationY: number): RenderPose {
  return {
    x,
    z: y,
    rotationY,
  };
}

function rotationYFromPlanarDirection(direction: Point2): number {
  return Math.atan2(-direction.y, direction.x);
}

/** Keeps the occupied first walking edge before continuing towards the final destination. */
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

/** Chooses the faster complete trip, including approach, waiting, ride, and exit. */
function updateTravelUtility(context: SimulationContext, entity: SimEntity, map: CityMap): void {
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

/** Measures the shortest reachable pedestrian route distance. */
function shortestWalkDistance(
  routes: ReturnType<typeof createWalkingRouteIndex>,
  fromNodeId: string,
  toNodeId: string,
): number {
  return routes.distance(fromNodeId, toNodeId);
}

/** Returns the reachable park entrance with the shortest pedestrian route from an origin. */
function chooseBlockEntrance(
  map: CityMap,
  block: CityBlockRecord,
  originNodeId: string,
  routes: ReturnType<typeof createWalkingRouteIndex>,
): CityMap['nodes'][number] | undefined {
  let nearest: CityMap['nodes'][number] | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (const entranceId of getBlockEntranceNodeIds(block)) {
    const candidate = map.nodes.find((node) => node.id === entranceId);
    if (!candidate) {
      continue;
    }
    const routeDistance = shortestWalkDistance(routes, originNodeId, entranceId);
    if (routeDistance < nearestDistance) {
      nearest = candidate;
      nearestDistance = routeDistance;
    }
  }

  return nearest;
}

function getBlockEntranceNodeIds(block: CityBlockRecord): readonly string[] {
  return block.entranceNodeIds?.length ? block.entranceNodeIds : [block.entranceNodeId];
}

function findSafeBuildingExitPosition(
  context: SimulationContext,
  residentEntity: SimEntity,
): (Point2 & { readonly nextNodeId: string }) | undefined {
  return findSafeWalkExitPosition(
    context,
    residentEntity.read(ResidentData).currentNodeId,
    residentEntity,
  );
}

/** Relocates a stalled walker to a free sidewalk point with a route to its current goal. */
function relocateStalledResident(
  context: SimulationContext,
  map: CityMap,
  residentEntity: SimEntity,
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

/** Finds a free sidewalk position before exposing a resident leaving a bus or building. */
function findSafeWalkExitPosition(
  context: SimulationContext,
  entranceNodeId: string,
  residentEntity: SimEntity,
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

function getStopQueueMaxDistance(map: CityMap, platformPosition: Point2, tangent: Point2): number {
  let nearestCrosswalkDistance = Number.POSITIVE_INFINITY;
  for (const crosswalk of map.crosswalks) {
    const center = {
      x: (crosswalk.from.x + crosswalk.to.x) * 0.5,
      y: (crosswalk.from.y + crosswalk.to.y) * 0.5,
    };
    const deltaX = center.x - platformPosition.x;
    const deltaY = center.y - platformPosition.y;
    const behindDistance = -(deltaX * tangent.x + deltaY * tangent.y);
    const lateralDistance = Math.abs(deltaX * tangent.y - deltaY * tangent.x);
    if (behindDistance > 0.5 && lateralDistance <= crosswalk.width * 0.5 + 1.8) {
      nearestCrosswalkDistance = Math.min(nearestCrosswalkDistance, behindDistance);
    }
  }
  return Number.isFinite(nearestCrosswalkDistance)
    ? Math.max(0, nearestCrosswalkDistance - 0.8)
    : 5;
}

function initialResidentWalkPosition(
  map: CityMap,
  walkEdgesByFrom: ReadonlyMap<string, readonly CityMap['edges'][number][]>,
  entranceNodeId: string,
  slotIndex: number,
): { position: Point2; currentNodeId: string } {
  const start = map.nodes.find((node) => node.id === entranceNodeId);
  if (!start) {
    return { position: { x: 0, y: 0 }, currentNodeId: entranceNodeId };
  }
  const nodes = [start];
  const visited = new Set([start.id]);
  let previousId = '';
  let current = start;
  let totalLength = 0;
  while (totalLength < 12) {
    const edge = (walkEdgesByFrom.get(current.id) ?? [])
      .filter((candidate) => !candidate.crosswalkId && candidate.to !== previousId)
      .filter((candidate) => {
        const next = map.nodes.find((node) => node.id === candidate.to);
        return next?.kind === 'sidewalk' && !visited.has(candidate.to);
      })
      .slice()
      .sort((left, right) => left.id.localeCompare(right.id))[0];
    const next = edge ? map.nodes.find((node) => node.id === edge.to) : undefined;
    if (!edge || !next) {
      break;
    }
    totalLength += edge.length;
    nodes.push(next);
    visited.add(next.id);
    previousId = current.id;
    current = next;
  }

  const desiredDistance = Math.min(0.25 + slotIndex * 0.52, Math.max(0, totalLength - 0.15));
  let distanceFromStart = 0;
  for (let index = 1; index < nodes.length; index += 1) {
    const from = nodes[index - 1];
    const to = nodes[index];
    if (!from || !to) {
      continue;
    }
    const segmentLength = distance(from.position, to.position);
    if (desiredDistance <= distanceFromStart + segmentLength) {
      const progress = Math.max(
        0,
        Math.min(1, (desiredDistance - distanceFromStart) / segmentLength),
      );
      return {
        position: {
          x: from.position.x + (to.position.x - from.position.x) * progress,
          y: from.position.y + (to.position.y - from.position.y) * progress,
        },
        currentNodeId: from.id,
      };
    }
    distanceFromStart += segmentLength;
  }
  const lastNode = nodes.at(-1) ?? start;
  return { position: lastNode.position, currentNodeId: lastNode.id };
}

/** Finds the nearest bus stop by pedestrian graph distance with stable index ties. */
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

/** Returns the total length of the directed four-stop bus route. */
function getCachedBusRoutePoints(
  context: SimulationContext,
  map: CityMap,
  routeIndex: number,
): readonly Point2[] {
  return context.busRoutePoints[routeIndex] ?? getBusRoutePoints(map, routeIndex);
}

function getRouteLength(context: SimulationContext, map: CityMap): number {
  let total = 0;

  for (let index = 0; index < map.stops.length; index++) {
    total += getPolylineLength(getCachedBusRoutePoints(context, map, index));
  }

  return total;
}

function getRoadEdgeLength(
  map: CityMap,
  edge: CityMap['edges'][number],
  nodesById?: ReadonlyMap<string, CityMap['nodes'][number]>,
): number {
  const from = nodesById?.get(edge.from) ?? map.nodes.find((node) => node.id === edge.from);
  const to = nodesById?.get(edge.to) ?? map.nodes.find((node) => node.id === edge.to);
  return from && to ? distance(from.position, to.position) : edge.length;
}

function directionOfRoadEdge(
  map: CityMap,
  edge: Pick<CityMap['edges'][number], 'from' | 'to'>,
  nodesById?: ReadonlyMap<string, CityMap['nodes'][number]>,
): CardinalDirection {
  const from = nodesById?.get(edge.from) ?? map.nodes.find((node) => node.id === edge.from);
  const to = nodesById?.get(edge.to) ?? map.nodes.find((node) => node.id === edge.to);

  if (!from || !to) {
    return 'north';
  }

  const deltaX = to.position.x - from.position.x;
  const deltaY = to.position.y - from.position.y;

  if (Math.abs(deltaX) > Math.abs(deltaY)) {
    return deltaX > 0 ? 'east' : 'west';
  }

  return deltaY > 0 ? 'north' : 'south';
}

function directionVectorOfRoadEdge(
  map: CityMap,
  edge: CityMap['edges'][number],
  nodesById?: ReadonlyMap<string, CityMap['nodes'][number]>,
): Point2 {
  const from = nodesById?.get(edge.from) ?? map.nodes.find((node) => node.id === edge.from);
  const to = nodesById?.get(edge.to) ?? map.nodes.find((node) => node.id === edge.to);

  if (!from || !to) {
    return { x: 0, y: 1 };
  }

  const length = Math.max(0.0001, distance(from.position, to.position));
  return {
    x: (to.position.x - from.position.x) / length,
    y: (to.position.y - from.position.y) / length,
  };
}

function positionOnRoadEdge(
  map: CityMap,
  edge: CityMap['edges'][number],
  progress: number,
  laneOffset: number,
  nodesById?: ReadonlyMap<string, CityMap['nodes'][number]>,
): Point2 {
  const from = nodesById?.get(edge.from) ?? map.nodes.find((node) => node.id === edge.from);
  const to = nodesById?.get(edge.to) ?? map.nodes.find((node) => node.id === edge.to);

  if (!from || !to) {
    return { x: 0, y: 0 };
  }

  const clampedProgress = Math.max(0, Math.min(1, progress));
  const dx = to.position.x - from.position.x;
  const dy = to.position.y - from.position.y;
  const length = Math.max(0.0001, Math.hypot(dx, dy));

  return {
    x: from.position.x + dx * clampedProgress - (dy / length) * laneOffset,
    y: from.position.y + dy * clampedProgress + (dx / length) * laneOffset,
  };
}

/** Builds the sampled, lane-aware cubic path from a junction center to its exit. */
function createVehicleTurnPath(
  map: CityMap,
  incoming: CityMap['edges'][number],
  outgoing: CityMap['edges'][number],
  laneOffset: number,
  nodesById: ReadonlyMap<string, CityMap['nodes'][number]>,
): Point2[] {
  const junction = nodesById.get(incoming.to);
  const incomingStart = nodesById.get(incoming.from);
  const outgoingEnd = nodesById.get(outgoing.to);

  if (!junction || !incomingStart || !outgoingEnd) {
    return [junction?.position ?? { x: 0, y: 0 }];
  }

  const incomingDirection = directionVectorOfRoadEdge(map, incoming, nodesById);
  const outgoingDirection = directionVectorOfRoadEdge(map, outgoing, nodesById);
  const start = {
    x:
      junction.position.x -
      incomingDirection.x * CAR_TURN_ENTRY_DISTANCE -
      incomingDirection.y * laneOffset,
    y:
      junction.position.y -
      incomingDirection.y * CAR_TURN_ENTRY_DISTANCE +
      incomingDirection.x * laneOffset,
  };
  const end = {
    x:
      junction.position.x +
      outgoingDirection.x * CAR_TURN_EXIT_DISTANCE -
      outgoingDirection.y * laneOffset,
    y:
      junction.position.y +
      outgoingDirection.y * CAR_TURN_EXIT_DISTANCE +
      outgoingDirection.x * laneOffset,
  };
  const controlOne = {
    x: start.x + incomingDirection.x * 1.25,
    y: start.y + incomingDirection.y * 1.25,
  };
  const controlTwo = {
    x: end.x - outgoingDirection.x * 1.25,
    y: end.y - outgoingDirection.y * 1.25,
  };
  const points: Point2[] = [start];

  for (let sample = 1; sample <= 20; sample++) {
    const t = sample / 20;
    const inverse = 1 - t;
    points.push({
      x:
        inverse ** 3 * start.x +
        3 * inverse ** 2 * t * controlOne.x +
        3 * inverse * t ** 2 * controlTwo.x +
        t ** 3 * end.x,
      y:
        inverse ** 3 * start.y +
        3 * inverse ** 2 * t * controlOne.y +
        3 * inverse * t ** 2 * controlTwo.y +
        t ** 3 * end.y,
    });
  }

  return points;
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

/** Builds the smoothed bus route on the right-hand lane of each directed segment. */
function createBusLaneRoutePoints(map: CityMap, routeIndex: number): Point2[] {
  return offsetPolylineRight(
    smoothRouteCorners(getBusRoutePoints(map, routeIndex)),
    BUS_LANE_OFFSET,
  );
}

/** Offsets a sampled path to the vehicle's right while following its local tangent. */
function offsetPolylineRight(points: readonly Point2[], offset: number): Point2[] {
  return points.map((point, index) => {
    const previous = points[Math.max(0, index - 1)] ?? point;
    const next = points[Math.min(points.length - 1, index + 1)] ?? point;
    const deltaX = next.x - previous.x;
    const deltaY = next.y - previous.y;
    const length = Math.max(0.0001, Math.hypot(deltaX, deltaY));
    return {
      x: point.x - (deltaY / length) * offset,
      y: point.y + (deltaX / length) * offset,
    };
  });
}

/** Replaces sharp route corners with sampled cubic arcs and preserves each endpoint. */
function smoothRouteCorners(points: readonly Point2[]): Point2[] {
  if (points.length < 3) {
    return [...points];
  }

  const result: Point2[] = [points[0] ?? { x: 0, y: 0 }];
  const radius = 1.15;

  for (let index = 1; index < points.length - 1; index++) {
    const previous = points[index - 1];
    const corner = points[index];
    const next = points[index + 1];

    if (!previous || !corner || !next) {
      continue;
    }

    const incomingLength = distance(previous, corner);
    const outgoingLength = distance(corner, next);
    const trim = Math.min(radius, incomingLength * 0.35, outgoingLength * 0.35);

    if (trim < 0.05) {
      result.push(corner);
      continue;
    }

    const incoming = {
      x: (corner.x - previous.x) / incomingLength,
      y: (corner.y - previous.y) / incomingLength,
    };
    const outgoing = {
      x: (next.x - corner.x) / outgoingLength,
      y: (next.y - corner.y) / outgoingLength,
    };
    const start = { x: corner.x - incoming.x * trim, y: corner.y - incoming.y * trim };
    const end = { x: corner.x + outgoing.x * trim, y: corner.y + outgoing.y * trim };
    const controlOne = {
      x: start.x + incoming.x * trim * 0.55,
      y: start.y + incoming.y * trim * 0.55,
    };
    const controlTwo = {
      x: end.x - outgoing.x * trim * 0.55,
      y: end.y - outgoing.y * trim * 0.55,
    };

    result.push(start);
    for (let sample = 1; sample <= 12; sample++) {
      const t = sample / 12;
      const inverse = 1 - t;
      result.push({
        x:
          inverse ** 3 * start.x +
          3 * inverse ** 2 * t * controlOne.x +
          3 * inverse * t ** 2 * controlTwo.x +
          t ** 3 * end.x,
        y:
          inverse ** 3 * start.y +
          3 * inverse ** 2 * t * controlOne.y +
          3 * inverse * t ** 2 * controlTwo.y +
          t ** 3 * end.y,
      });
    }
  }

  const last = points.at(-1);
  if (last) {
    result.push(last);
  }
  return result;
}

/** Measures the length of an ordered route polyline. */
function getPolylineLength(points: readonly Point2[]): number {
  let total = 0;

  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];

    if (from && to) {
      total += distance(from, to);
    }
  }

  return Math.max(total, 0.0001);
}

/** Finds a position at a distance along a route polyline, with optional lane offset. */
function pointOnPolyline(points: readonly Point2[], routeDistance: number, laneOffset = 0): Point2 {
  let remaining = routeDistance;

  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];

    if (!from || !to) {
      continue;
    }

    const length = distance(from, to);

    if (remaining <= length || index === points.length - 1) {
      const progress = Math.min(1, remaining / Math.max(length, 0.0001));
      const normalX = -(to.y - from.y) / Math.max(length, 0.0001);
      const normalY = (to.x - from.x) / Math.max(length, 0.0001);
      return {
        x: from.x + (to.x - from.x) * progress + normalX * laneOffset,
        y: from.y + (to.y - from.y) * progress + normalY * laneOffset,
      };
    }

    remaining -= length;
  }

  return points.at(-1) ?? { x: 0, y: 0 };
}

/** Checks the deterministic fixed-cycle signal phase for a route stop. */
/** Creates an isolated xorshift PRNG for one simulation world. */
function createRandom(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;

  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

/** Derives stable per-entity speed variation without consuming simulation RNG state. */
function seededSpeedMultiplier(
  seed: number,
  spawnIndex: number,
  kindSalt: number,
  minimum: number,
  maximum: number,
): number {
  let value = (seed ^ Math.imul(spawnIndex + 1, 0x9e3779b1) ^ kindSalt) >>> 0;
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d) >>> 0;
  value ^= value >>> 15;
  value = Math.imul(value, 0x846ca68b) >>> 0;
  value ^= value >>> 16;
  return minimum + ((value >>> 0) / 0x100000000) * (maximum - minimum);
}

/** Advances the world's deterministic random stream. */
function nextRandom(context: SimulationContext): number {
  context.randomState ^= context.randomState << 13;
  context.randomState ^= context.randomState >>> 17;
  context.randomState ^= context.randomState << 5;
  return (context.randomState >>> 0) / 0x100000000;
}

/** Validates a finite non-negative number. */
function assertFiniteNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative`);
  }
}

/** Uses a supplied generated map after validating its config-dependent shape. */
function resolveSimulationMap(settings: RuntimeConfig, mapOverride?: CityMap): CityMap {
  if (!mapOverride) {
    return createFixedCityMap(settings.stopCount, settings.citySize, settings.seed);
  }

  if (mapOverride.citySize !== settings.citySize) {
    throw new RangeError('City map size does not match the normalized simulation config.');
  }

  if (mapOverride.stops.length !== settings.stopCount) {
    throw new RangeError('City map stop count does not match the normalized simulation config.');
  }

  if (mapOverride.seed !== undefined && mapOverride.seed !== settings.seed) {
    throw new RangeError('City map seed does not match the normalized simulation config.');
  }

  return mapOverride;
}

/** Computes distance between two planar positions. */
function distance(left: Point2, right: Point2): number {
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  return Math.sqrt(dx * dx + dy * dy);
}
