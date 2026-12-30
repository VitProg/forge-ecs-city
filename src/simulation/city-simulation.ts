import {
  all,
  component,
  createSystem,
  createWorld,
  F32,
  numericComponent,
  relation,
  tag,
  type Entity,
  type World,
} from '@forge-ecs/core';
import {
  createUtilityAI,
  defineUtilityAction,
  defineUtilityChannel,
  defineUtilityDomain,
  type UtilityAiController,
} from '@forge-ecs/utility-ai';
import { createSpatialIndex, type SpatialIndex } from '@forge-ecs/spatial';
import {
  createPedestrianCrowdIndex,
  PedestrianQueueSlots,
  pedestrianRadius,
  pedestrianSeparation,
  queueSlotPosition,
  type PedestrianCrowdIndex,
} from './pedestrian-crowd';
import { createInitialResidentPlacements } from './resident-initialization';
import { distanceToCrosswalk, vehicleOverlapsCrosswalk } from './crosswalk-geometry';
import { createWaitWatchdog, type WaitWatchdog } from './wait-watchdog';
import type {
  CityBlockRecord,
  CityMap,
  CityRenderFrame,
  CitySimulation,
  CitySimulationConfig,
  CityStats,
  Point2,
  RenderEntityKind,
  RenderEntityRecord,
  RenderPose,
  RenderStopRecord,
  SelectedDebugRecord,
  SelectedStopRecord,
  VehicleWaitReason,
} from '../shared/contracts';
import { createFixedCityMap } from './city-map';
import { createWalkingRouteIndex } from './walking-route-index';
import {
  arbitrateJunction,
  getPriorityYieldReason,
  constrainFollowerAdvance,
  prepareTrafficPath,
  type PreparedTrafficPath,
  chooseRoadDestinationPlan,
  chooseNextRoadEdge,
  junctionPathsConflict,
  type CardinalDirection,
  type JunctionIntent,
} from './traffic-policy';

const Position = numericComponent({ x: F32, y: F32 });
const PreviousPosition = numericComponent({ x: F32, y: F32 });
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
const ResidentTag = tag();
const TravelUtility = component(() => ({ walkScore: 0, busScore: 0 }));
const NodeData = component(() => ({ key: '', kind: 'sidewalk' as string }));
const ResidentData = component(() => ({
  speedMultiplier: 1,
  rotationY: 0,
  previousRotationY: 0,
  currentNodeId: '',
  nextWalkNodeId: '',
  homeNodeId: '',
  workNodeId: '',
  parkNodeId: '',
  destinationNodeId: '',
  originStopNodeId: '',
  targetNodeId: '',
  travelMode: 'bus' as TravelMode,
  currentPurpose: 'home' as ResidentPurpose,
  tripIntent: 'work' as ResidentPurpose,
  originStopIndex: 0,
  destinationStopIndex: 1,
  stage: 'walking-to-stop' as ResidentStage,
  crosswalkId: '',
  curbWaitRemaining: 0,
  resumeStage: 'walking-to-stop' as 'walking-to-stop' | 'walking-to-destination',
  queueSequence: 0,
  tripCount: 0,
  transitBoardings: 0,
  transitAlightings: 0,
  completedTransitTrips: 0,
  currentTripOnBus: false,
  currentTripAlighted: false,
  arrivalDelay: 0,
  buildingDwellRemaining: 0,
}));
const BusData = component(() => ({
  routeIndex: 0,
  nextRouteIndex: 1,
  edgeProgress: 0,
  dwellRemaining: 0,
  atStop: true,
  yielding: false,
  waitReason: undefined as VehicleWaitReason | undefined,
  deadlockReleaseTick: -1,
  rotationY: 0,
  previousRotationY: 0,
  arrivalTick: -1,
  stallSinceTick: -1,
  reservationNodeId: '',
  reservationGranted: false,
  reservationApproach: 'north' as CardinalDirection,
  reservationExit: 'north' as CardinalDirection,
  reservationDistance: 0,
  insideJunction: false,
}));
const CarData = component(() => ({
  speedMultiplier: 1,
  roadEdgeId: '',
  nextRoadEdgeId: '',
  previousNodeId: '',
  edgeProgress: 0,
  lane: 0,
  stopped: false,
  yielding: false,
  waitReason: undefined as VehicleWaitReason | undefined,
  deadlockReleaseTick: -1,
  arrivalTick: -1,
  stallSinceTick: -1,
  reservationNodeId: '',
  reservationGranted: false,
  reservationApproach: 'north' as CardinalDirection,
  reservationExit: 'north' as CardinalDirection,
  insideJunction: false,
  turnProgress: -1,
  rotationY: 0,
  previousRotationY: 0,
}));
const WaitingAt = relation({ onTargetDelete: 'remove' });
const OnBus = relation({ many: true, onTargetDelete: 'remove' });

type ResidentStage =
  | 'choosing'
  | 'walking-to-stop'
  | 'curb-wait'
  | 'crossing'
  | 'waiting'
  | 'riding'
  | 'walking-to-destination'
  | 'arrived'
  | 'inside-building'
  | 'unreachable';
type TravelMode = 'walk' | 'bus';
type ResidentPurpose = 'home' | 'work' | 'park';
type SimulationWorld = World;
type SimEntity = Entity;

const WalkTravelAction = defineUtilityAction({
  name: 'Walk',
  score({ entity }) {
    return entity.read(TravelUtility).walkScore;
  },
  enter({ entity }) {
    applyTravelMode(entity, 'walk');
  },
  update({ entity }) {
    applyTravelMode(entity, 'walk');
  },
});
const BusTravelAction = defineUtilityAction({
  name: 'Bus',
  score({ entity }) {
    return entity.read(TravelUtility).busScore;
  },
  enter({ entity }) {
    applyTravelMode(entity, 'bus');
  },
  update({ entity }) {
    applyTravelMode(entity, 'bus');
  },
});
const TravelChoiceChannel = defineUtilityChannel({
  name: 'Travel mode',
  actions: [WalkTravelAction, BusTravelAction],
  thinkIntervalSeconds: 0,
  switchThreshold: 0.001,
});
const ResidentDomain = defineUtilityDomain({
  name: 'Resident intent',
  channels: [TravelChoiceChannel],
});

interface RuntimeConfig {
  seed: number;
  residentCount: number;
  busCount: number;
  busCapacity: number;
  fixedStepSeconds: number;
  residentWalkSpeed: number;
  busSpeed: number;
  stopDwellSeconds: number;
  carCount: number;
  stopCount: 4 | 6;
  citySize: 4 | 6 | 8;
}

interface SimulationContext {
  readonly nodesById: ReadonlyMap<string, CityMap['nodes'][number]>;
  readonly roadNodesByPosition: ReadonlyMap<string, CityMap['nodes'][number]>;
  readonly edgesById: ReadonlyMap<string, CityMap['edges'][number]>;
  readonly crosswalksById: ReadonlyMap<string, CityMap['crosswalks'][number]>;
  readonly nodeEntities: Map<string, SimEntity>;
  readonly stopEntities: readonly SimEntity[];
  readonly busEntities: readonly SimEntity[];
  readonly residentEntities: readonly SimEntity[];
  readonly carEntities: readonly SimEntity[];
  readonly residentRows: ReadonlyMap<
    number,
    { entity: SimEntity; data: ReturnType<typeof ResidentData.create> }
  >;
  readonly walkRoutes: ReturnType<typeof createWalkingRouteIndex>;
  readonly walkEdgesByFrom: ReadonlyMap<string, readonly CityMap['edges'][number][]>;
  readonly roadEdgesById: ReadonlyMap<string, CityMap['edges'][number]>;
  readonly busRoutePoints: readonly (readonly Point2[])[];
  readonly carPlans: Map<number, CarRoutePlan>;
  readonly trafficPaths: Map<number, readonly Point2[]>;
  readonly preparedTrafficPaths: WeakMap<readonly Point2[], PreparedTrafficPath>;
  readonly exposedResidents: SimEntity[];
  crowdReady: boolean;
  readonly pedestrianCrowd: PedestrianCrowdIndex;
  readonly waitWatchdog: WaitWatchdog;
  readonly pedestrianQueueSlots: PedestrianQueueSlots;
  readonly walkEdgesByPair: ReadonlyMap<string, CityMap['edges'][number]>;
  readonly crossingOccupancy: Map<string, CrossingOccupancy>;
  requestedCrosswalks: readonly CityMap['crosswalks'][number][];
  activeCrosswalks: readonly CityMap['crosswalks'][number][];
  readonly downstreamBlocked: Set<string>;
  readonly junctionWaitReasons: Map<string, VehicleWaitReason>;
  readonly junctionStopDistances: Map<string, number>;
  readonly spatial: SpatialIndex;
  readonly travelAI: UtilityAiController<readonly [typeof TravelChoiceChannel]>;
  readonly runtime: RuntimeConfig;
  randomState: number;
  tick: number;
  sequence: number;
  completedTrips: number;
  completedTransitTrips: number;
  selectedEntity: { kind: RenderEntityKind | 'stop'; id: number } | undefined;
  carsMoved: number;
}

interface CrossingOccupancy {
  waitingCount: number;
  crossingCount: number;
  requestCount: number;
}

interface CarRoutePlan {
  readonly goalNodeId: string;
  readonly edgeIds: readonly string[];
  cursor: number;
}

const DEFAULT_CONFIG: RuntimeConfig = {
  seed: 1,
  residentCount: 16,
  busCount: 2,
  busCapacity: 8,
  fixedStepSeconds: 1 / 30,
  residentWalkSpeed: 1.5,
  busSpeed: 5,
  stopDwellSeconds: 1.25,
  carCount: 15,
  stopCount: 6,
  citySize: 4,
};

/** Creates a seeded headless city simulation backed by ForgeECS. */
export function createCitySimulation(config: CitySimulationConfig = {}): CitySimulation {
  let runtime = normalizeConfig(config);
  let map = createFixedCityMap(runtime.stopCount, runtime.citySize, runtime.seed);
  let disposed = false;
  let accumulator = 0;
  let world: SimulationWorld;
  let context: SimulationContext;
  let cachedFrame: CityRenderFrame | undefined;
  let cachedSelection = '';

  const createRuntime = (
    settings: RuntimeConfig,
  ): {
    world: SimulationWorld;
    context: SimulationContext;
  } => {
    const ecs = createWorld();

    ecs.types
      .component(Position)
      .component(PreviousPosition)
      .component(NodeData)
      .component(TravelUtility)
      .component(ResidentData)
      .component(BusData)
      .component(CarData)
      .relation(WaitingAt)
      .relation(OnBus)
      .tag(ResidentTag);

    const spatial = createSpatialIndex(ecs, {
      position: Position,
      readPosition(position) {
        return position;
      },
      cellSize: 4,
    });
    const travelAI = createUtilityAI(ecs, ResidentDomain, -100);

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
      if (edge.mode !== 'walk') {
        continue;
      }
      const outgoing = walkEdgesByFrom.get(edge.from) ?? [];
      outgoing.push(edge);
      walkEdgesByFrom.set(edge.from, outgoing);
      walkEdgesByPair.set(`${edge.from}>${edge.to}`, edge);
    }

    for (const node of map.nodes) {
      const entity = ecs
        .newEntity()
        .set(Position, { x: node.position.x, y: node.position.y })
        .set(PreviousPosition, { x: node.position.x, y: node.position.y })
        .set(NodeData, { key: node.id, kind: node.kind });

      nodeEntities.set(node.id, entity);
    }

    for (const stop of map.stops) {
      const entity = nodeEntities.get(stop.platformNodeId);

      if (entity) {
        stopEntities.push(entity);
      }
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
        ? plannedNode && (placement?.stage === 'walking' || placement?.stage === 'inside-building')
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
        .set(BusData, {
          routeIndex,
          nextRouteIndex: (routeIndex + 1) % map.stops.length,
          edgeProgress: routeProgress,
          dwellRemaining: ridingPlacement ? 0 : settings.stopDwellSeconds,
          atStop: !ridingPlacement,
          yielding: false,
          waitReason: undefined,
          deadlockReleaseTick: -1,
          rotationY: initialRotation,
          previousRotationY: initialRotation,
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
    }

    for (const rider of initialRiders) {
      const bus = busEntities[rider.busIndex];
      if (bus) {
        rider.resident.link(OnBus, bus);
      }
    }

    const roadEdges = map.edges.filter((edge) => edge.mode === 'road');
    const busIds = new Set(busEntities.map((entity) => entity.id));
    const carPlans = new Map<number, CarRoutePlan>();

    for (let index = 0; index < settings.carCount; index++) {
      let roadEdge: CityMap['edges'][number] | undefined;
      let edgeProgress = 0;
      let roadPosition: Point2 | undefined;
      for (let attempt = 0; attempt < 96; attempt++) {
        const candidateEdge = roadEdges[Math.floor(random() * roadEdges.length)];
        if (!candidateEdge) {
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
          continue;
        }
        roadEdge = candidateEdge;
        edgeProgress = candidateProgress;
        roadPosition = candidatePosition;
        break;
      }

      if (!roadEdge || !roadPosition) {
        continue;
      }

      const initialDirection = directionVectorOfRoadEdge(map, roadEdge, nodesById);
      const initialRotation = rotationYFromPlanarDirection(initialDirection);
      const selectedPlan = chooseRoadDestinationPlan(roadEdges, roadEdge, random);
      const nextRoadEdge = selectedPlan
        ? roadEdges.find((candidate) => candidate.id === selectedPlan.edgeIds[1])
        : chooseNextRoadEdge(roadEdges, roadEdge.to, roadEdge.from, random);
      const car = ecs
        .newEntity()
        .set(Position, { x: roadPosition.x, y: roadPosition.y })
        .set(PreviousPosition, { x: roadPosition.x, y: roadPosition.y })
        .set(CarData, {
          speedMultiplier: seededSpeedMultiplier(settings.seed, index, 0xca71, 0.95, 1.05),
          roadEdgeId: roadEdge.id,
          nextRoadEdgeId: nextRoadEdge?.id ?? '',
          previousNodeId: roadEdge.from,
          edgeProgress,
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
          turnProgress: -1,
          rotationY: initialRotation,
          previousRotationY: initialRotation,
        });

      carEntities.push(car);
      if (selectedPlan) {
        carPlans.set(car.id, { ...selectedPlan, cursor: 0 });
      }
    }

    const runtimeContext: SimulationContext = {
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
      crowdReady: false,
      pedestrianCrowd: createPedestrianCrowdIndex(1.5),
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
      randomState: settings.seed >>> 0,
      tick: 0,
      // Initial stop queues already use resident indices as their arrival order.
      sequence: settings.residentCount,
      completedTrips: 0,
      completedTransitTrips: 0,
      selectedEntity: undefined,
      carsMoved: 0,
    };

    ecs.systems.addUpdate(
      createSystem<
        SimulationContext,
        {
          createContext(): SimulationContext;
          update(current: SimulationContext, dt: number, currentWorld: SimulationWorld): void;
        }
      >({
        createContext() {
          return runtimeContext;
        },
        update(current, dt, currentWorld) {
          updateSimulation(current, dt, currentWorld, map);
        },
      }),
    );
    ecs.initialize();

    for (const resident of residentEntities) {
      spatial.update(resident);
      travelAI.add(resident);
    }

    for (const resident of residentEntities) {
      updateTravelUtility(runtimeContext, resident, map);
      travelAI.request(resident, TravelChoiceChannel);
    }

    return {
      world: ecs,
      context: runtimeContext,
    };
  };

  const replaceRuntime = (settings: RuntimeConfig): void => {
    if (world) {
      context.travelAI.dispose();
      context.spatial.dispose();
      world.dispose();
    }
    runtime = settings;
    map = createFixedCityMap(settings.stopCount, settings.citySize, settings.seed);
    accumulator = 0;
    const created = createRuntime(settings);
    world = created.world;
    context = created.context;
  };

  const initial = createRuntime(runtime);
  world = initial.world;
  context = initial.context;

  const api: CitySimulation = {
    get map() {
      return map;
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
    reset(partialConfig = {}) {
      ensureActive();
      replaceRuntime(normalizeConfig({ ...runtime, ...partialConfig }));
    },
    readFrame() {
      ensureActive();
      const alpha = Math.max(0, Math.min(1, accumulator / runtime.fixedStepSeconds));
      const selection = context.selectedEntity
        ? context.selectedEntity.kind + ':' + context.selectedEntity.id
        : '';
      if (
        cachedFrame &&
        cachedFrame.map === map &&
        cachedFrame.stats.tick === context.tick &&
        cachedSelection === selection
      ) {
        return { ...cachedFrame, alpha };
      }
      cachedFrame = readFrame(world, context, map, alpha);
      cachedSelection = selection;
      return cachedFrame;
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
        context.travelAI.dispose();
        context.spatial.dispose();
        world.dispose();
        disposed = true;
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

/** Advances all transit and resident stages in stable entity-id order. */
function updateSimulation(
  context: SimulationContext,
  dt: number,
  world: SimulationWorld,
  map: CityMap,
): void {
  context.tick++;
  context.trafficPaths.clear();
  updateWaitWatchdogs(context, map, dt, world);
  copyCurrentPositions(world);
  moveResidents(context, world, map, dt);
  refreshCrossingOccupancy(context);
  const junctionDecisions = resolveJunctionTraffic(context, map);
  moveBuses(context, world, map, dt, junctionDecisions);
  syncPassengersToBuses(context, world);
  context.trafficPaths.clear();
  moveCars(context, world, map, dt, junctionDecisions);
  processBusStops(context, world, map, dt);
  syncResidentSpatialIndex(context);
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
      const waiting = resident.stage === 'curb-wait' || resident.stage === 'waiting';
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
        !walking && !waiting,
      );
    }
  });
  for (const entity of context.carEntities) {
    const car = entity.read(CarData);
    const edge = context.roadEdgesById.get(car.roadEdgeId);
    context.waitWatchdog.observe(
      entity.id,
      car.roadEdgeId + (car.turnProgress >= 0 ? ':turn' : ':straight'),
      car.turnProgress >= 0 ? car.turnProgress : car.edgeProgress * (edge?.length ?? 1),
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

/** Copies live positions to their interpolation previous positions. */
function copyCurrentPositions(world: SimulationWorld): void {
  world.query(all(Position, PreviousPosition)).forEachColumns((ids, position, previous) => {
    const x = position.x;
    const y = position.y;
    const previousX = previous.x;
    const previousY = previous.y;
    for (const id of ids) {
      previousX[id] = x[id];
      previousY[id] = y[id];
    }
  });
  world.query(all(BusData)).forEachStableComponents((bus) => {
    bus.previousRotationY = bus.rotationY;
  });
  world.query(all(CarData)).forEachStableComponents((car) => {
    car.previousRotationY = car.rotationY;
  });
  world.query(all(ResidentData)).forEachStableComponents((resident) => {
    resident.previousRotationY = resident.rotationY;
  });
}

/** Refreshes the world-owned spatial index after each complete simulation tick. */
function syncResidentSpatialIndex(context: SimulationContext): void {
  for (const resident of context.residentEntities) {
    if (resident.isAlive) {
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
  context.pedestrianCrowd.clear();
  world.query(all(Position)).forEachColumns((ids, position) => {
    const x = position.x;
    const y = position.y;
    for (const id of ids) {
      const row = context.residentRows.get(id);
      if (!row || row.data.stage === 'riding' || row.data.stage === 'inside-building') {
        continue;
      }
      context.pedestrianCrowd.add({
        id,
        position: { x: x[id], y: y[id] },
        radius: pedestrianRadius(context.runtime.seed, id),
      });
    }
  });
  context.crowdReady = true;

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
    const queueEnd = {
      x: anchor.x - tangent.x * maxDistance,
      y: anchor.y - tangent.y * maxDistance,
    };
    const resolvedSlot = context.pedestrianCrowd.resolve({
      id: entity.id,
      from: anchor,
      to: queueEnd,
      desiredPosition: slotPosition,
      // Queue corridors point backwards; keep the waiting line on its outgoing side.
      laneOffset: -0.28,
      recovering: context.waitWatchdog.isRecovering(entity.id),
      radius,
      corridorHalfWidth: 0.72,
      maxMoveDistance: context.runtime.residentWalkSpeed * resident.speedMultiplier * dt,
      seed: context.runtime.seed,
    });
    const position = entity.ref(Position);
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
    context.pedestrianCrowd.update(entity.id, resolvedSlot);
  }

  for (const entity of residents) {
    const resident = entity.ref(ResidentData);

    if (resident.stage === 'waiting' && context.waitWatchdog.isRecovering(entity.id)) {
      const stop = map.stops[resident.originStopIndex];
      const stopEntity = context.stopEntities[resident.originStopIndex];
      if (stop && stopEntity) {
        entity.unlink(WaitingAt, stopEntity);
        context.pedestrianQueueSlots.release(stop.id, entity.id);
      }
      resident.travelMode = 'walk';
      resident.stage = 'walking-to-destination';
      resident.targetNodeId = resident.destinationNodeId;
      resident.nextWalkNodeId = '';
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
    const desiredPosition = {
      x: fromNode.position.x + direction.x * desiredAlong,
      y: fromNode.position.y + direction.y * desiredAlong,
    };
    const radius = pedestrianRadius(context.runtime.seed, entity.id);
    const resolved = context.pedestrianCrowd.resolve({
      id: entity.id,
      from: fromNode.position,
      to: nextNode.position,
      desiredPosition,
      recovering: context.waitWatchdog.isRecovering(entity.id),
      radius,
      corridorHalfWidth: 0.72,
      maxMoveDistance: context.runtime.residentWalkSpeed * resident.speedMultiplier * dt,
      seed: context.runtime.seed,
    });
    const previousPosition = { x: position.x, y: position.y };
    position.x = resolved.x;
    position.y = resolved.y;
    const displacementX = resolved.x - previousPosition.x;
    const displacementY = resolved.y - previousPosition.y;
    if (Math.hypot(displacementX, displacementY) > 0.0001) {
      resident.rotationY = rotationYFromPlanarDirection({ x: displacementX, y: displacementY });
    }
    context.pedestrianCrowd.update(entity.id, resolved);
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

/** Resolves car and bus requests at each unsignalized road junction. */
function resolveJunctionTraffic(
  context: SimulationContext,
  map: CityMap,
): Map<string, 'yield' | 'enter' | 'inside'> {
  const edgeById = context.roadEdgesById;
  const intentsByJunction = new Map<string, JunctionIntent[]>();

  for (const entity of context.carEntities) {
    if (!entity.isAlive) {
      continue;
    }
    const data = entity.ref(CarData);

    if ((data.insideJunction || data.reservationGranted) && data.reservationNodeId) {
      addJunctionIntent(intentsByJunction, data.reservationNodeId, {
        vehicleId: String(entity.id),
        arrivalTick: data.arrivalTick < 0 ? context.tick : data.arrivalTick,
        approachDirection: data.reservationApproach,
        exitDirection: data.reservationExit,
        stopped: false,
        inside: true,
      });
      continue;
    }

    const edge = edgeById.get(data.roadEdgeId);
    const nextEdge = edgeById.get(data.nextRoadEdgeId);

    if (!edge || !nextEdge) {
      continue;
    }

    const distanceToJunction =
      getRoadEdgeLength(map, edge, context.nodesById) * (1 - data.edgeProgress);

    if (
      distanceToJunction <=
      getJunctionStopLineDistance(context, map, edge.to, 'car') + STOP_LINE_EPSILON
    ) {
      if (data.arrivalTick < 0) {
        data.arrivalTick = context.tick;
      }
      addJunctionIntent(intentsByJunction, edge.to, {
        vehicleId: String(entity.id),
        arrivalTick: data.arrivalTick,
        approachDirection: directionOfRoadEdge(map, edge, context.nodesById),
        exitDirection: directionOfRoadEdge(map, nextEdge, context.nodesById),
        stopped: data.stopped,
        inside: false,
      });
    } else {
      data.arrivalTick = -1;
      data.stallSinceTick = -1;
    }
  }

  for (const entity of context.busEntities) {
    if (!entity.isAlive) {
      continue;
    }
    const data = entity.ref(BusData);

    if ((data.insideJunction || data.reservationGranted) && data.reservationNodeId) {
      addJunctionIntent(intentsByJunction, data.reservationNodeId, {
        vehicleId: String(entity.id),
        arrivalTick: data.arrivalTick < 0 ? context.tick : data.arrivalTick,
        approachDirection: data.reservationApproach,
        exitDirection: data.reservationExit,
        stopped: false,
        inside: true,
      });
      continue;
    }

    const approach = findBusJunctionApproach(context, map, data, 3.5);

    if (
      !approach ||
      data.atStop ||
      approach.distance >
        getJunctionStopLineDistance(context, map, approach.nodeId, 'bus') + 0.05 ||
      approach.distance < 0
    ) {
      data.arrivalTick = -1;
      data.stallSinceTick = -1;
      continue;
    }

    if (data.arrivalTick < 0) {
      data.arrivalTick = context.tick;
    }
    addJunctionIntent(intentsByJunction, approach.nodeId, {
      vehicleId: String(entity.id),
      arrivalTick: data.arrivalTick,
      approachDirection: approach.approachDirection,
      exitDirection: approach.exitDirection,
      stopped: data.yielding,
      inside: false,
    });
  }

  const decisions = new Map<string, 'yield' | 'enter' | 'inside'>();
  context.downstreamBlocked.clear();
  context.junctionWaitReasons.clear();

  for (const intents of intentsByJunction.values()) {
    const junctionId = intents[0]?.inside
      ? (context.carEntities
          .find((entity) => String(entity.id) === intents[0]?.vehicleId)
          ?.read(CarData).reservationNodeId ??
        context.busEntities
          .find((entity) => String(entity.id) === intents[0]?.vehicleId)
          ?.read(BusData).reservationNodeId)
      : findJunctionForIntents(context, map, intents);

    const safeIntents = intents.filter((intent) => {
      if (intent.inside) {
        return true;
      }

      if (
        context.activeCrosswalks.some(
          (crosswalk) =>
            crosswalk.junctionNodeId === junctionId &&
            vehicleRouteCrossesCrosswalk(context, map, Number(intent.vehicleId), crosswalk),
        )
      ) {
        context.junctionWaitReasons.set(intent.vehicleId, 'pedestrian');
        return false;
      }
      const downstreamRoom = hasDownstreamRoom(context, map, intent.vehicleId);

      if (!downstreamRoom) {
        context.downstreamBlocked.add(intent.vehicleId);
        context.junctionWaitReasons.set(intent.vehicleId, 'downstream');
      }

      return downstreamRoom;
    });
    const arbitration = arbitrateJunction(safeIntents);
    const oldestStalled = safeIntents
      .filter((intent) => {
        const stallSinceTick = getVehicleStallSinceTick(context, intent.vehicleId);
        return (
          !intent.inside &&
          (context.waitWatchdog.isRecovering(Number(intent.vehicleId)) ||
            (stallSinceTick >= 0 && context.tick - stallSinceTick >= 90))
        );
      })
      .sort((left, right) => {
        const leftStallTick = getVehicleStallSinceTick(context, left.vehicleId);
        const rightStallTick = getVehicleStallSinceTick(context, right.vehicleId);
        return (
          Number(context.waitWatchdog.isRecovering(Number(right.vehicleId))) -
            Number(context.waitWatchdog.isRecovering(Number(left.vehicleId))) ||
          leftStallTick - rightStallTick ||
          left.arrivalTick - right.arrivalTick ||
          left.vehicleId.localeCompare(right.vehicleId)
        );
      })[0];

    for (const intent of intents) {
      decisions.set(intent.vehicleId, 'yield');
    }

    if (oldestStalled) {
      for (const decision of arbitration) {
        if (decision.action === 'inside') {
          decisions.set(decision.vehicleId, 'inside');
        }
      }
      const insideIntents = safeIntents.filter((intent) => intent.inside);

      if (!insideIntents.some((inside) => junctionPathsConflict(oldestStalled, inside))) {
        decisions.set(oldestStalled.vehicleId, 'enter');
        markDeadlockRelease(context, oldestStalled.vehicleId);
      }
    } else {
      for (const decision of arbitration) {
        decisions.set(decision.vehicleId, decision.action);
      }
    }

    for (const intent of intents) {
      if (
        decisions.get(intent.vehicleId) !== 'yield' ||
        context.junctionWaitReasons.has(intent.vehicleId)
      ) {
        continue;
      }
      const occupied = safeIntents.some(
        (other) => other.inside && junctionPathsConflict(intent, other),
      );
      const priority = occupied
        ? undefined
        : safeIntents
            .map((other) => getPriorityYieldReason(intent, other))
            .find((reason) => reason !== undefined);
      context.junctionWaitReasons.set(
        intent.vehicleId,
        occupied ? 'junction-occupied' : (priority ?? 'junction-occupied'),
      );
    }
  }
  return decisions;
}

/** Moves buses along the directed four-stop loop. */
function moveBuses(
  context: SimulationContext,
  world: SimulationWorld,
  map: CityMap,
  dt: number,
  decisions: ReadonlyMap<string, 'yield' | 'enter' | 'inside'>,
): void {
  const buses = world.query(all(Position, BusData)).iterate();

  for (const entity of buses) {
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
    const routeDistance = length * bus.edgeProgress;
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

    bus.edgeProgress = nextRouteDistance / length;
    const routePosition = pointOnPolyline(points, nextRouteDistance);
    if (moveDistance > 0) {
      const direction = directionOnPolyline(points, nextRouteDistance);
      bus.rotationY = rotationYFromPlanarDirection(direction);
    }
    const position = entity.ref(Position);
    position.x = routePosition.x;
    position.y = routePosition.y;

    if (bus.edgeProgress >= 1) {
      bus.routeIndex = bus.nextRouteIndex;
      bus.atStop = true;
      bus.dwellRemaining = context.runtime.stopDwellSeconds;
    }
  }
}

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
    const heading = { x: Math.cos(data.rotationY), y: -Math.sin(data.rotationY) };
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

/** Moves cars around the one-way road loop with signals and a safe following gap. */
function moveCars(
  context: SimulationContext,
  world: SimulationWorld,
  map: CityMap,
  dt: number,
  decisions: ReadonlyMap<string, 'yield' | 'enter' | 'inside'>,
): void {
  const cars = context.carEntities
    .filter((entity) => entity.isAlive)
    .map((entity) => ({
      entity,
      data: entity.read(CarData),
      position: entity.read(Position),
    }))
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

    if (data.turnProgress >= 0) {
      const followingDistance = constrainMoveForTrafficLeader(
        context,
        map,
        car.entity,
        createCarRemainingRoutePoints(context, map, data, car.position),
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
    const distanceToJunction = edgeLength * (1 - data.edgeProgress);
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

    const carPath = createCarRemainingRoutePoints(context, map, data, car.position);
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

      if (leader.data.edgeProgress > data.edgeProgress) {
        const gap = (leader.data.edgeProgress - data.edgeProgress) * edgeLength;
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
      createCarRemainingRoutePoints(context, map, data, car.position),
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

    if (!edge || !nextEdge) {
      continue;
    }

    if (data.turnProgress >= 0) {
      const turnPath = createVehicleTurnPath(map, edge, nextEdge, data.lane, context.nodesById);
      const turnLength = getPolylineLength(turnPath);
      data.turnProgress += moveDistance;

      if (data.turnProgress >= turnLength) {
        const distanceAfterTurn = data.turnProgress - turnLength;
        data.previousNodeId = nextEdge.from;
        data.roadEdgeId = nextEdge.id;
        data.edgeProgress = Math.min(
          1,
          (CAR_TURN_EXIT_DISTANCE + distanceAfterTurn) /
            getRoadEdgeLength(map, nextEdge, context.nodesById),
        );
        data.turnProgress = -1;
        data.insideJunction = false;
        data.reservationNodeId = '';
        data.arrivalTick = -1;
        data.stallSinceTick = -1;
        data.nextRoadEdgeId = advanceCarRoutePlan(context, roadEdges, car.entity.id, nextEdge);
        const currentEdge = edgeById.get(data.roadEdgeId);
        const nextPosition = currentEdge
          ? positionOnRoadEdge(map, currentEdge, data.edgeProgress, data.lane, context.nodesById)
          : undefined;
        const nextDirection = currentEdge
          ? directionVectorOfRoadEdge(map, currentEdge, context.nodesById)
          : undefined;
        if (nextPosition && nextDirection) {
          car.entity.ref(Position).x = nextPosition.x;
          car.entity.ref(Position).y = nextPosition.y;
          data.rotationY = rotationYFromPlanarDirection(nextDirection);
        }
      } else {
        const turnPosition = pointOnPolyline(turnPath, data.turnProgress);
        const turnDirection = directionOnPolyline(turnPath, data.turnProgress);
        car.entity.ref(Position).x = turnPosition.x;
        car.entity.ref(Position).y = turnPosition.y;
        data.rotationY = rotationYFromPlanarDirection(turnDirection);
      }

      data.stopped = moveDistance <= 0.0001;
      if (moveDistance > 0) {
        context.carsMoved++;
      }
      continue;
    }

    const edgeLength = getRoadEdgeLength(map, edge, context.nodesById);
    const distanceToJunction = edgeLength * (1 - data.edgeProgress);
    const remainingMove = moveDistance;
    const enteredTurn =
      data.reservationGranted &&
      distanceToJunction - remainingMove <= CAR_TURN_ENTRY_DISTANCE &&
      !data.insideJunction;

    if (enteredTurn) {
      data.turnProgress = Math.max(0, CAR_TURN_ENTRY_DISTANCE - distanceToJunction + remainingMove);
      data.insideJunction = true;
      data.reservationGranted = false;
      data.reservationNodeId = edge.to;
      data.reservationApproach = directionOfRoadEdge(map, edge, context.nodesById);
      data.reservationExit = directionOfRoadEdge(map, nextEdge, context.nodesById);
    } else {
      data.edgeProgress += remainingMove / edgeLength;
    }

    if (data.turnProgress >= 0) {
      const turnPath = createVehicleTurnPath(map, edge, nextEdge, data.lane, context.nodesById);
      const turnLength = getPolylineLength(turnPath);

      if (data.turnProgress >= turnLength) {
        const distanceAfterTurn = data.turnProgress - turnLength;
        data.previousNodeId = nextEdge.from;
        data.roadEdgeId = nextEdge.id;
        data.edgeProgress = Math.min(
          1,
          (CAR_TURN_EXIT_DISTANCE + distanceAfterTurn) /
            getRoadEdgeLength(map, nextEdge, context.nodesById),
        );
        data.turnProgress = -1;
        data.insideJunction = false;
        data.reservationNodeId = '';
        data.arrivalTick = -1;
        data.stallSinceTick = -1;
        data.nextRoadEdgeId = advanceCarRoutePlan(context, roadEdges, car.entity.id, nextEdge);
        const currentEdge = edgeById.get(data.roadEdgeId);
        const nextPosition = currentEdge
          ? positionOnRoadEdge(map, currentEdge, data.edgeProgress, data.lane, context.nodesById)
          : undefined;
        const nextDirection = currentEdge
          ? directionVectorOfRoadEdge(map, currentEdge, context.nodesById)
          : undefined;
        if (nextPosition && nextDirection) {
          car.entity.ref(Position).x = nextPosition.x;
          car.entity.ref(Position).y = nextPosition.y;
          data.rotationY = rotationYFromPlanarDirection(nextDirection);
        }
      } else {
        const turnPosition = pointOnPolyline(turnPath, data.turnProgress);
        const turnDirection = directionOnPolyline(turnPath, data.turnProgress);
        car.entity.ref(Position).x = turnPosition.x;
        car.entity.ref(Position).y = turnPosition.y;
        data.rotationY = rotationYFromPlanarDirection(turnDirection);
      }

      data.stopped = moveDistance <= 0.0001;
      if (moveDistance > 0) {
        context.carsMoved++;
      }
      continue;
    }

    const currentEdge = edgeById.get(data.roadEdgeId);

    if (!currentEdge) {
      continue;
    }

    const currentLength = getRoadEdgeLength(map, currentEdge, context.nodesById);

    if (data.insideJunction && data.edgeProgress * currentLength >= 2.4) {
      data.insideJunction = false;
      data.reservationGranted = false;
      data.reservationNodeId = '';
      data.arrivalTick = -1;
      data.stallSinceTick = -1;
    }

    const position = positionOnRoadEdge(
      map,
      currentEdge,
      data.edgeProgress,
      data.lane,
      context.nodesById,
    );
    car.entity.ref(Position).x = position.x;
    car.entity.ref(Position).y = position.y;
    if (moveDistance > 0) {
      const direction = directionVectorOfRoadEdge(map, currentEdge, context.nodesById);
      data.rotationY = rotationYFromPlanarDirection(direction);
    }
    car.entity.ref(CarData).stopped = moveDistance <= 0.0001;

    if (moveDistance > 0) {
      context.carsMoved++;
    }
  }
  void world;
}

function addJunctionIntent(
  intentsByJunction: Map<string, JunctionIntent[]>,
  junctionId: string,
  intent: JunctionIntent,
): void {
  const intents = intentsByJunction.get(junctionId) ?? [];
  intents.push(intent);
  intentsByJunction.set(junctionId, intents);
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

function findJunctionForIntents(
  context: SimulationContext,
  map: CityMap,
  intents: readonly JunctionIntent[],
): string | undefined {
  const first = intents[0];

  if (!first) {
    return undefined;
  }

  const vehicleId = Number(first.vehicleId);
  const car = context.carEntities.find((entity) => entity.id === vehicleId);

  if (car) {
    const data = car.read(CarData);
    const edge = context.roadEdgesById.get(data.roadEdgeId);
    return data.insideJunction || data.reservationGranted ? data.reservationNodeId : edge?.to;
  }

  const bus = context.busEntities.find((entity) => entity.id === vehicleId);

  if (bus) {
    const data = bus.read(BusData);

    if (data.insideJunction || data.reservationGranted) {
      return data.reservationNodeId;
    }

    return findBusJunctionApproach(context, map, data, 3.5)?.nodeId;
  }

  return undefined;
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
    const approach = findBusJunctionApproach(context, map, data, 3.5);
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
    const data = otherBus ? other.read(BusData) : other.read(CarData);
    const heading = { x: Math.cos(data.rotationY), y: -Math.sin(data.rotationY) };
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

function getVehicleStallSinceTick(context: SimulationContext, vehicleId: string): number {
  const numericId = Number(vehicleId);
  const car = context.carEntities.find((entity) => entity.id === numericId);

  if (car) {
    return car.read(CarData).stallSinceTick;
  }

  const bus = context.busEntities.find((entity) => entity.id === numericId);
  return bus?.read(BusData).stallSinceTick ?? -1;
}

function markDeadlockRelease(context: SimulationContext, vehicleId: string): void {
  const numericId = Number(vehicleId);
  const car = context.carEntities.find((entity) => entity.id === numericId);

  if (car) {
    car.ref(CarData).deadlockReleaseTick = context.tick;
    return;
  }

  const bus = context.busEntities.find((entity) => entity.id === numericId);

  if (bus) {
    bus.ref(BusData).deadlockReleaseTick = context.tick;
  }
}

function findBusJunctionApproach(
  context: SimulationContext,
  map: CityMap,
  bus: Readonly<{ routeIndex: number; edgeProgress: number }>,
  maximumDistance = 2.5,
):
  | {
      nodeId: string;
      distance: number;
      routeDistance: number;
      approachDirection: CardinalDirection;
      exitDirection: CardinalDirection;
    }
  | undefined {
  const points = getCachedBusRoutePoints(context, map, bus.routeIndex);
  const routeDistance = getPolylineLength(points) * bus.edgeProgress;
  const rawPoints = getBusRoutePoints(map, bus.routeIndex);
  let closest:
    | {
        nodeId: string;
        distance: number;
        routeDistance: number;
        approachDirection: CardinalDirection;
        exitDirection: CardinalDirection;
      }
    | undefined;

  for (let index = 1; index < rawPoints.length - 1; index++) {
    const previous = rawPoints[index - 1];
    const junction = rawPoints[index];
    const next = rawPoints[index + 1];

    if (!previous || !junction || !next) {
      continue;
    }

    const roadNode = context.roadNodesByPosition.get(`${junction.x},${junction.y}`);

    if (!roadNode) {
      continue;
    }

    let distanceFromStart = 0;
    let nearestRouteDistance = 0;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (let pointIndex = 0; pointIndex < points.length; pointIndex++) {
      const sample = points[pointIndex];
      if (!sample) {
        continue;
      }
      const candidateDistance = distance(sample, junction);
      if (candidateDistance < nearestDistance) {
        nearestDistance = candidateDistance;
        nearestRouteDistance = distanceFromStart;
      }
      const following = points[pointIndex + 1];
      if (following) {
        distanceFromStart += distance(sample, following);
      }
    }

    const distanceToJunction = nearestRouteDistance + nearestDistance - routeDistance;

    if (
      nearestDistance > 1.8 ||
      distanceToJunction < 0 ||
      distanceToJunction > maximumDistance ||
      (closest && closest.distance <= distanceToJunction)
    ) {
      continue;
    }

    closest = {
      nodeId: roadNode.id,
      distance: distanceToJunction,
      routeDistance: nearestRouteDistance,
      approachDirection: directionBetweenPoints(previous, junction),
      exitDirection: directionBetweenPoints(junction, next),
    };
  }

  return closest;
}

function directionBetweenPoints(from: Point2, to: Point2): CardinalDirection {
  const deltaX = to.x - from.x;
  const deltaY = to.y - from.y;

  if (Math.abs(deltaX) > Math.abs(deltaY)) {
    return deltaX > 0 ? 'east' : 'west';
  }

  return deltaY > 0 ? 'north' : 'south';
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
): CityRenderFrame {
  const entities: RenderEntityRecord[] = [];
  let arrivedResidents = 0;
  let unreachableResidents = 0;
  let waitingResidents = 0;
  let onboardResidents = 0;

  world
    .query(all(Position, PreviousPosition, ResidentData))
    .forEachEntityComponents((entity, position, previous, resident) => {
      if (resident.stage === 'arrived') {
        arrivedResidents++;
      } else if (resident.stage === 'unreachable') {
        unreachableResidents++;
      } else if (resident.stage === 'waiting') {
        waitingResidents++;
      } else if (resident.stage === 'riding') {
        onboardResidents++;
      }
      entities.push({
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
    .query(all(Position, PreviousPosition, BusData))
    .forEachEntityComponents((entity, position, previous, bus) => {
      entities.push({
        id: entity.id,
        kind: 'bus',
        previous: toPose(previous.x, previous.y, bus.previousRotationY),
        current: toPose(position.x, position.y, bus.rotationY),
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
    .query(all(Position, PreviousPosition, CarData))
    .forEachEntityComponents((entity, position, previous, car) => {
      entities.push({
        id: entity.id,
        kind: 'car',
        previous: toPose(previous.x, previous.y, car.previousRotationY),
        current: toPose(position.x, position.y, car.rotationY),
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
        selected:
          context.selectedEntity?.kind === 'stop' && context.selectedEntity.id === entity.id,
      },
    ];
  });
  const selectedDebug = createSelectedDebug(context, map, entities);
  const selectedStop = createSelectedStop(world, context, map);

  return {
    map,
    alpha: Math.max(0, Math.min(1, alpha)),
    entities,
    stops,
    selectedStop,
    crossings,
    selectedDebug,
    stats,
  };
}

function createSelectedDebug(
  context: SimulationContext,
  map: CityMap,
  entities: readonly RenderEntityRecord[],
): SelectedDebugRecord | undefined {
  const selected = context.selectedEntity;

  if (!selected) {
    return undefined;
  }

  if (selected.kind === 'stop') {
    return undefined;
  }

  const record = entities.find(
    (entity) => entity.kind === selected.kind && entity.id === selected.id,
  );

  if (!record) {
    context.selectedEntity = undefined;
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
  let targetId = record.targetId;
  let reason = record.waitReason;

  if (selected.kind === 'resident') {
    const resident = entity.read(ResidentData);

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
    remainingPoints = createCarGoalRoutePoints(context, map, entity.id, car, position);
    targetId =
      context.carPlans.get(entity.id)?.goalNodeId ??
      (car.nextRoadEdgeId || context.roadEdgesById.get(car.roadEdgeId)?.to);
    reason = car.waitReason;
  }

  return {
    id: selected.id,
    kind: selected.kind,
    status: record.state ?? record.stage ?? 'unknown',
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
  for (const busEntity of context.busEntities) {
    const bus = busEntity.read(BusData);
    if (bus.atStop && bus.routeIndex === stop.routeIndex) {
      busesAtStop.push(busEntity.id);
    } else if (!bus.atStop && bus.nextRouteIndex === stop.routeIndex) {
      approachingBusIds.push(busEntity.id);
    }
  }
  return {
    id: entity.id,
    stopId: stop.id,
    name: stop.name,
    waitingCount,
    busesAtStop,
    approachingBusIds,
    position: toPose(stop.position.x, stop.position.y, 0),
    platformPosition: toPose(stop.platformPosition.x, stop.platformPosition.y, 0),
  };
}

/** Builds one continuous car route through its already-selected turn. */
function createCarRemainingRoutePoints(
  context: SimulationContext,
  map: CityMap,
  car: Readonly<{
    roadEdgeId: string;
    nextRoadEdgeId: string;
    lane: number;
    turnProgress: number;
  }>,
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
  car: Readonly<{
    roadEdgeId: string;
    nextRoadEdgeId: string;
    lane: number;
    turnProgress: number;
  }>,
  position: Point2,
): Point2[] {
  const plan = context.carPlans.get(carId);
  if (!plan) {
    return createCarRemainingRoutePoints(context, map, car, position);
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

  if (car.turnProgress >= 0 && nextEdge) {
    const turnPath = createVehicleTurnPath(map, currentEdge, nextEdge, car.lane, context.nodesById);
    points.push(...getRemainingPolylinePoints(turnPath, car.turnProgress, position).slice(1));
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
    const data = isBus ? vehicle.read(BusData) : vehicle.read(CarData);
    const otherDirection = { x: Math.cos(data.rotationY), y: -Math.sin(data.rotationY) };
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
    points = createCarRemainingRoutePoints(context, map, vehicle.read(CarData), position);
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

/** Applies a selected Utility AI travel action to the resident's next route. */
function applyTravelMode(entity: SimEntity, mode: TravelMode): void {
  const resident = entity.ref(ResidentData);

  if (resident.stage !== 'choosing') {
    return;
  }

  resident.travelMode = mode;

  if (mode === 'bus') {
    resident.targetNodeId = resident.originStopNodeId;
    resident.stage = 'walking-to-stop';
    return;
  }

  resident.targetNodeId = resident.destinationNodeId;
  resident.stage = 'walking-to-destination';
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

/** Finds a free sidewalk position before exposing a resident leaving a bus or building. */
function findSafeWalkExitPosition(
  context: SimulationContext,
  entranceNodeId: string,
  residentEntity: SimEntity,
): (Point2 & { readonly nextNodeId: string }) | undefined {
  const entrance = context.nodesById.get(entranceNodeId);
  if (!entrance) {
    return undefined;
  }
  const radius = pedestrianRadius(context.runtime.seed, residentEntity.id);
  const outgoing = (context.walkEdgesByFrom.get(entrance.id) ?? [])
    .filter((edge) => !edge.crosswalkId)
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
      const nearbyResidents = context.crowdReady
        ? context.pedestrianCrowd
            .queryCandidates(candidate, radius + 0.3)
            .flatMap((member) => {
              const other = context.residentRows.get(member.id)?.entity;
              return other ? [other] : [];
            })
            .concat(context.exposedResidents)
        : context.residentEntities;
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
/** Normalizes settings and rejects invalid simulation configuration. */
function normalizeConfig(config: CitySimulationConfig): RuntimeConfig {
  const normalized = {
    ...DEFAULT_CONFIG,
    ...config,
  };

  for (const [key, value] of Object.entries(normalized)) {
    if (!Number.isFinite(value)) {
      throw new RangeError(`${key} must be finite`);
    }
  }

  if (
    normalized.residentCount < 1 ||
    normalized.busCount < 0 ||
    normalized.busCapacity < 1 ||
    normalized.fixedStepSeconds <= 0 ||
    normalized.residentWalkSpeed <= 0 ||
    normalized.busSpeed <= 0 ||
    normalized.stopDwellSeconds < 0 ||
    normalized.carCount < 0 ||
    (normalized.stopCount !== 4 && normalized.stopCount !== 6) ||
    (normalized.citySize !== 4 && normalized.citySize !== 6 && normalized.citySize !== 8)
  ) {
    throw new RangeError('City simulation settings are outside supported ranges');
  }

  normalized.residentCount = Math.floor(normalized.residentCount);
  normalized.busCount = Math.floor(normalized.busCount);
  normalized.busCapacity = Math.floor(normalized.busCapacity);
  normalized.carCount = Math.floor(normalized.carCount);
  normalized.seed = normalized.seed >>> 0;
  return normalized;
}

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

/** Computes distance between two planar positions. */
function distance(left: Point2, right: Point2): number {
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  return Math.sqrt(dx * dx + dy * dy);
}
