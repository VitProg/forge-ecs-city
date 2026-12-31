import type { SimulationContext } from '../contracts/context';
import type { CityMap, Point2 } from '../../shared/contracts';

/** Narrow shared type names for the pedestrian domain modules. */
export type PedestrianRuntimeContext = SimulationContext;
export type PedestrianExitPosition = Point2 & { readonly nextNodeId: string };

/** Policies injected by the simulation coordinator into each world's pedestrian runtime. */
export interface PedestrianRuntimePolicies {
  readonly isCrosswalkSafe: (
    context: PedestrianRuntimeContext,
    map: CityMap,
    crosswalkId: string,
    recovering?: boolean,
  ) => boolean;
  readonly getCachedBusRoutePoints: (
    context: PedestrianRuntimeContext,
    map: CityMap,
    routeIndex: number,
  ) => readonly Point2[];
  readonly getPolylineLength: (points: readonly Point2[]) => number;
  readonly getRouteLength: (context: PedestrianRuntimeContext, map: CityMap) => number;
  readonly seededSpeedMultiplier: (
    seed: number,
    spawnIndex: number,
    kindSalt: number,
    minimum: number,
    maximum: number,
  ) => number;
  readonly nextRandom: (context: PedestrianRuntimeContext) => number;
}
