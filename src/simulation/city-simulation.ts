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
import type {
  CityMap,
  CityRenderFrame,
  CitySimulation,
  CitySimulationConfig,
  CityStats,
  Point2,
  RenderEntityRecord,
  RenderPose,
} from '../shared/contracts';
import { createFixedCityMap } from './city-map';
import {
  arbitrateJunction,
  chooseNextRoadEdge,
  type CardinalDirection,
  type JunctionIntent,
} from './traffic-policy';

const Position = numericComponent({ x: F32, y: F32 });
const PreviousPosition = numericComponent({ x: F32, y: F32 });
const ResidentTag = tag();
const TravelUtility = component(() => ({ walkScore: 0, busScore: 0 }));
const NodeData = component(() => ({ key: '', kind: 'sidewalk' as string }));
const ResidentData = component(() => ({
  currentNodeId: '',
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
}));
const BusData = component(() => ({
  routeIndex: 0,
  nextRouteIndex: 1,
  edgeProgress: 0,
  dwellRemaining: 0,
  atStop: true,
  yielding: false,
  arrivalTick: -1,
  reservationNodeId: '',
  reservationApproach: 'north' as CardinalDirection,
  reservationExit: 'north' as CardinalDirection,
  reservationDistance: 0,
  insideJunction: false,
}));
const CarData = component(() => ({
  roadEdgeId: '',
  nextRoadEdgeId: '',
  previousNodeId: '',
  edgeProgress: 0,
  lane: 0,
  stopped: false,
  yielding: false,
  arrivalTick: -1,
  reservationNodeId: '',
  reservationApproach: 'north' as CardinalDirection,
  reservationExit: 'north' as CardinalDirection,
  insideJunction: false,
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
  readonly walkPaths: Map<string, readonly string[]>;
  readonly walkEdgesByFrom: ReadonlyMap<string, readonly CityMap['edges'][number][]>;
  readonly roadEdgesById: ReadonlyMap<string, CityMap['edges'][number]>;
  readonly busRoutePoints: readonly (readonly Point2[])[];
  readonly walkEdgesByPair: ReadonlyMap<string, CityMap['edges'][number]>;
  readonly crossingOccupancy: Map<string, CrossingOccupancy>;
  requestedCrosswalks: readonly CityMap['crosswalks'][number][];
  readonly spatial: SpatialIndex;
  readonly travelAI: UtilityAiController<readonly [typeof TravelChoiceChannel]>;
  readonly runtime: RuntimeConfig;
  randomState: number;
  tick: number;
  sequence: number;
  completedTrips: number;
  completedTransitTrips: number;
  selectedResidentId: number | undefined;
  carsMoved: number;
}

interface CrossingOccupancy {
  waitingCount: number;
  crossingCount: number;
  requestCount: number;
}

const DEFAULT_CONFIG: RuntimeConfig = {
  seed: 1,
  residentCount: 16,
  busCount: 2,
  busCapacity: 8,
  fixedStepSeconds: 1 / 30,
  residentWalkSpeed: 1.5,
  busSpeed: 24,
  stopDwellSeconds: 0.5,
  carCount: 15,
  stopCount: 6,
};

/** Creates a seeded headless city simulation backed by ForgeECS. */
export function createCitySimulation(config: CitySimulationConfig = {}): CitySimulation {
  let runtime = normalizeConfig(config);
  let map = createFixedCityMap(runtime.stopCount);
  let disposed = false;
  let accumulator = 0;
  let world: SimulationWorld;
  let context: SimulationContext;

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

    for (let index = 0; index < settings.residentCount; index++) {
      const homeBlock = homeBlocks[Math.floor(random() * homeBlocks.length)];
      const workBlock = workBlocks[Math.floor(random() * workBlocks.length)];
      const parkBlock = parkBlocks[Math.floor(random() * parkBlocks.length)];
      const tripIntent: ResidentPurpose = random() < 0.18 ? 'park' : 'work';
      const destinationBlock = tripIntent === 'park' ? parkBlock : workBlock;
      const homeNode = homeBlock
        ? map.nodes.find((node) => node.id === homeBlock.entranceNodeId)
        : undefined;
      const workNode = workBlock
        ? map.nodes.find((node) => node.id === workBlock.entranceNodeId)
        : undefined;
      const parkNode = parkBlock
        ? map.nodes.find((node) => node.id === parkBlock.entranceNodeId)
        : undefined;
      const destinationNode = destinationBlock
        ? map.nodes.find((node) => node.id === destinationBlock.entranceNodeId)
        : undefined;
      const originStopIndex = homeNode ? nearestStopIndex(map, homeNode.id) : -1;
      const destinationStopIndex = destinationNode ? nearestStopIndex(map, destinationNode.id) : -1;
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

      const homePosition = homeNode.position;
      const resident = ecs
        .newEntity()
        .set(Position, { x: homePosition.x, y: homePosition.y })
        .set(PreviousPosition, { x: homePosition.x, y: homePosition.y })
        .set(TravelUtility, { walkScore: 0, busScore: 0 })
        .set(ResidentData, {
          currentNodeId: homeNode.id,
          homeNodeId: homeNode.id,
          workNodeId: workNode.id,
          parkNodeId: parkNode.id,
          destinationNodeId: destinationNode.id,
          originStopNodeId: originStop.platformNodeId,
          targetNodeId: destinationNode.id,
          travelMode: 'walk',
          currentPurpose: 'home',
          tripIntent,
          originStopIndex,
          destinationStopIndex,
          stage: 'choosing',
          crosswalkId: '',
          curbWaitRemaining: 0,
          resumeStage: 'walking-to-stop',
          queueSequence: -1,
          tripCount: 0,
          transitBoardings: 0,
          transitAlightings: 0,
          completedTransitTrips: 0,
          currentTripOnBus: false,
          currentTripAlighted: false,
          arrivalDelay: 0,
        })
        .setTag(ResidentTag);

      residentEntities.push(resident);
    }

    for (let index = 0; index < settings.busCount; index++) {
      const firstStop = map.stops[index % map.stops.length];

      if (!firstStop) {
        continue;
      }

      const position = firstStop.position;
      const bus = ecs
        .newEntity()
        .set(Position, { x: position.x, y: position.y })
        .set(PreviousPosition, { x: position.x, y: position.y })
        .set(BusData, {
          routeIndex: index % map.stops.length,
          nextRouteIndex: (index + 1) % map.stops.length,
          edgeProgress: 0,
          dwellRemaining: settings.stopDwellSeconds,
          atStop: true,
          yielding: false,
          arrivalTick: -1,
          reservationNodeId: '',
          reservationApproach: 'north',
          reservationExit: 'north',
          reservationDistance: 0,
          insideJunction: false,
        });

      busEntities.push(bus);
    }

    const roadEdges = map.edges.filter((edge) => edge.mode === 'road');

    for (let index = 0; index < settings.carCount; index++) {
      const roadEdge = roadEdges[Math.floor(random() * roadEdges.length)];

      if (!roadEdge) {
        continue;
      }

      const edgeProgress = random() * 0.65;
      const roadPosition = positionOnRoadEdge(map, roadEdge, edgeProgress, 0.62, nodesById);
      const nextRoadEdge = chooseNextRoadEdge(roadEdges, roadEdge.to, roadEdge.from, random);
      const car = ecs
        .newEntity()
        .set(Position, { x: roadPosition.x, y: roadPosition.y })
        .set(PreviousPosition, { x: roadPosition.x, y: roadPosition.y })
        .set(CarData, {
          roadEdgeId: roadEdge.id,
          nextRoadEdgeId: nextRoadEdge?.id ?? '',
          previousNodeId: roadEdge.from,
          edgeProgress,
          lane: 0.62,
          stopped: false,
          yielding: false,
          arrivalTick: -1,
          reservationNodeId: '',
          reservationApproach: 'north',
          reservationExit: 'north',
          insideJunction: false,
        });

      carEntities.push(car);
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
      carEntities,
      walkPaths: new Map(),
      walkEdgesByFrom,
      walkEdgesByPair,
      roadEdgesById: new Map(
        map.edges.filter((edge) => edge.mode === 'road').map((edge) => [edge.id, edge]),
      ),
      busRoutePoints: map.stops.map((_stop, index) => getBusRoutePoints(map, index)),
      crossingOccupancy: new Map(
        map.crosswalks.map((crosswalk) => [
          crosswalk.id,
          { waitingCount: 0, crossingCount: 0, requestCount: 0 },
        ]),
      ),
      requestedCrosswalks: [],
      spatial,
      travelAI,
      runtime: settings,
      randomState: settings.seed >>> 0,
      tick: 0,
      sequence: 0,
      completedTrips: 0,
      completedTransitTrips: 0,
      selectedResidentId: undefined,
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
    map = createFixedCityMap(settings.stopCount);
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
      return readFrame(world, context, map, accumulator / runtime.fixedStepSeconds);
    },
    selectResident(id) {
      ensureActive();
      context.selectedResidentId = id;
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
  copyCurrentPositions(world);
  moveResidents(context, world, map, dt);
  refreshCrossingOccupancy(context);
  const junctionDecisions = resolveJunctionTraffic(context, map);
  moveBuses(context, world, map, dt, junctionDecisions);
  syncPassengersToBuses(context, world);
  moveCars(context, world, map, dt, junctionDecisions);
  processBusStops(context, world, map, dt);
  syncResidentSpatialIndex(context);
}

/** Copies live positions to their interpolation previous positions. */
function copyCurrentPositions(world: SimulationWorld): void {
  world
    .query(all(Position, PreviousPosition))
    .forEachEntityComponents((entity, position, previous) => {
      previous.x = position.x;
      previous.y = position.y;
      void entity;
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
  const residents = world.query(all(Position, ResidentData)).iterate();

  for (const entity of residents) {
    const resident = entity.ref(ResidentData);

    if (resident.stage === 'curb-wait') {
      resident.curbWaitRemaining = Math.max(0, resident.curbWaitRemaining - dt);

      if (resident.curbWaitRemaining > 0 || !isCrosswalkSafe(context, map, resident.crosswalkId)) {
        continue;
      }

      resident.stage = 'crossing';
    }

    if (
      resident.stage !== 'walking-to-stop' &&
      resident.stage !== 'walking-to-destination' &&
      resident.stage !== 'crossing'
    ) {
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

    const path = getWalkPath(context, map, resident.currentNodeId, resident.targetNodeId);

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
        continue;
      }

      if (!isCrosswalkSafe(context, map, nextEdge.crosswalkId)) {
        continue;
      }

      resident.stage = 'crossing';
    }

    const position = entity.ref(Position);
    const remaining = moveTowards(
      position,
      nextNode.position,
      context.runtime.residentWalkSpeed * dt,
    );

    if (remaining <= 0.045) {
      position.x = nextNode.position.x;
      position.y = nextNode.position.y;
      resident.currentNodeId = nextNode.id;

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
        }
      } else {
        resident.stage = 'arrived';
        resident.currentPurpose = resident.tripIntent;
        resident.arrivalDelay = 2.5;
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

    if (data.insideJunction && data.reservationNodeId) {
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

    if (distanceToJunction <= 2.5) {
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
    }
  }

  for (const entity of context.busEntities) {
    if (!entity.isAlive) {
      continue;
    }
    const data = entity.ref(BusData);

    if (data.insideJunction && data.reservationNodeId) {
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

    const approach = findBusJunctionApproach(context, map, data);

    if (!approach || data.atStop || approach.distance > 2.5 || approach.distance < 0) {
      data.arrivalTick = -1;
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

  for (const intents of intentsByJunction.values()) {
    for (const decision of arbitrateJunction(intents)) {
      decisions.set(decision.vehicleId, decision.action);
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
    const approach = findBusJunctionApproach(context, map, bus);
    let moveDistance = context.runtime.busSpeed * dt;
    let yielding = false;

    if (bus.insideJunction && routeDistance - bus.reservationDistance >= 1.8) {
      bus.insideJunction = false;
      bus.reservationNodeId = '';
      bus.arrivalTick = -1;
    }

    if (approach && decisions.get(String(entity.id)) !== 'enter') {
      moveDistance = Math.min(moveDistance, Math.max(0, approach.distance - 2.5));
      yielding = true;
    }

    for (const crosswalk of context.requestedCrosswalks) {
      const position = entity.read(Position);
      const direction = directionOnPolyline(points, routeDistance);
      if (
        vehicleConflictsCrosswalk(direction, crosswalk.orientation) &&
        vehiclePathIntersectsCrosswalk(position, direction, crosswalk) &&
        vehicleApproachDistance(position, direction, crosswalk) >= 2.6 &&
        vehicleApproachDistance(position, direction, crosswalk) < 10
      ) {
        moveDistance = 0;
        yielding = true;
        break;
      }
    }

    bus.yielding = yielding;

    const nextRouteDistance = Math.min(length, routeDistance + moveDistance);

    if (
      approach &&
      decisions.get(String(entity.id)) === 'enter' &&
      routeDistance < approach.routeDistance &&
      nextRouteDistance >= approach.routeDistance
    ) {
      bus.insideJunction = true;
      bus.reservationNodeId = approach.nodeId;
      bus.reservationApproach = approach.approachDirection;
      bus.reservationExit = approach.exitDirection;
      bus.reservationDistance = approach.routeDistance;
    }

    bus.edgeProgress = nextRouteDistance / length;
    const routePosition = pointOnPolyline(points, nextRouteDistance);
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
function isCrosswalkSafe(context: SimulationContext, map: CityMap, crosswalkId: string): boolean {
  const crosswalk = context.crosswalksById.get(crosswalkId);

  if (!crosswalk) {
    return false;
  }

  for (const car of context.carEntities) {
    if (!car.isAlive) {
      continue;
    }

    const carData = car.read(CarData);
    const position = car.read(Position);
    const carEdge = context.roadEdgesById.get(carData.roadEdgeId);

    if (!carEdge) {
      continue;
    }

    const direction = directionVectorOfRoadEdge(map, carEdge, context.nodesById);
    const approachDistance = vehicleApproachDistance(position, direction, crosswalk);

    if (
      vehicleConflictsCrosswalk(direction, crosswalk.orientation) &&
      vehiclePathIntersectsCrosswalk(position, direction, crosswalk) &&
      approachDistance > -1.4 &&
      approachDistance < 8.5 &&
      (!carData.stopped || approachDistance < 1.8)
    ) {
      return false;
    }
  }

  for (const bus of context.busEntities) {
    if (!bus.isAlive) {
      continue;
    }

    const position = bus.read(Position);
    const busData = bus.read(BusData);
    const busPoints = getCachedBusRoutePoints(context, map, busData.routeIndex);
    const direction = directionOnPolyline(
      busPoints,
      getPolylineLength(busPoints) * busData.edgeProgress,
    );
    const approachDistance = vehicleApproachDistance(position, direction, crosswalk);

    if (
      vehicleConflictsCrosswalk(direction, crosswalk.orientation) &&
      vehiclePathIntersectsCrosswalk(position, direction, crosswalk) &&
      approachDistance > -1.5 &&
      approachDistance < 10 &&
      ((!busData.atStop && !busData.yielding) || approachDistance < 2.2)
    ) {
      return false;
    }
  }

  return true;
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

/** Checks whether a vehicle heading crosses the pedestrian path orientation. */
function vehicleConflictsCrosswalk(
  direction: Point2,
  orientation: 'horizontal' | 'vertical',
): boolean {
  return orientation === 'horizontal' ? Math.abs(direction.x) < 0.35 : Math.abs(direction.y) < 0.35;
}

/** Measures signed distance along vehicle travel to a crosswalk centerline. */
function vehicleApproachDistance(
  position: Point2,
  direction: Point2,
  crosswalk: CityMap['crosswalks'][number],
): number {
  const centerX = (crosswalk.from.x + crosswalk.to.x) * 0.5;
  const centerY = (crosswalk.from.y + crosswalk.to.y) * 0.5;
  return (centerX - position.x) * direction.x + (centerY - position.y) * direction.y;
}

/** Checks that the vehicle lane actually intersects the finite crosswalk span. */
function vehiclePathIntersectsCrosswalk(
  position: Point2,
  direction: Point2,
  crosswalk: CityMap['crosswalks'][number],
): boolean {
  const centerX = (crosswalk.from.x + crosswalk.to.x) * 0.5;
  const centerY = (crosswalk.from.y + crosswalk.to.y) * 0.5;

  if (crosswalk.orientation === 'vertical') {
    return Math.abs(position.y - centerY) <= 2.2 && Math.abs(direction.x) >= 0.35;
  }

  return Math.abs(position.x - centerX) <= 2.2 && Math.abs(direction.y) >= 0.35;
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

    if (!edge || !nextEdge) {
      desiredMoves.set(car.entity.id, 0);
      continue;
    }

    const edgeLength = getRoadEdgeLength(map, edge, context.nodesById);
    const distanceToJunction = edgeLength * (1 - data.edgeProgress);
    const decision = decisions.get(String(car.entity.id));
    let moveDistance = speedDistance;
    let yielding = false;

    if (distanceToJunction <= 2.5 && decision !== 'enter' && !data.insideJunction) {
      moveDistance = Math.min(moveDistance, Math.max(0, distanceToJunction - 2.5));
      yielding = true;
    }

    const direction = directionVectorOfRoadEdge(map, edge, context.nodesById);

    for (const crosswalk of context.requestedCrosswalks) {
      if (
        !vehicleConflictsCrosswalk(direction, crosswalk.orientation) ||
        !vehiclePathIntersectsCrosswalk(car.position, direction, crosswalk)
      ) {
        continue;
      }

      const approachDistance = vehicleApproachDistance(car.position, direction, crosswalk);

      if (approachDistance >= 2.2 && approachDistance < 8.5) {
        moveDistance = Math.min(moveDistance, Math.max(0, approachDistance - 2.2));
        yielding = true;
      }
    }

    for (const leader of cars) {
      if (leader.entity.id === car.entity.id || leader.data.roadEdgeId !== data.roadEdgeId) {
        continue;
      }

      if (leader.data.edgeProgress > data.edgeProgress) {
        const gap = (leader.data.edgeProgress - data.edgeProgress) * edgeLength;
        moveDistance = Math.min(moveDistance, Math.max(0, gap - 1.6));
      }
    }

    desiredMoves.set(car.entity.id, moveDistance);
    data.yielding = yielding || (distanceToJunction <= 2.5 && decision !== 'enter');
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

    const edgeLength = getRoadEdgeLength(map, edge, context.nodesById);
    const distanceToJunction = edgeLength * (1 - data.edgeProgress);
    const remainingMove = moveDistance;

    if (remainingMove >= distanceToJunction) {
      data.previousNodeId = nextEdge.from;
      data.roadEdgeId = nextEdge.id;
      data.edgeProgress = 0;
      data.insideJunction = true;
      data.reservationNodeId = edge.to;
      data.reservationApproach = directionOfRoadEdge(map, edge, context.nodesById);
      data.reservationExit = directionOfRoadEdge(map, nextEdge, context.nodesById);
      const following = chooseNextRoadEdge(roadEdges, nextEdge.to, nextEdge.from, () =>
        nextRandom(context),
      );
      data.nextRoadEdgeId = following?.id ?? '';
    } else {
      data.edgeProgress += remainingMove / edgeLength;
    }

    const currentEdge = edgeById.get(data.roadEdgeId);

    if (!currentEdge) {
      continue;
    }

    const currentLength = getRoadEdgeLength(map, currentEdge, context.nodesById);

    if (data.insideJunction && data.edgeProgress * currentLength >= 1.8) {
      data.insideJunction = false;
      data.reservationNodeId = '';
      data.arrivalTick = -1;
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

function findBusJunctionApproach(
  context: SimulationContext,
  map: CityMap,
  bus: Readonly<{ routeIndex: number; edgeProgress: number }>,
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
  let distanceFromStart = 0;

  for (let index = 1; index < points.length - 1; index++) {
    const previous = points[index - 1];
    const junction = points[index];
    const next = points[index + 1];

    if (!previous || !junction || !next) {
      continue;
    }

    distanceFromStart += distance(previous, junction);
    const roadNode = context.roadNodesByPosition.get(`${junction.x},${junction.y}`);

    if (!roadNode) {
      continue;
    }

    const distanceToJunction = distanceFromStart - routeDistance;

    if (distanceToJunction < 0 || distanceToJunction > 2.5) {
      continue;
    }

    return {
      nodeId: roadNode.id,
      distance: distanceToJunction,
      routeDistance: distanceFromStart,
      approachDirection: directionBetweenPoints(previous, junction),
      exitDirection: directionBetweenPoints(junction, next),
    };
  }

  return undefined;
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
    }
  }

  context.requestedCrosswalks = requestedCrosswalks;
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
        passenger.unlink(OnBus, busEntity);
        resident.stage = 'walking-to-destination';
        resident.currentNodeId = stop.platformNodeId;
        resident.targetNodeId = resident.destinationNodeId;
        const platformPosition = passenger.ref(Position);
        platformPosition.x = stop.platformPosition.x;
        platformPosition.y = stop.platformPosition.y;
        resident.transitAlightings++;
        resident.currentTripOnBus = false;
        resident.currentTripAlighted = true;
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
function beginNextTrip(context: SimulationContext, entity: SimEntity, map: CityMap): void {
  const resident = entity.ref(ResidentData);
  const entrance = map.nodes.find((node) => node.id === resident.currentNodeId);
  const nextPurpose: ResidentPurpose =
    resident.currentPurpose === 'home' ? (nextRandom(context) < 0.18 ? 'park' : 'work') : 'home';
  const destinationNodeId =
    nextPurpose === 'home'
      ? resident.homeNodeId
      : nextPurpose === 'work'
        ? resident.workNodeId
        : resident.parkNodeId;
  const destinationEntrance = map.nodes.find((node) => node.id === destinationNodeId);

  if (!entrance || !destinationEntrance) {
    return;
  }
  const nextOrigin = nearestStopIndex(map, entrance.id);
  const nextDestination = nearestStopIndex(map, destinationEntrance.id);
  const originStop = map.stops[nextOrigin];

  if (!originStop || nextOrigin < 0 || nextDestination < 0) {
    return;
  }

  resident.originStopIndex = nextOrigin;
  resident.destinationStopIndex = nextDestination;
  resident.currentNodeId = entrance.id;
  resident.destinationNodeId = destinationEntrance.id;
  resident.originStopNodeId = originStop.platformNodeId;
  resident.tripIntent = nextPurpose;
  resident.stage = 'choosing';
  resident.arrivalDelay = 0;
  const position = entity.ref(Position);
  position.x = entrance.position.x;
  position.y = entrance.position.y;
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
        previous: toPose(previous.x, previous.y, 0),
        current: toPose(position.x, position.y, 0),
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
        selected: entity.id === context.selectedResidentId,
      });
    });

  world
    .query(all(Position, PreviousPosition, BusData))
    .forEachEntityComponents((entity, position, previous, bus) => {
      entities.push({
        id: entity.id,
        kind: 'bus',
        previous: toPose(previous.x, previous.y, busRotation(previous, position)),
        current: toPose(position.x, position.y, busRotation(previous, position)),
        state: bus.yielding ? 'yielding' : bus.atStop ? 'at-stop' : 'driving',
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
        previous: toPose(previous.x, previous.y, busRotation(previous, position)),
        current: toPose(position.x, position.y, busRotation(previous, position)),
        state: car.yielding ? 'yielding' : car.stopped ? 'stopped' : 'driving',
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

  return {
    map,
    alpha: Math.max(0, Math.min(1, alpha)),
    entities,
    crossings,
    stats,
  };
}

/** Builds an interpolation pose from planar coordinates. */
function toPose(x: number, y: number, rotationY: number): RenderPose {
  return {
    x,
    z: y,
    rotationY,
  };
}

/** Computes the bus heading around the map in renderer coordinates. */
function busRotation(previous: Point2, current: Point2): number {
  return Math.atan2(current.y - previous.y, current.x - previous.x);
}

/** Moves a position towards its target without overshooting. */
function moveTowards(
  position: { x: number; y: number },
  target: Point2,
  distanceToMove: number,
): number {
  const dx = target.x - position.x;
  const dy = target.y - position.y;
  const remaining = Math.sqrt(dx * dx + dy * dy);

  if (remaining <= distanceToMove || remaining === 0) {
    return 0;
  }

  position.x += (dx / remaining) * distanceToMove;
  position.y += (dy / remaining) * distanceToMove;
  return remaining - distanceToMove;
}

/** Finds and caches a shortest walk route between two graph nodes. */
function getWalkPath(
  context: SimulationContext,
  map: CityMap,
  fromNodeId: string,
  toNodeId: string,
): readonly string[] {
  const key = `${fromNodeId}>${toNodeId}`;
  const cached = context.walkPaths.get(key);

  if (cached) {
    return cached;
  }

  if (fromNodeId === toNodeId) {
    const sameNode = [fromNodeId];
    context.walkPaths.set(key, sameNode);
    return sameNode;
  }

  const distances = new Map<string, number>([[fromNodeId, 0]]);
  const previous = new Map<string, string>();
  const visited = new Set<string>();

  while (visited.size < map.nodes.length) {
    let currentId: string | undefined;
    let currentDistance = Number.POSITIVE_INFINITY;

    for (const [nodeId, distanceValue] of distances) {
      if (!visited.has(nodeId) && distanceValue < currentDistance) {
        currentId = nodeId;
        currentDistance = distanceValue;
      }
    }

    if (!currentId || currentId === toNodeId) {
      break;
    }

    visited.add(currentId);

    for (const edge of context.walkEdgesByFrom.get(currentId) ?? []) {
      if (visited.has(edge.to)) {
        continue;
      }

      const candidateDistance = currentDistance + edge.length;

      if (candidateDistance < (distances.get(edge.to) ?? Number.POSITIVE_INFINITY)) {
        distances.set(edge.to, candidateDistance);
        previous.set(edge.to, currentId);
      }
    }
  }

  const path: string[] = [];
  let nodeId: string | undefined = toNodeId;

  while (nodeId) {
    path.push(nodeId);

    if (nodeId === fromNodeId) {
      break;
    }

    nodeId = previous.get(nodeId);
  }

  if (path[path.length - 1] !== fromNodeId) {
    path.length = 0;
  } else {
    path.reverse();
  }

  context.walkPaths.set(key, path);
  return path;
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
    map,
    resident.currentNodeId,
    resident.destinationNodeId,
  );
  const approachDistance = shortestWalkDistance(
    map,
    resident.currentNodeId,
    originStop.platformNodeId,
  );
  const exitDistance = shortestWalkDistance(
    map,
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
  const walkScore = 1 / (fullWalkSeconds + walkCrowdingSeconds + 1);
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
function shortestWalkDistance(map: CityMap, fromNodeId: string, toNodeId: string): number {
  if (fromNodeId === toNodeId) {
    return 0;
  }

  const distances = new Map<string, number>([[fromNodeId, 0]]);
  const visited = new Set<string>();

  while (visited.size < map.nodes.length) {
    let currentId: string | undefined;
    let currentDistance = Number.POSITIVE_INFINITY;

    for (const [nodeId, distanceValue] of distances) {
      if (!visited.has(nodeId) && distanceValue < currentDistance) {
        currentId = nodeId;
        currentDistance = distanceValue;
      }
    }

    if (!currentId) {
      break;
    }
    if (currentId === toNodeId) {
      return currentDistance;
    }

    visited.add(currentId);

    for (const edge of map.edges) {
      if (edge.mode !== 'walk' || edge.from !== currentId || visited.has(edge.to)) {
        continue;
      }

      const candidateDistance = currentDistance + edge.length;

      if (candidateDistance < (distances.get(edge.to) ?? Number.POSITIVE_INFINITY)) {
        distances.set(edge.to, candidateDistance);
      }
    }
  }

  return Number.POSITIVE_INFINITY;
}

/** Finds the nearest bus stop by pedestrian graph distance with stable index ties. */
function nearestStopIndex(map: CityMap, nodeId: string): number {
  let nearestIndex = -1;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (let index = 0; index < map.stops.length; index++) {
    const stop = map.stops[index];

    if (!stop) {
      continue;
    }

    const candidateDistance = shortestWalkDistance(map, nodeId, stop.platformNodeId);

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
    (normalized.stopCount !== 4 && normalized.stopCount !== 6)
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
