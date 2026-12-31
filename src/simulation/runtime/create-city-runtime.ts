import type { RuntimeConfig } from '../../app/config';
import { CityMovementFeature } from '../../features/movement/movement-feature';
import { CityMapFeature } from '../../features/city-map/city-map-feature';
import { createPedestriansFeature } from '../../features/pedestrians/pedestrians-feature';
import { createPedestrianRuntime } from '../../features/pedestrians/pedestrian-runtime';
import { createResidentEntities } from '../../features/pedestrians/setup/create-resident-entities';
import { ResidentData } from '../../features/pedestrians/components/resident-data';
import {
  ResidentDomain,
  TravelChoiceChannel,
} from '../../features/pedestrians/travel-utility-domain';
import { createTrafficFeature } from '../../features/traffic/traffic-feature';
import type { CarMovementPolicy } from '../../features/traffic/systems/move-cars';
import { createCarEntities } from '../../features/traffic/setup/create-car-entities';
import { createCityTrafficClearance } from '../../features/traffic/policies/city-traffic-clearance';
import {
  createVehicleTurnPath,
  getPolylineLength,
} from '../../features/traffic/utils/vehicle-route-geometry';
import { createTransitFeature } from '../../features/transit/transit-feature';
import type { BusMovementPolicy } from '../../features/transit/systems/move-buses';
import type { JunctionTrafficPolicy } from '../../features/traffic/systems/resolve-junction-traffic';
import { createBusEntities } from '../../features/transit/setup/create-bus-entities';
import {
  createBusLaneRoutePoints,
  getBusRoutePoints,
} from '../../features/transit/utils/bus-route-geometry';
import {
  getCachedBusRoutePoints,
  getRouteLength,
} from '../../features/transit/utils/bus-route-runtime';
import type { BusRouteGeometry } from '../../features/transit/systems/find-bus-junction-approach';
import { createSimulationLifecycleFeature } from '../../features/simulation/simulation-lifecycle-feature';
import type { SimulationContext } from '../../features/contracts/context';
import { createWorld, type FeatureDef, type World } from '@forge-ecs/core';
import { Position } from '@forge-ecs/movement';
import { createUtilityAI } from '@forge-ecs/utility-ai';
import { createSpatialIndex } from '@forge-ecs/spatial';
import { createCrowdResolver } from '@forge-ecs/crowd';
import type { CrowdResolver } from '@forge-ecs/crowd';
import { createWaitWatchdog } from '../../features/simulation/wait-watchdog';
import type { CityMap, Point2 } from '../../shared/contracts';
import type { GenerationWorkProgress } from '../../features/generation/generation-task-controller';
import { createCityMapRuntimeEntities } from '../../features/city-map/setup/city-map-runtime-entities';
import {
  createRandom,
  nextRandom,
  seededSpeedMultiplier,
} from '../../features/generation/deterministic-random';
import {
  recordCityBuildOperation as recordBuildOperation,
  type CityBuildProgressState,
} from '../../features/generation/city-build-progress';

const busRouteGeometry: BusRouteGeometry = {
  getCachedBusRoutePoints,
  getPolylineLength,
  getBusRoutePoints,
};

export interface CreatedCityRuntime {
  readonly world: World;
  readonly context: SimulationContext;
}

/** Creates and initializes one world with all feature-owned runtime systems and entities. */
export function* createCityRuntime(
  settings: RuntimeConfig,
  cityMap: CityMap,
  progress: CityBuildProgressState,
  presentationFeature?: FeatureDef,
): Generator<GenerationWorkProgress, CreatedCityRuntime, void> {
  const map = cityMap;
  const clearance = createCityTrafficClearance(busRouteGeometry);
  const junctionPolicy: JunctionTrafficPolicy = clearance;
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
    createCarRemainingRoutePoints: clearance.createCarRemainingRoutePoints,
    constrainMoveForTrafficLeader: clearance.constrainMoveForTrafficLeader,
    vehicleRouteCrossesCrosswalk: clearance.vehicleRouteCrossesCrosswalk,
    getJunctionStopLineDistance: clearance.getJunctionStopLineDistance,
    distanceToCrosswalk: clearance.distanceToCrosswalk,
    createVehicleTurnPath(_map, incoming, outgoing, laneOffset, nodesById) {
      return getCachedCarTurnPath(incoming, outgoing, laneOffset, nodesById);
    },
  };
  const busMovementPolicy: BusMovementPolicy = {
    getCachedBusRoutePoints: clearance.getCachedBusRoutePoints,
    findBusJunctionApproach: clearance.findBusJunctionApproach,
    getJunctionStopLineDistance: clearance.getJunctionStopLineDistance,
    vehicleRouteCrossesCrosswalk: clearance.vehicleRouteCrossesCrosswalk,
    distanceToCrosswalk: clearance.distanceToCrosswalk,
    constrainMoveForTrafficLeader: clearance.constrainMoveForTrafficLeader,
  };
  const pedestrianRuntime = createPedestrianRuntime({
    isCrosswalkSafe: clearance.isCrosswalkSafe,
    getCachedBusRoutePoints: clearance.getCachedBusRoutePoints,
    getPolylineLength,
    getRouteLength,
    seededSpeedMultiplier,
    nextRandom,
  });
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
        runtime: pedestrianRuntime,
      }),
    )
    .addFeature(
      createTransitFeature({
        map,
        getContext,
        busMovementPolicy,
        busStopPolicy: pedestrianRuntime,
      }),
    )
    .addFeature(
      createTrafficFeature({
        map,
        getContext,
        junctionPolicy,
        carMovementPolicy,
      }),
    )
    .addFeature(
      createSimulationLifecycleFeature({
        map,
        getContext,
        vehicleWatchdogPolicy: {
          readCarPathProgress: clearance.readCarPathProgress,
          getCachedBusRoutePoints: clearance.getCachedBusRoutePoints,
          getPolylineLength,
        },
      }),
    );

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

    const mapEntities = yield* createCityMapRuntimeEntities(ecs, map, progress);
    const {
      nodeEntities,
      nodesById,
      roadNodesByPosition,
      edgesById,
      roadEdgesById,
      crosswalksById,
      stopEntities,
      walkEdgesByFrom,
      walkEdgesByPair,
    } = mapEntities;
    const random = createRandom(settings.seed);
    const residentSetup = yield* createResidentEntities({
      world: ecs,
      map,
      settings,
      nodeEntities,
      walkEdgesByFrom,
      random,
      choosePedestrianBlockEntrance: pedestrianRuntime.choosePedestrianBlockEntrance,
      progress,
    });
    const { residentEntities, initialRiders, initialQueueSlots, initialPlacements, walkRoutes } =
      residentSetup;
    const busEntities = yield* createBusEntities({
      ecs,
      map,
      settings,
      progress,
      initialPlacements,
      initialRiders,
    });
    const { carEntities, carPlans } = yield* createCarEntities({
      world: ecs,
      map,
      nodesById,
      settings,
      progress,
      busEntities,
      clearance,
      getCachedCarTurnPath,
      random,
    });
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
      roadEdgesById,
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
      pedestrianRuntime.prepareResidentTravel(runtimeContext, resident, map);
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
}
