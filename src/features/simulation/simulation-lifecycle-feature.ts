import { createFeature, createSystem } from '@forge-ecs/core';
import type { SystemDefinition } from '@forge-ecs/core';
import type { CityMap, Point2 } from '../../shared/contracts';
import type { SimulationContext } from '../contracts/context';
import type { Entity } from '@forge-ecs/core';
import type { CarPathProgress } from '../traffic/prepared-car-path';
import { CarData } from '../traffic/components/car-data';
import { BusData } from '../transit/components/bus-data';

/** Route progress and cached geometry used by vehicle wait watchdogs. */
export interface VehicleWaitWatchdogPolicy {
  readonly readCarPathProgress: (
    context: SimulationContext,
    map: CityMap,
    entity: Entity,
    car: ReturnType<typeof CarData.create>,
  ) => CarPathProgress;
  readonly getCachedBusRoutePoints: (
    context: SimulationContext,
    map: CityMap,
    routeIndex: number,
  ) => readonly Point2[];
  readonly getPolylineLength: (points: readonly Point2[]) => number;
}

/** Dependencies for per-world simulation lifecycle systems. */
export interface SimulationLifecycleFeatureOptions {
  readonly map: CityMap;
  readonly getContext: () => SimulationContext;
  readonly vehicleWatchdogPolicy: VehicleWaitWatchdogPolicy;
}

function updateVehicleWaitWatchdogs(
  context: SimulationContext,
  map: CityMap,
  dt: number,
  policy: VehicleWaitWatchdogPolicy,
): void {
  for (const entity of context.carEntities) {
    const car = entity.read(CarData);
    const edge = context.roadEdgesById.get(car.roadEdgeId);
    const progress = policy.readCarPathProgress(context, map, entity, car);
    context.waitWatchdog.observe(
      entity.id,
      car.roadEdgeId + (progress.turnProgress >= 0 ? ':turn' : ':straight'),
      progress.turnProgress >= 0
        ? progress.turnProgress
        : progress.edgeProgress * (edge?.length ?? 1),
      dt,
    );
  }
  for (const entity of context.busEntities) {
    const bus = entity.read(BusData);
    context.waitWatchdog.observe(
      entity.id,
      'bus-route:' + bus.routeIndex,
      bus.edgeProgress *
        policy.getPolylineLength(policy.getCachedBusRoutePoints(context, map, bus.routeIndex)),
      dt,
      bus.atStop,
    );
  }
}

/** Registers update-begin state reset and vehicle wait watchdog systems. */
export function createSimulationLifecycleFeature(options: SimulationLifecycleFeatureOptions) {
  return createFeature({
    registerSystems(world): void {
      world.systems.addUpdate(
        createSystem<
          { getContext: () => SimulationContext },
          SystemDefinition<{ getContext: () => SimulationContext }>
        >({
          name: 'Advance simulation clock',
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
          {
            getContext: () => SimulationContext;
            map: CityMap;
            vehicleWatchdogPolicy: VehicleWaitWatchdogPolicy;
          },
          SystemDefinition<{
            getContext: () => SimulationContext;
            map: CityMap;
            vehicleWatchdogPolicy: VehicleWaitWatchdogPolicy;
          }>
        >({
          name: 'Update wait watchdogs',
          createContext() {
            return {
              getContext: options.getContext,
              map: options.map,
              vehicleWatchdogPolicy: options.vehicleWatchdogPolicy,
            };
          },
          update({ getContext, map, vehicleWatchdogPolicy }, dt): void {
            updateVehicleWaitWatchdogs(getContext(), map, dt, vehicleWatchdogPolicy);
          },
        }),
        10,
      );
    },
  });
}
