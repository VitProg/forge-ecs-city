import { createFeature, createSystem } from '@forge-ecs/core';
import type { SystemDefinition } from '@forge-ecs/core';
import type { CityMap } from '../../shared/contracts';
import type { SimulationContext } from '../contracts/context';
import type { PedestrianRuntime } from './pedestrian-runtime';
import { ResidentData } from './components/resident-data';
import { TravelUtility } from './components/travel-utility';
import { ResidentTag } from './tags/resident-tag';
import { registerCrowdTypes } from '@forge-ecs/crowd';
import { copyResidentRotationSystem } from './systems/copy-resident-rotation-system';

/** Dependencies for pedestrian update systems in one simulation world. */
export interface PedestriansFeatureOptions {
  readonly map: CityMap;
  readonly getContext: () => SimulationContext;
  readonly runtime: PedestrianRuntime;
}

/** Registers pedestrian types, history, movement, and spatial synchronization. */
export function createPedestriansFeature(options: PedestriansFeatureOptions) {
  return createFeature({
    registerTypes(ecs): void {
      registerCrowdTypes(ecs);
      ecs.types.component(TravelUtility).component(ResidentData).tag(ResidentTag);
    },
    registerSystems(ecs): void {
      ecs.systems.addUpdate(copyResidentRotationSystem, 20);
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap },
          SystemDefinition<{ getContext: () => SimulationContext; map: CityMap }>
        >({
          name: 'Resident wait watchdog',
          createContext() {
            return { getContext: options.getContext, map: options.map };
          },
          update(dependencies, dt, world): void {
            options.runtime.updateResidentWaitWatchdog(
              dependencies.getContext(),
              dependencies.map,
              dt,
              world,
            );
          },
        }),
        25,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap },
          SystemDefinition<{ getContext: () => SimulationContext; map: CityMap }>
        >({
          name: 'Move residents',
          createContext() {
            return { getContext: options.getContext, map: options.map };
          },
          update(dependencies, dt, world): void {
            options.runtime.moveResidents(dependencies.getContext(), world, dependencies.map, dt);
          },
        }),
        30,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext },
          SystemDefinition<{ getContext: () => SimulationContext }>
        >({
          name: 'Sync pedestrian spatial index',
          createContext() {
            return { getContext: options.getContext };
          },
          update({ getContext }): void {
            options.runtime.syncResidentSpatialIndex(getContext());
          },
        }),
        100,
      );
    },
  });
}
