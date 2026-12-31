import type { FeatureDef, World } from '@forge-ecs/core';

/** Immutable coordinate in the simulation's planar world. */
export interface Point2 {
  readonly x: number;
  readonly y: number;
}

/** Renderer pose derived from the planar simulation position. */
export interface RenderPose {
  readonly x: number;
  readonly z: number;
  readonly rotationY: number;
}

/** A node in a walkable or drivable graph. */
export interface MapNode {
  readonly id: string;
  readonly position: Point2;
  readonly kind: 'sidewalk' | 'crossing' | 'stop' | 'entrance' | 'road';
}

/** A directed connection between map nodes. */
export interface MapEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly length: number;
  readonly mode: 'walk' | 'bus' | 'road';
  readonly laneOffset?: number;
  readonly laneWidth?: number;
  /** Optional ordered intermediate points for a vehicle route around corners. */
  readonly via?: readonly Point2[];
  readonly crosswalkId?: string;
}

/** A curb-to-curb pedestrian crossing around a junction. */
export interface CrosswalkRecord {
  readonly id: string;
  readonly junctionNodeId: string;
  readonly from: Point2;
  readonly to: Point2;
  /** Length of the striped crossing along the street axis. */
  readonly width: number;
  readonly orientation: 'horizontal' | 'vertical';
}

/** A transit platform and its nearby pedestrian graph node. */
export interface StopRecord {
  readonly id: string;
  readonly name: string;
  /** Road junction used by the transit vehicle route. */
  readonly nodeId: string;
  /** Curbside pedestrian node used by queues and alighting. */
  readonly platformNodeId: string;
  readonly position: Point2;
  readonly platformPosition: Point2;
  readonly routeIndex: number;
  readonly crosswalkId?: string;
}

/** A buildable city block and the pedestrian graph entrance beside it. */
export interface CityBlockRecord {
  readonly id: string;
  readonly center: Point2;
  readonly entranceNodeId: string;
  readonly entranceNodeIds?: readonly string[];
  readonly footprint: Readonly<{ width: number; depth: number }>;
  readonly rotationY: number;
  readonly kind: 'housing' | 'work' | 'park';
  readonly mergedFrom?: readonly string[];
}

/** Static city layout shared by simulation and renderer. */
export interface CityMap {
  readonly citySize: 4 | 6 | 8;
  readonly seed?: number;
  readonly nodes: readonly MapNode[];
  readonly edges: readonly MapEdge[];
  readonly stops: readonly StopRecord[];
  readonly crosswalks: readonly CrosswalkRecord[];
  readonly blocks: readonly CityBlockRecord[];
  readonly bounds: Readonly<{ minX: number; minY: number; maxX: number; maxY: number }>;
}

/** Options for constructing the deterministic simulation. */
export interface CitySimulationConfig {
  readonly seed?: number;
  readonly residentCount?: number;
  readonly busCount?: number;
  readonly busCapacity?: number;
  readonly fixedStepSeconds?: number;
  readonly residentWalkSpeed?: number;
  readonly busSpeed?: number;
  readonly stopDwellSeconds?: number;
  readonly carCount?: number;
  readonly stopCount?: 4 | 6;
  readonly citySize?: 4 | 6 | 8;
}

/** Kind of dynamic entity published to the renderer. */
export type RenderEntityKind = 'resident' | 'bus' | 'car' | 'stop';
export type VehicleWaitReason =
  | 'wait-right'
  | 'oncoming'
  | 'junction-occupied'
  | 'pedestrian'
  | 'downstream'
  | 'deadlock-release'
  | 'following';
export type ResidentTripStage =
  | 'choosing'
  | 'walking-to-stop'
  | 'curb-wait'
  | 'crossing'
  | 'waiting'
  | 'riding'
  | 'walking-to-destination'
  | 'inside-building'
  | 'arrived'
  | 'unreachable';

/** Read-only dynamic entity snapshot with interpolation endpoints. */
export interface RenderEntityRecord {
  readonly id: number;
  readonly kind: RenderEntityKind;
  readonly crowdRadius?: number;
  readonly visible?: boolean;
  readonly previous: RenderPose;
  readonly current: RenderPose;
  readonly stage?: ResidentTripStage;
  readonly state?: string;
  readonly waitReason?: VehicleWaitReason;
  readonly targetId?: string;
  readonly stopId?: string;
  readonly destinationId?: string;
  readonly routeIndex?: number;
  readonly roadEdgeId?: string;
  readonly nextRoadEdgeId?: string;
  readonly previousNodeId?: string;
  readonly junctionId?: string;
  readonly junctionApproach?: 'north' | 'east' | 'south' | 'west';
  readonly junctionExit?: 'north' | 'east' | 'south' | 'west';
  readonly insideJunction?: boolean;
  readonly queueSequence?: number;
  readonly completedTrips?: number;
  readonly transitBoardings?: number;
  readonly transitAlightings?: number;
  readonly completedTransitTrips?: number;
  readonly passengerCount?: number;
  readonly capacity?: number;
  readonly travelMode?: 'walk' | 'bus';
  readonly selected?: boolean;
}

/** Read-only actor pose requested only when the renderer handles a pointer tap. */
export interface RenderPickableActor {
  readonly id: number;
  readonly kind: Exclude<RenderEntityKind, 'stop'>;
  readonly x: number;
  readonly z: number;
}

/** Read-only presentation snapshot for a transit stop. */
export interface RenderStopRecord {
  readonly id: number;
  readonly stopId: string;
  readonly name: string;
  readonly position: RenderPose;
  readonly platformPosition: RenderPose;
  readonly waitingCount: number;
  readonly selected: boolean;
}

/** Aggregate metrics for UI and debug views. */
export interface CityStats {
  readonly ecsEntities: number;
  readonly tick: number;
  readonly simulatedSeconds: number;
  readonly residents: number;
  readonly arrivedResidents: number;
  readonly unreachableResidents: number;
  readonly waitingResidents: number;
  readonly onboardResidents: number;
  readonly completedTrips: number;
  readonly completedTransitTrips: number;
  readonly buses: number;
  readonly cars: number;
  readonly totalCapacity: number;
}

/** Dynamic pedestrian phase and occupancy for one marked crossing. */
export interface CrosswalkStateRecord {
  readonly crosswalkId: string;
  readonly phase: 'clear' | 'curb-wait' | 'crossing';
  readonly waitingCount: number;
  readonly crossingCount: number;
}

/** Bounded debug route information for the currently selected entity. */
export interface SelectedDebugRecord {
  readonly id: number;
  readonly kind: Exclude<RenderEntityKind, 'stop'>;
  readonly previous: RenderPose;
  readonly current: RenderPose;
  readonly visible: boolean;
  readonly status: string;
  readonly destinationId?: string;
  readonly stopId?: string;
  readonly travelMode?: 'walk' | 'bus';
  readonly routeIndex?: number;
  readonly queueSequence?: number;
  readonly passengerCount?: number;
  readonly capacity?: number;
  readonly targetId?: string;
  readonly reason?: VehicleWaitReason;
  readonly remainingPoints: readonly Point2[];
}

/** Inspector information for a selected stop. */
export interface SelectedStopRecord {
  readonly id: number;
  readonly stopId: string;
  readonly name: string;
  readonly waitingCount: number;
  readonly busesAtStop: readonly number[];
  readonly approachingBusIds: readonly number[];
  readonly busHeadings: readonly { readonly id: number; readonly rotationY: number }[];
  readonly position: RenderPose;
  readonly platformPosition: RenderPose;
}

/** Renderer-facing state for one display frame. */
export interface CityRenderFrame {
  readonly map: CityMap;
  readonly alpha: number;
  readonly entities: readonly RenderEntityRecord[];
  readonly stops: readonly RenderStopRecord[];
  readonly selectedStop?: SelectedStopRecord;
  readonly crossings: readonly CrosswalkStateRecord[];
  readonly selectedDebug?: SelectedDebugRecord;
  readonly stats: CityStats;
}

/** Optional controls for renderer/UI frame materialization. */
export interface CityRenderFrameReadOptions {
  /** Defaults to true for compatibility. Runtime UI can opt out of actor record copies. */
  readonly includeEntityRecords?: boolean;
}

/** Public headless simulation API. */
export interface CitySimulation {
  readonly map: CityMap;
  onEcsWorldChanged(listener: (world: World | undefined) => void): () => void;
  advance(realDeltaSeconds: number, timeScale?: number): number;
  step(): void;
  reset(partialConfig?: Partial<CitySimulationConfig>, mapOverride?: CityMap): void;
  readFrame(options?: CityRenderFrameReadOptions): CityRenderFrame;
  readPickableActors(alpha: number): readonly RenderPickableActor[];
  selectEntity(kind: RenderEntityKind | undefined, id?: number): void;
  dispose(): void;
}

export declare function createCitySimulation(
  config?: CitySimulationConfig,
  mapOverride?: CityMap,
  presentationFeature?: FeatureDef,
): CitySimulation;
