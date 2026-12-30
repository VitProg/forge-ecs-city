import { copyBusRotationSystem } from './systems/copy-bus-rotation-system';
import { createFeature, createSystem } from '@forge-ecs/core';
import type { SystemDefinition, World } from '@forge-ecs/core';
import type { CityMap } from '../../shared/contracts';
import type { SimulationContext } from '../contracts/context';
import { BusData } from './components/bus-data';
import { WaitingAt, OnBus } from './relations/passenger-relations';

/** Dependencies for transit movement, passenger synchronization, and stops. */
export interface TransitFeatureOptions {
  readonly map: CityMap;
  readonly getContext: () => SimulationContext;
  readonly moveBuses: (
    context: SimulationContext,
    world: World,
    map: CityMap,
    dt: number,
    decisions: ReadonlyMap<string, 'yield' | 'enter' | 'inside'>,
  ) => void;
  readonly syncPassengersToBuses: (context: SimulationContext, world: World) => void;
  readonly processBusStops: (
    context: SimulationContext,
    world: World,
    map: CityMap,
    dt: number,
  ) => void;
}

/** Registers transit types, rotation history, bus movement, passengers, and stops. */
export function createTransitFeature(options: TransitFeatureOptions) {
  return createFeature({
    registerTypes(ecs): void {
      ecs.types.component(BusData).relation(WaitingAt).relation(OnBus);
    },
    registerSystems(ecs): void {
      ecs.systems.addUpdate(copyBusRotationSystem, 20);
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap },
          SystemDefinition<{ getContext: () => SimulationContext; map: CityMap }>
        >({
          createContext() {
            return { getContext: options.getContext, map: options.map };
          },
          update(dependencies, dt, world): void {
            const context = dependencies.getContext();
            options.moveBuses(context, world, dependencies.map, dt, context.junctionDecisions);
          },
        }),
        60,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext },
          SystemDefinition<{ getContext: () => SimulationContext }>
        >({
          createContext() {
            return { getContext: options.getContext };
          },
          update({ getContext }, _dt, world): void {
            const context = getContext();
            options.syncPassengersToBuses(context, world);
            context.trafficPaths.clear();
          },
        }),
        70,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap },
          SystemDefinition<{ getContext: () => SimulationContext; map: CityMap }>
        >({
          createContext() {
            return { getContext: options.getContext, map: options.map };
          },
          update(dependencies, dt, world): void {
            options.processBusStops(dependencies.getContext(), world, dependencies.map, dt);
          },
        }),
        90,
      );
    },
  });
}
