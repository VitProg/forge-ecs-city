import { createFeature, createSystem } from '@forge-ecs/core';
import type { SystemDefinition } from '@forge-ecs/core';
import type { CityMap } from '../../shared/contracts';
import type { SimulationContext } from '../contracts/context';
import { BusData } from './components/bus-data';
import { OnBus, WaitingAt } from './relations/passenger-relations';
import { moveBuses, type BusMovementPolicy } from './systems/move-buses';
import { processBusStops, type BusStopPolicy } from './systems/process-bus-stops';
import { syncPassengersToBuses } from './systems/sync-passengers-to-buses';

/** Configuration for transit system registration and runtime policies. */
export interface TransitFeatureOptions {
  readonly map: CityMap;
  readonly getContext: () => SimulationContext;
  readonly busMovementPolicy: BusMovementPolicy;
  readonly busStopPolicy: BusStopPolicy;
}

/** Registers bus movement, passenger relations, and stop processing. */
export function createTransitFeature(options: TransitFeatureOptions) {
  return createFeature({
    registerTypes(ecs): void {
      ecs.types.component(BusData).relation(WaitingAt).relation(OnBus);
    },
    registerSystems(ecs): void {
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap; policy: BusMovementPolicy },
          SystemDefinition<{
            getContext: () => SimulationContext;
            map: CityMap;
            policy: BusMovementPolicy;
          }>
        >({
          name: 'Move buses',
          createContext() {
            return {
              getContext: options.getContext,
              map: options.map,
              policy: options.busMovementPolicy,
            };
          },
          update({ getContext, map, policy }, dt, world): void {
            const context = getContext();
            moveBuses(context, world, map, dt, context.junctionDecisions, policy);
          },
        }),
        60,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext },
          SystemDefinition<{ getContext: () => SimulationContext }>
        >({
          name: 'Sync bus passengers',
          createContext() {
            return { getContext: options.getContext };
          },
          update({ getContext }, _dt, world): void {
            const context = getContext();
            syncPassengersToBuses(context, world);
            context.trafficPaths.clear();
          },
        }),
        70,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap; policy: BusStopPolicy },
          SystemDefinition<{
            getContext: () => SimulationContext;
            map: CityMap;
            policy: BusStopPolicy;
          }>
        >({
          name: 'Process bus stops',
          createContext() {
            return {
              getContext: options.getContext,
              map: options.map,
              policy: options.busStopPolicy,
            };
          },
          update({ getContext, map, policy }, _dt, world): void {
            processBusStops(getContext(), world, map, policy);
          },
        }),
        90,
      );
    },
  });
}
