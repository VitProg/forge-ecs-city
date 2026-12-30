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
}));
const CarData = component(() => ({
  routeIndex: 0,
  edgeProgress: 0,
  lane: 0,
  stopped: false,
}));
const WaitingAt = relation({ onTargetDelete: 'remove' });
const OnBus = relation({ many: true, onTargetDelete: 'remove' });

type ResidentStage =
  | 'choosing'
  | 'walking-to-stop'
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
  readonly nodeEntities: Map<string, SimEntity>;
  readonly stopEntities: readonly SimEntity[];
  readonly busEntities: readonly SimEntity[];
  readonly residentEntities: readonly SimEntity[];
  readonly carEntities: readonly SimEntity[];
  readonly walkPaths: Map<string, readonly string[]>;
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

const DEFAULT_CONFIG: RuntimeConfig = {
  seed: 1,
  residentCount: 16,
  busCount: 1,
  busCapacity: 8,
  fixedStepSeconds: 1 / 30,
  residentWalkSpeed: 1.5,
  busSpeed: 12,
  stopDwellSeconds: 0.5,
  carCount: 0,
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
    const stopEntities: SimEntity[] = [];
    const busEntities: SimEntity[] = [];
    const residentEntities: SimEntity[] = [];
    const carEntities: SimEntity[] = [];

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
        });

      busEntities.push(bus);
    }

    const routeLength = getRouteLength(map);

    for (let index = 0; index < settings.carCount; index++) {
      const routeDistance = (routeLength * index) / Math.max(1, settings.carCount);
      const routePosition = getRoutePosition(map, routeDistance, 0.62);
      const car = ecs
        .newEntity()
        .set(Position, { x: routePosition.x, y: routePosition.y })
        .set(PreviousPosition, { x: routePosition.x, y: routePosition.y })
        .set(CarData, {
          routeIndex: routePosition.routeIndex,
          edgeProgress: routePosition.edgeProgress,
          lane: 0.62,
          stopped: false,
        });

      carEntities.push(car);
    }

    const runtimeContext: SimulationContext = {
      nodeEntities,
      stopEntities,
      busEntities,
      residentEntities,
      carEntities,
      walkPaths: new Map(),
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
  moveBuses(context, world, map, dt);
  syncPassengersToBuses(context, world);
  moveCars(context, world, map, dt);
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

    if (resident.stage !== 'walking-to-stop' && resident.stage !== 'walking-to-destination') {
      if (resident.stage === 'arrived') {
        resident.arrivalDelay -= dt;

        if (resident.arrivalDelay <= 0) {
          beginNextTrip(context, entity, map);
        }
      }
      continue;
    }

    const targetNode = map.nodes.find((node) => node.id === resident.targetNodeId);

    if (!targetNode) {
      resident.stage = 'unreachable';
      continue;
    }

    const path = getWalkPath(context, map, resident.currentNodeId, resident.targetNodeId);

    if (path.length < 2) {
      resident.stage = 'unreachable';
      continue;
    }

    const nextNode = map.nodes.find((node) => node.id === path[1]);

    if (!nextNode) {
      resident.stage = 'unreachable';
      continue;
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

/** Moves buses along the directed four-stop loop. */
function moveBuses(
  context: SimulationContext,
  world: SimulationWorld,
  map: CityMap,
  dt: number,
): void {
  const buses = world.query(all(Position, BusData)).iterate();

  for (const entity of buses) {
    const bus = entity.ref(BusData);

    if (bus.atStop) {
      bus.dwellRemaining -= dt;

      if (bus.dwellRemaining <= 0) {
        if (isSignalGreen(context, map, bus.routeIndex)) {
          bus.atStop = false;
          bus.edgeProgress = 0;
          bus.nextRouteIndex = (bus.routeIndex + 1) % map.stops.length;
        } else {
          bus.dwellRemaining = 0;
        }
      }
      continue;
    }

    const from = map.stops[bus.routeIndex];
    const to = map.stops[bus.nextRouteIndex];

    if (!from || !to) {
      continue;
    }

    const length = distance(from.position, to.position);
    bus.edgeProgress = Math.min(1, bus.edgeProgress + (context.runtime.busSpeed * dt) / length);
    const position = entity.ref(Position);
    position.x = from.position.x + (to.position.x - from.position.x) * bus.edgeProgress;
    position.y = from.position.y + (to.position.y - from.position.y) * bus.edgeProgress;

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

/** Moves cars around the one-way road loop with signals and a safe following gap. */
function moveCars(
  context: SimulationContext,
  world: SimulationWorld,
  map: CityMap,
  dt: number,
): void {
  const cars = context.carEntities
    .filter((entity) => entity.isAlive)
    .map((entity) => ({
      entity,
      data: entity.read(CarData),
      position: entity.read(Position),
      routeDistance: getCarRouteDistance(map, entity.read(CarData)),
    }))
    .sort((left, right) => left.routeDistance - right.routeDistance);

  if (cars.length === 0) {
    return;
  }

  const routeLength = getRouteLength(map);
  const desiredMoves = cars.map((car) => {
    const from = map.stops[car.data.routeIndex];
    const to = map.stops[(car.data.routeIndex + 1) % map.stops.length];

    if (!from || !to) {
      return 0;
    }

    let moveDistance = 6.1 * dt;

    if (!isSignalGreen(context, map, (car.data.routeIndex + 1) % map.stops.length)) {
      const stopLine = 0.82;

      if (car.data.edgeProgress < 0.98) {
        moveDistance = Math.min(
          moveDistance,
          Math.max(0, (stopLine - car.data.edgeProgress) * distance(from.position, to.position)),
        );
      }
    }

    return moveDistance;
  });
  const moves = desiredMoves.slice();
  let largestGapIndex = 0;
  let largestGap = Number.NEGATIVE_INFINITY;

  for (let index = 0; index < cars.length; index++) {
    const nextIndex = (index + 1) % cars.length;
    const nextDistance = cars[nextIndex]?.routeDistance ?? 0;
    const gap = (nextDistance - cars[index]!.routeDistance + routeLength) % routeLength;

    if (gap > largestGap) {
      largestGap = gap;
      largestGapIndex = index;
    }
  }

  if (cars.length > 1) {
    let leaderIndex = (largestGapIndex + 1) % cars.length;

    for (let count = 1; count < cars.length; count++) {
      const followerIndex = (leaderIndex - 1 + cars.length) % cars.length;
      const leader = cars[leaderIndex];
      const follower = cars[followerIndex];

      if (!leader || !follower) {
        leaderIndex = followerIndex;
        continue;
      }

      const gap = (leader.routeDistance - follower.routeDistance + routeLength) % routeLength;
      const safeMove = Math.max(0, gap - 1.0 + (moves[leaderIndex] ?? 0));
      moves[followerIndex] = Math.min(moves[followerIndex] ?? 0, safeMove);
      leaderIndex = followerIndex;
    }
  }

  context.carsMoved = 0;

  for (let index = 0; index < cars.length; index++) {
    const car = cars[index];
    const moveDistance = moves[index] ?? 0;

    if (!car) {
      continue;
    }

    const routePosition = getRoutePosition(map, car.routeDistance + moveDistance, car.data.lane);
    car.entity.ref(CarData).routeIndex = routePosition.routeIndex;
    car.entity.ref(CarData).edgeProgress = routePosition.edgeProgress;
    car.entity.ref(CarData).stopped = moveDistance <= 0.0001;
    car.entity.ref(Position).x = routePosition.x;
    car.entity.ref(Position).y = routePosition.y;

    if (moveDistance > 0) {
      context.carsMoved++;
    }
  }
  void world;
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
        targetId: resident.targetNodeId,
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
        state: bus.atStop ? 'at-stop' : 'driving',
        targetId: map.stops[bus.nextRouteIndex]?.id,
        stopId: map.stops[bus.routeIndex]?.id,
        routeIndex: bus.routeIndex,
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
        state: car.stopped ? 'stopped' : 'driving',
        routeIndex: car.routeIndex,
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

  return {
    map,
    alpha: Math.max(0, Math.min(1, alpha)),
    entities,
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

    for (const edge of map.edges) {
      if (edge.mode !== 'walk' || edge.from !== currentId || visited.has(edge.to)) {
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
    const from = map.stops[(resident.originStopIndex + hop) % map.stops.length];
    const to = map.stops[(resident.originStopIndex + hop + 1) % map.stops.length];

    if (from && to) {
      rideDistance += distance(from.position, to.position);
    }
  }

  const routeDistance = getRouteLength(map);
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
function getRouteLength(map: CityMap): number {
  let total = 0;

  for (let index = 0; index < map.stops.length; index++) {
    const from = map.stops[index];
    const to = map.stops[(index + 1) % map.stops.length];

    if (from && to) {
      total += distance(from.position, to.position);
    }
  }

  return total;
}

/** Returns the current absolute route coordinate for a car. */
function getCarRouteDistance(
  map: CityMap,
  car: Readonly<{ routeIndex: number; edgeProgress: number }>,
): number {
  let routeDistance = 0;

  for (let index = 0; index < car.routeIndex; index++) {
    const from = map.stops[index];
    const to = map.stops[(index + 1) % map.stops.length];

    if (from && to) {
      routeDistance += distance(from.position, to.position);
    }
  }

  const from = map.stops[car.routeIndex];
  const to = map.stops[(car.routeIndex + 1) % map.stops.length];

  if (from && to) {
    routeDistance += distance(from.position, to.position) * car.edgeProgress;
  }

  return routeDistance;
}

/** Returns a car pose on the road graph with a lateral lane offset. */
function getRoutePosition(
  map: CityMap,
  routeDistance: number,
  laneOffset: number,
): { routeIndex: number; edgeProgress: number; x: number; y: number } {
  const routeLength = getRouteLength(map);
  let remaining = ((routeDistance % routeLength) + routeLength) % routeLength;

  for (let index = 0; index < map.stops.length; index++) {
    const from = map.stops[index];
    const to = map.stops[(index + 1) % map.stops.length];

    if (!from || !to) {
      continue;
    }

    const dx = to.position.x - from.position.x;
    const dy = to.position.y - from.position.y;
    const length = Math.sqrt(dx * dx + dy * dy);

    if (remaining <= length || index === map.stops.length - 1) {
      const edgeProgress = Math.min(1, remaining / length);
      const normalX = -dy / length;
      const normalY = dx / length;

      return {
        routeIndex: index,
        edgeProgress,
        x: from.position.x + dx * edgeProgress + normalX * laneOffset,
        y: from.position.y + dy * edgeProgress + normalY * laneOffset,
      };
    }

    remaining -= length;
  }

  const first = map.stops[0];
  return {
    routeIndex: 0,
    edgeProgress: 0,
    x: first?.position.x ?? 0,
    y: first?.position.y ?? 0,
  };
}

/** Checks the deterministic fixed-cycle signal phase for a route stop. */
function isSignalGreen(context: SimulationContext, map: CityMap, stopIndex: number): boolean {
  const stop = map.stops[stopIndex];
  const signal = stop ? map.signals.find((entry) => entry.nodeId === stop.nodeId) : undefined;

  if (!signal) {
    return true;
  }

  const time = context.tick * context.runtime.fixedStepSeconds + signal.offsetSeconds;
  const phase = ((time % signal.cycleSeconds) + signal.cycleSeconds) % signal.cycleSeconds;
  return phase < signal.greenSeconds;
}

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
    normalized.busCount < 1 ||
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
