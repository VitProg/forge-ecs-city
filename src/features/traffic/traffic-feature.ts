import { createFeature, createSystem } from '@forge-ecs/core';
import type { SystemDefinition } from '@forge-ecs/core';
import { PathArrivalEvent, PathFollowing, PathMovementTag } from '@forge-ecs/path-following';
import { FreeMovementTag } from '@forge-ecs/movement';
import type { CityMap } from '../../shared/contracts';
import type { SimulationContext } from '../contracts/context';
import { CarData } from './components/car-data';
import { moveCars, type CarMovementPolicy } from './systems/move-cars';
import { refreshCrossingOccupancy } from './systems/refresh-crossing-occupancy';
import {
  resolveJunctionTraffic,
  type JunctionTrafficPolicy,
} from './systems/resolve-junction-traffic';

/** Configuration for traffic system registration and domain policies. */
export interface TrafficFeatureOptions {
  readonly map: CityMap;
  readonly getContext: () => SimulationContext;
  readonly junctionPolicy: JunctionTrafficPolicy;
  readonly carMovementPolicy: CarMovementPolicy;
}

/** Registers traffic coordination and direct ECS car systems. */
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
          name: 'Refresh crossing occupancy',
          createContext() {
            return { getContext: options.getContext };
          },
          update({ getContext }): void {
            refreshCrossingOccupancy(getContext());
          },
        }),
        40,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap; policy: JunctionTrafficPolicy },
          SystemDefinition<{
            getContext: () => SimulationContext;
            map: CityMap;
            policy: JunctionTrafficPolicy;
          }>
        >({
          name: 'Resolve junction traffic',
          createContext() {
            return {
              getContext: options.getContext,
              map: options.map,
              policy: options.junctionPolicy,
            };
          },
          update({ getContext, map, policy }): void {
            const context = getContext();
            context.junctionDecisions = resolveJunctionTraffic(context, map, policy);
          },
        }),
        50,
      );
      ecs.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext; map: CityMap; policy: CarMovementPolicy },
          SystemDefinition<{
            getContext: () => SimulationContext;
            map: CityMap;
            policy: CarMovementPolicy;
          }>
        >({
          name: 'Move cars',
          createContext() {
            return {
              getContext: options.getContext,
              map: options.map,
              policy: options.carMovementPolicy,
            };
          },
          update({ getContext, map, policy }, dt, world): void {
            const context = getContext();
            moveCars(context, world, map, dt, context.junctionDecisions, policy);
          },
        }),
        80,
      );
    },
  });
}
