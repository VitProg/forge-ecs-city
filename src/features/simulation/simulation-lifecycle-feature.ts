import { createFeature, createSystem } from '@forge-ecs/core';
import type { SystemDefinition, World } from '@forge-ecs/core';
import type { CityMap } from '../../shared/contracts';
import type { SimulationContext } from '../contracts/context';

/** Dependencies for per-world simulation lifecycle systems. */
export interface SimulationLifecycleFeatureOptions {
  readonly map: CityMap;
  readonly getContext: () => SimulationContext;
  readonly updateWaitWatchdogs: (
    context: SimulationContext,
    map: CityMap,
    dt: number,
    world: World,
  ) => void;
}

/** Registers update-begin state reset and wait watchdog systems. */
export function createSimulationLifecycleFeature(options: SimulationLifecycleFeatureOptions) {
  return createFeature({
    registerSystems(world): void {
      world.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext },
          SystemDefinition<{ getContext: () => SimulationContext }>
        >({
          createContext() {
            return { getContext: options.getContext };
          },
          update({ getContext }): void {
            const context = getContext();
            context.tick += 1;
            context.trafficPaths.clear();
          },
        }),
        0,
      );
      world.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap },
          SystemDefinition<{ getContext: () => SimulationContext; map: CityMap }>
        >({
          createContext() {
            return { getContext: options.getContext, map: options.map };
          },
          update(dependencies, dt, ecs): void {
            options.updateWaitWatchdogs(dependencies.getContext(), dependencies.map, dt, ecs);
          },
        }),
        10,
      );
    },
  });
}
