import { createFeature, createSystem } from '@forge-ecs/core';
import type { SystemDefinition, World } from '@forge-ecs/core';
import { PathArrivalEvent, PathFollowing, PathMovementTag } from '@forge-ecs/path-following';
import { FreeMovementTag } from '@forge-ecs/movement';
import type { CityMap } from '../../shared/contracts';
import type { SimulationContext } from '../contracts/context';
import { CarData } from './components/car-data';

/** Dependencies for traffic coordination and vehicle movement systems. */
export interface TrafficFeatureOptions {
  readonly map: CityMap;
  readonly getContext: () => SimulationContext;
  readonly refreshCrossingOccupancy: (context: SimulationContext) => void;
  readonly resolveJunctionTraffic: (
    context: SimulationContext,
    map: CityMap,
  ) => Map<string, 'yield' | 'enter' | 'inside'>;
  readonly moveCars: (
    context: SimulationContext,
    world: World,
    map: CityMap,
    dt: number,
    decisions: ReadonlyMap<string, 'yield' | 'enter' | 'inside'>,
  ) => void;
}

/** Registers traffic types, rotation history, coordination, and car movement. */
export function createTrafficFeature(options: TrafficFeatureOptions) {
  return createFeature({
    registerTypes(ecs): void {
      ecs.types
        .component(CarData)
        .component(PathFollowing)
        .tag(PathMovementTag)
        .tag(FreeMovementTag)
        .event(PathArrivalEvent);
    },
    registerSystems(ecs): void {
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext },
          SystemDefinition<{ getContext: () => SimulationContext }>
        >({
          createContext() {
            return { getContext: options.getContext };
          },
          update({ getContext }): void {
            options.refreshCrossingOccupancy(getContext());
          },
        }),
        40,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap },
          SystemDefinition<{ getContext: () => SimulationContext; map: CityMap }>
        >({
          createContext() {
            return { getContext: options.getContext, map: options.map };
          },
          update(dependencies): void {
            const context = dependencies.getContext();
            context.junctionDecisions = options.resolveJunctionTraffic(context, dependencies.map);
          },
        }),
        50,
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
            const context = dependencies.getContext();
            options.moveCars(context, world, dependencies.map, dt, context.junctionDecisions);
          },
        }),
        80,
      );
    },
  });
}
