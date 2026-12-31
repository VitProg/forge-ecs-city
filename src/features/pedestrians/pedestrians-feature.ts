import { copyResidentRotationSystem } from './systems/copy-resident-rotation-system';
import { createFeature, createSystem } from '@forge-ecs/core';
import type { SystemDefinition, World } from '@forge-ecs/core';
import type { CityMap } from '../../shared/contracts';
import type { SimulationContext } from '../contracts/context';
import { ResidentData } from './components/resident-data';
import { TravelUtility } from './components/travel-utility';
import { ResidentTag } from './tags/resident-tag';
import { registerCrowdTypes } from '@forge-ecs/crowd';

/** Dependencies for pedestrian update systems in one simulation world. */
export interface PedestriansFeatureOptions {
  readonly map: CityMap;
  readonly getContext: () => SimulationContext;
  readonly moveResidents: (
    context: SimulationContext,
    world: World,
    map: CityMap,
    dt: number,
  ) => void;
  readonly syncResidentSpatialIndex: (context: SimulationContext) => void;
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
          createContext() {
            return { getContext: options.getContext, map: options.map };
          },
          update(dependencies, dt, world): void {
            options.moveResidents(dependencies.getContext(), world, dependencies.map, dt);
          },
        }),
        30,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext },
          SystemDefinition<{ getContext: () => SimulationContext }>
        >({
          createContext() {
            return { getContext: options.getContext };
          },
          update({ getContext }): void {
            options.syncResidentSpatialIndex(getContext());
          },
        }),
        100,
      );
    },
  });
}
