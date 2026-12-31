import { createFeature, createSystem, resource } from '@forge-ecs/core';
import type { World } from '@forge-ecs/core';
import type { CityMap } from '../../shared/contracts';
import { createFixedCityMapGenerator } from '../city-map/setup/fixed-city-map';
import { createGenerationTaskController } from './generation-task-controller';

/** Input parameters for one restartable map generation request. */
export interface CityMapGenerationRequest {
  readonly stopCount?: number;
  readonly citySize?: 4 | 6 | 8;
  readonly seed?: number;
}

/** Per-frame limits for the render-phase generation system. */
export interface CityMapGenerationFeatureOptions {
  readonly maxOperationsPerFrame?: number;
  readonly timeBudgetMs?: number;
  readonly order?: number;
  readonly now?: () => number;
}

/** Observable generation state without exposing the live iterator. */
export interface CityMapGenerationSnapshot {
  readonly status: 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
  readonly requestId: number;
  readonly request?: Required<CityMapGenerationRequest>;
  readonly phase?: string;
  readonly operationsCompleted: number;
  readonly phaseOperationsCompleted: number;
  readonly error?: string;
}

/** Per-world control surface for a single map generation task. */
export interface CityMapGenerationContext {
  start(request?: CityMapGenerationRequest): number;
  cancel(): boolean;
  advance(): CityMapGenerationSnapshot;
  getProgress(): CityMapGenerationSnapshot;
  takeResult(): CityMap | undefined;
}

/** Resource key for the generation context owned by each City world. */
export const CityMapGenerationContextResource = resource<CityMapGenerationContext>({
  name: 'city-map-generation.context',
});

/** Gets this world’s generation context after the feature has initialized. */
export function getCityMapGenerationContext(world: World): CityMapGenerationContext {
  return world.getResource(CityMapGenerationContextResource);
}

/** Registers per-world map generation state and a pause-independent render system. */
export function createCityMapGenerationFeature(options: CityMapGenerationFeatureOptions = {}) {
  const maxOperationsPerFrame = options.maxOperationsPerFrame ?? 4096;
  const timeBudgetMs = options.timeBudgetMs ?? 2;
  const order = options.order ?? 0;
  const now = options.now ?? (() => performance.now());

  if (!Number.isSafeInteger(maxOperationsPerFrame) || maxOperationsPerFrame < 1) {
    throw new RangeError('maxOperationsPerFrame must be a positive safe integer.');
  }

  if (timeBudgetMs !== undefined && (!Number.isFinite(timeBudgetMs) || timeBudgetMs <= 0)) {
    throw new RangeError('timeBudgetMs must be a positive finite number.');
  }

  if (!Number.isFinite(order)) {
    throw new RangeError('Generation system order must be finite.');
  }

  return createFeature({
    registerServices(world): void {
      world.setResource(
        CityMapGenerationContextResource,
        createCityMapGenerationContext({ maxOperationsPerFrame, timeBudgetMs, now }),
      );
    },

    registerSystems(world): void {
      world.systems.addRender(
        createSystem({
          update(_dt: number, ecs: World): void {
            getCityMapGenerationContext(ecs).advance();
          },
          destroy(ecs: World): void {
            const context = ecs.tryGetResource(CityMapGenerationContextResource);
            context?.cancel();
            ecs.deleteResource(CityMapGenerationContextResource);
          },
        }),
        order,
      );
    },
  });
}

export interface CityMapGenerationContextOptions {
  readonly maxOperationsPerFrame: number;
  readonly timeBudgetMs?: number;
  readonly now: () => number;
}

/** Creates the mutable generation task state used by one ECS world. */
export function createCityMapGenerationContext(
  options: CityMapGenerationContextOptions,
): CityMapGenerationContext {
  const maxOperationsPerFrame = options.maxOperationsPerFrame;
  const timeBudgetMs = options.timeBudgetMs;
  const now = options.now;
  const taskController = createGenerationTaskController<CityMap>({
    maxOperationsPerAdvance: maxOperationsPerFrame,
    ...(timeBudgetMs === undefined ? {} : { timeBudgetMs }),
    now,
  });
  let request: Required<CityMapGenerationRequest> | undefined;

  const snapshot = (): CityMapGenerationSnapshot => {
    const progress = taskController.getProgress();
    return {
      ...progress,
      ...(progress.phase === undefined && progress.status === 'running' ? { phase: 'setup' } : {}),
      ...(request === undefined ? {} : { request: { ...request } }),
    };
  };

  return {
    start(nextRequest = {}): number {
      request = {
        stopCount: nextRequest.stopCount ?? 6,
        citySize: nextRequest.citySize ?? 4,
        seed: nextRequest.seed ?? 23,
      };
      return taskController.start(
        createFixedCityMapGenerator(request.stopCount, request.citySize, request.seed),
      );
    },

    cancel(): boolean {
      return taskController.cancel();
    },

    advance(): CityMapGenerationSnapshot {
      return {
        ...taskController.advance(),
        ...(request === undefined ? {} : { request: { ...request } }),
      };
    },

    getProgress(): CityMapGenerationSnapshot {
      return snapshot();
    },

    takeResult(): CityMap | undefined {
      return taskController.takeResult();
    },
  };
}
