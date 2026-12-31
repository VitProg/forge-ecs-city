import type { Entity, World } from '@forge-ecs/core';
import type { CityBlockRecord, CityMap, Point2 } from '../../shared/contracts';
import type { SimulationContext } from '../contracts/context';
import type { PedestrianRuntimePolicies } from './pedestrian-runtime-contract';
import type { createWalkingRouteIndex } from './utils/walking-route-index';
import { moveResidents as runResidentMovement } from './systems/move-residents';
import { updateResidentWaitWatchdog } from './systems/update-resident-watchdog';
import { syncResidentSpatialIndex } from './systems/sync-resident-spatial-index';
import { prepareResidentTravel as prepareResidentTravelWithPolicies } from './trip/travel-choice';
import { choosePedestrianBlockEntrance } from './utils/pedestrian-routes';
import { findSafeWalkExitPosition } from './recovery/sidewalk-placement';

/** Policy seams owned by simulation-wide crossing, transit geometry and seeded setup code. */
export type PedestrianRuntimeDependencies = PedestrianRuntimePolicies;

/** Per-world pedestrian operations registered by the pedestrian feature. */
export interface PedestrianRuntime {
  readonly moveResidents: (
    context: SimulationContext,
    world: World,
    map: CityMap,
    dt: number,
  ) => void;
  readonly syncResidentSpatialIndex: (context: SimulationContext) => void;
  readonly updateResidentWaitWatchdog: (
    context: SimulationContext,
    map: CityMap,
    dt: number,
    world: World,
  ) => void;
  readonly findSafeWalkExitPosition: (
    context: SimulationContext,
    entranceNodeId: string,
    residentEntity: Entity,
    requiredNextNodeId?: string,
  ) => (Point2 & { readonly nextNodeId: string }) | undefined;
  readonly prepareResidentTravel: (
    context: SimulationContext,
    entity: Entity,
    map: CityMap,
  ) => void;
  readonly choosePedestrianBlockEntrance: (
    map: CityMap,
    block: CityBlockRecord,
    originNodeId: string,
    routes: ReturnType<typeof createWalkingRouteIndex>,
  ) => CityMap['nodes'][number] | undefined;
}

/** Creates pedestrian operations with dependencies scoped to one simulation world. */
export function createPedestrianRuntime(
  dependencies: PedestrianRuntimeDependencies,
): PedestrianRuntime {
  return {
    moveResidents(context, world, map, dt) {
      runResidentMovement(context, world, map, dt, dependencies);
    },
    syncResidentSpatialIndex,
    updateResidentWaitWatchdog,
    findSafeWalkExitPosition,
    prepareResidentTravel(context, entity, map) {
      prepareResidentTravelWithPolicies(context, entity, map, dependencies);
    },
    choosePedestrianBlockEntrance,
  };
}
