import type { Entity } from '@forge-ecs/core';
import type { UtilityAiController } from '@forge-ecs/utility-ai';
import type { SpatialIndex } from '@forge-ecs/spatial';
import type { CityMap, Point2, RenderEntityKind, VehicleWaitReason } from '../../shared/contracts';
import type { RuntimeConfig } from '../../app/config';
import type { PedestrianQueueSlots } from '../../simulation/pedestrian-crowd';
import type { PedestrianCrowdIndex } from '../../simulation/pedestrian-crowd';
import type { WaitWatchdog } from '../../simulation/wait-watchdog';
import type { createWalkingRouteIndex } from '../../simulation/walking-route-index';
import type { PreparedTrafficPath } from '../../simulation/traffic-policy';
import type { TravelChoiceChannelType } from '../pedestrians/travel-utility-domain';
import type { ResidentData } from '../pedestrians/components/resident-data';

/** Shared crossing counts used by pedestrian and traffic policy systems. */
export interface CrossingOccupancy {
  waitingCount: number;
  crossingCount: number;
  requestCount: number;
}

/** Per-car directed route plan. */
export interface CarRoutePlan {
  readonly goalNodeId: string;
  readonly edgeIds: readonly string[];
  cursor: number;
}

/** Per-world mutable data passed into the city simulation's domain systems. */
export interface SimulationContext {
  readonly nodesById: ReadonlyMap<string, CityMap['nodes'][number]>;
  readonly roadNodesByPosition: ReadonlyMap<string, CityMap['nodes'][number]>;
  readonly edgesById: ReadonlyMap<string, CityMap['edges'][number]>;
  readonly crosswalksById: ReadonlyMap<string, CityMap['crosswalks'][number]>;
  readonly nodeEntities: Map<string, Entity>;
  readonly stopEntities: readonly Entity[];
  readonly busEntities: readonly Entity[];
  readonly residentEntities: readonly Entity[];
  readonly carEntities: readonly Entity[];
  readonly residentRows: ReadonlyMap<
    number,
    { entity: Entity; data: ReturnType<typeof ResidentData.create> }
  >;
  readonly walkRoutes: ReturnType<typeof createWalkingRouteIndex>;
  readonly walkEdgesByFrom: ReadonlyMap<string, readonly CityMap['edges'][number][]>;
  readonly roadEdgesById: ReadonlyMap<string, CityMap['edges'][number]>;
  readonly busRoutePoints: readonly (readonly Point2[])[];
  readonly carPlans: Map<number, CarRoutePlan>;
  readonly trafficPaths: Map<number, readonly Point2[]>;
  readonly preparedTrafficPaths: WeakMap<readonly Point2[], PreparedTrafficPath>;
  readonly exposedResidents: Entity[];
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
  readonly travelAI: UtilityAiController<readonly [TravelChoiceChannelType]>;
  readonly runtime: RuntimeConfig;
  junctionDecisions: Map<string, 'yield' | 'enter' | 'inside'>;
  randomState: number;
  tick: number;
  sequence: number;
  completedTrips: number;
  completedTransitTrips: number;
  selectedEntity: { kind: RenderEntityKind | 'stop'; id: number } | undefined;
  carsMoved: number;
}
