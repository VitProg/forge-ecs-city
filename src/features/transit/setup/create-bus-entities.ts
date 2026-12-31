import type { Entity, World } from '@forge-ecs/core';
import { PreviousPosition, PreviousRotation, Position, Rotation } from '@forge-ecs/movement';
import type { CityMap } from '../../../shared/contracts';
import type { RuntimeConfig } from '../../../app/config';
import type { InitialResidentPlacement } from '../../pedestrians/setup/resident-initialization';
import type { GenerationWorkProgress } from '../../generation/generation-task-controller';
import {
  recordCityBuildOperation,
  type CityBuildProgressState,
} from '../../generation/city-build-progress';
import { createBusLaneRoutePoints } from '../utils/bus-route-geometry';
import {
  directionOnPolyline,
  getPolylineLength,
  pointOnPolyline,
  rotationYFromPlanarDirection,
} from '../../traffic/utils/vehicle-route-geometry';
import { BusData } from '../components/bus-data';
import { OnBus } from '../relations/passenger-relations';

/** Resident queued to start the simulation aboard a bus. */
export interface InitialBusRider {
  readonly resident: Entity;
  readonly busIndex: number;
}

/** Inputs for deterministic bus and initial-rider entity creation. */
export interface CreateBusEntitiesOptions {
  readonly ecs: World;
  readonly map: CityMap;
  readonly settings: RuntimeConfig;
  readonly progress: CityBuildProgressState;
  readonly initialPlacements: readonly InitialResidentPlacement[];
  readonly initialRiders: readonly InitialBusRider[];
}

/** Creates buses at their startup route positions and links residents assigned to them. */
export function* createBusEntities(
  options: CreateBusEntitiesOptions,
): Generator<GenerationWorkProgress, Entity[], void> {
  const { ecs, map, settings, progress, initialPlacements, initialRiders } = options;
  const busEntities: Entity[] = [];

  for (let index = 0; index < settings.busCount; index++) {
    const ridingPlacement = initialPlacements.find(
      (placement) => placement.stage === 'riding' && placement.busIndex === index,
    );
    const fromStop = ridingPlacement
      ? map.stops.find((stop) => stop.nodeId === ridingPlacement.fromNodeId)
      : undefined;
    const routeIndex = fromStop?.routeIndex ?? index % map.stops.length;
    const firstStop = map.stops[routeIndex];

    if (!firstStop) {
      yield* recordCityBuildOperation(progress, 'bus-skipped');
      continue;
    }

    const initialRoute = createBusLaneRoutePoints(map, routeIndex);
    const routeProgress = ridingPlacement?.routeProgress ?? 0;
    const position = ridingPlacement
      ? pointOnPolyline(initialRoute, getPolylineLength(initialRoute) * routeProgress)
      : (initialRoute[0] ?? firstStop.position);
    const initialDirection = directionOnPolyline(
      initialRoute,
      getPolylineLength(initialRoute) * routeProgress,
    );
    const initialRotation = rotationYFromPlanarDirection(initialDirection);
    const bus = ecs
      .newEntity()
      .set(Position, { x: position.x, y: position.y })
      .set(PreviousPosition, { x: position.x, y: position.y })
      .set(Rotation, { angle: -initialRotation })
      .set(PreviousRotation, { angle: -initialRotation })
      .set(BusData, {
        routeIndex,
        nextRouteIndex: (routeIndex + 1) % map.stops.length,
        edgeProgress: routeProgress,
        dwellRemaining: ridingPlacement ? 0 : settings.stopDwellSeconds,
        atStop: !ridingPlacement,
        yielding: false,
        waitReason: undefined,
        deadlockReleaseTick: -1,
        arrivalTick: -1,
        stallSinceTick: -1,
        reservationNodeId: '',
        reservationGranted: false,
        reservationApproach: 'north',
        reservationExit: 'north',
        reservationDistance: 0,
        insideJunction: false,
      });

    busEntities.push(bus);
    yield* recordCityBuildOperation(progress, 'bus-entities');
  }

  for (const rider of initialRiders) {
    const bus = busEntities[rider.busIndex];
    if (bus) {
      rider.resident.link(OnBus, bus);
    }
    yield* recordCityBuildOperation(progress, 'rider-links');
  }

  return busEntities;
}
