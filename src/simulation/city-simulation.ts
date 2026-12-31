import { normalizeConfig, type RuntimeConfig } from '../app/config';
import { createCityRuntime } from './runtime/create-city-runtime';
import type { SimulationContext } from '../features/contracts/context';
import type { FeatureDef, World } from '@forge-ecs/core';
import type {
  CityMap,
  CityRenderFrame,
  CitySimulation,
  CitySimulationConfig,
} from '../shared/contracts';
import { createFixedCityMap } from '../features/city-map/setup/fixed-city-map';
import type { GenerationWorkProgress } from '../features/generation/generation-task-controller';
import { readCityRenderFrame, readPickableActors } from './projections/city-render-projections';
import {
  createCityBuildProgressState as createBuildProgressState,
  drainGenerationGenerator as drainRuntimeGenerator,
} from '../features/generation/city-build-progress';

function drainCitySimulationGenerator(
  generator: Generator<GenerationWorkProgress, CitySimulation, void>,
): CitySimulation {
  return drainRuntimeGenerator(generator);
}

/** Creates a seeded headless city simulation by draining the shared staged builder. */
export function createCitySimulation(
  config: CitySimulationConfig = {},
  mapOverride?: CityMap,
  presentationFeature?: FeatureDef,
): CitySimulation {
  return drainCitySimulationGenerator(
    createCitySimulationGenerator(config, mapOverride, presentationFeature),
  );
}

/** Builds a simulation in resumable entity and derived-state stages. */
export function* createCitySimulationGenerator(
  config: CitySimulationConfig = {},
  mapOverride?: CityMap,
  presentationFeature?: FeatureDef,
): Generator<GenerationWorkProgress, CitySimulation, void> {
  let runtime = normalizeConfig(config);
  let map = resolveSimulationMap(runtime, mapOverride);
  let disposed = false;
  let accumulator = 0;
  let world!: World;
  let context!: SimulationContext;
  let cachedFrame: CityRenderFrame | undefined;
  let cachedSelection = '';
  let cachedEntityRecordsIncluded = true;
  const generationProgress = createBuildProgressState();
  const ecsWorldListeners = new Set<(activeWorld: World | undefined) => void>();
  const notifyEcsWorldChanged = (activeWorld: World | undefined): void => {
    for (const listener of [...ecsWorldListeners]) {
      listener(activeWorld);
    }
  };

  const replaceRuntime = (settings: RuntimeConfig, mapOverride?: CityMap): void => {
    const nextMap = resolveSimulationMap(settings, mapOverride);
    const created = drainRuntimeGenerator(
      createCityRuntime(settings, nextMap, createBuildProgressState(), presentationFeature),
    );

    const previousWorld = world;
    const previousContext = context;
    runtime = settings;
    map = nextMap;
    accumulator = 0;
    world = created.world;
    context = created.context;

    try {
      notifyEcsWorldChanged(world);
    } finally {
      previousContext.travelAI.dispose();
      previousContext.spatial.dispose();
      previousContext.pedestrianCrowd.dispose();
      previousWorld.dispose();
    }
  };

  const initial = yield* createCityRuntime(runtime, map, generationProgress, presentationFeature);
  world = initial.world;
  context = initial.context;

  const api: CitySimulation = {
    get map() {
      return map;
    },
    onEcsWorldChanged(listener) {
      ensureActive();
      ecsWorldListeners.add(listener);
      try {
        listener(world);
      } catch (error) {
        ecsWorldListeners.delete(listener);
        throw error;
      }
      return () => ecsWorldListeners.delete(listener);
    },
    advance(realDeltaSeconds, timeScale = 1) {
      ensureActive();
      assertFiniteNonNegative(realDeltaSeconds, 'realDeltaSeconds');
      assertFiniteNonNegative(timeScale, 'timeScale');
      accumulator += realDeltaSeconds * timeScale;
      let steps = 0;
      const maxSteps = 240;

      while (accumulator >= runtime.fixedStepSeconds && steps < maxSteps) {
        api.step();
        accumulator -= runtime.fixedStepSeconds;
        steps++;
      }

      if (steps === maxSteps && accumulator > runtime.fixedStepSeconds * 240) {
        accumulator = runtime.fixedStepSeconds * 240;
      }

      return steps;
    },
    step() {
      ensureActive();
      world.update(runtime.fixedStepSeconds);
    },
    reset(partialConfig = {}, mapOverride) {
      ensureActive();
      replaceRuntime(normalizeConfig({ ...runtime, ...partialConfig }), mapOverride);
    },
    readFrame(options = {}) {
      ensureActive();
      const includeEntityRecords = options.includeEntityRecords !== false;
      const alpha = Math.max(0, Math.min(1, accumulator / runtime.fixedStepSeconds));
      world.render(alpha);
      const selection = context.selectedEntity
        ? context.selectedEntity.kind + ':' + context.selectedEntity.id
        : '';
      if (
        cachedFrame &&
        cachedFrame.map === map &&
        cachedFrame.stats.tick === context.tick &&
        cachedSelection === selection &&
        cachedEntityRecordsIncluded === includeEntityRecords
      ) {
        return { ...cachedFrame, alpha };
      }
      cachedFrame = readCityRenderFrame(world, context, map, alpha, includeEntityRecords);
      cachedSelection = selection;
      cachedEntityRecordsIncluded = includeEntityRecords;
      return cachedFrame;
    },
    readPickableActors(alpha) {
      ensureActive();
      if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
        throw new RangeError('alpha must be a finite value between 0 and 1.');
      }
      return readPickableActors(world, alpha);
    },
    selectEntity(kind, id) {
      ensureActive();

      if (kind === undefined || id === undefined) {
        context.selectedEntity = undefined;
        return;
      }

      const selectedEntities =
        kind === 'resident'
          ? context.residentEntities
          : kind === 'bus'
            ? context.busEntities
            : kind === 'car'
              ? context.carEntities
              : context.stopEntities;
      const selected = selectedEntities.find((entity) => entity.id === id && entity.isAlive);

      if (!selected) {
        throw new RangeError(`Cannot select missing ${kind} entity ${id}`);
      }

      context.selectedEntity = { kind, id };
    },
    dispose() {
      if (!disposed) {
        disposed = true;
        try {
          notifyEcsWorldChanged(undefined);
        } finally {
          ecsWorldListeners.clear();
          context.travelAI.dispose();
          context.spatial.dispose();
          context.pedestrianCrowd.dispose();
          world.dispose();
        }
      }
    },
  };

  function ensureActive(): void {
    if (disposed) {
      throw new Error('City simulation is disposed');
    }
  }

  return api;
}

/** Validates a finite non-negative simulation input. */
function assertFiniteNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative`);
  }
}

/** Uses a supplied generated map after validating its config-dependent shape. */
function resolveSimulationMap(settings: RuntimeConfig, mapOverride?: CityMap): CityMap {
  if (!mapOverride) {
    return createFixedCityMap(settings.stopCount, settings.citySize, settings.seed);
  }

  if (mapOverride.citySize !== settings.citySize) {
    throw new RangeError('City map size does not match the normalized simulation config.');
  }

  if (mapOverride.stops.length !== settings.stopCount) {
    throw new RangeError('City map stop count does not match the normalized simulation config.');
  }

  if (mapOverride.seed !== undefined && mapOverride.seed !== settings.seed) {
    throw new RangeError('City map seed does not match the normalized simulation config.');
  }

  return mapOverride;
}

/** Computes distance between two planar positions. */
