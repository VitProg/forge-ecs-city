import { createFeature, createSystem, resource } from '@forge-ecs/core';
import type { World } from '@forge-ecs/core';
import type { CityMap } from '../../shared/contracts';
import { createFixedCityMapGenerator } from '../../simulation/city-map';
import type { CityMapGenerationProgress } from '../../simulation/city-map';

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

  if (!Number.isSafeInteger(maxOperationsPerFrame) || maxOperationsPerFrame < 1) {
    throw new RangeError('maxOperationsPerFrame must be a positive safe integer.');
  }

  if (timeBudgetMs !== undefined && (!Number.isFinite(timeBudgetMs) || timeBudgetMs <= 0)) {
    throw new RangeError('timeBudgetMs must be a positive finite number.');
  }

  if (typeof now !== 'function') {
    throw new TypeError('now must be a function.');
  }

  let iterator: Generator<CityMapGenerationProgress, CityMap, void> | undefined;
  let request: Required<CityMapGenerationRequest> | undefined;
  let result: CityMap | undefined;
  let status: CityMapGenerationSnapshot['status'] = 'idle';
  let requestId = 0;
  let phase: string | undefined;
  let phaseOperationsCompleted = 0;
  let operationsCompleted = 0;
  let error: string | undefined;
  let advancing = false;

  const snapshot = (): CityMapGenerationSnapshot => ({
    status,
    requestId,
    ...(request === undefined ? {} : { request: { ...request } }),
    ...(phase === undefined ? {} : { phase }),
    operationsCompleted,
    phaseOperationsCompleted,
    ...(error === undefined ? {} : { error }),
  });

  return {
    start(nextRequest = {}): number {
      if (advancing) {
        throw new Error('Cannot start a generation while advance is running.');
      }

      requestId += 1;
      request = {
        stopCount: nextRequest.stopCount ?? 6,
        citySize: nextRequest.citySize ?? 4,
        seed: nextRequest.seed ?? 23,
      };
      iterator = createFixedCityMapGenerator(request.stopCount, request.citySize, request.seed);
      result = undefined;
      status = 'running';
      phase = 'setup';
      phaseOperationsCompleted = 0;
      operationsCompleted = 0;
      error = undefined;

      return requestId;
    },

    cancel(): boolean {
      if (status !== 'running') {
        return false;
      }

      iterator = undefined;
      result = undefined;
      status = 'cancelled';
      phase = undefined;
      phaseOperationsCompleted = 0;
      requestId += 1;

      return true;
    },

    advance(): CityMapGenerationSnapshot {
      if (status !== 'running' || !iterator) {
        return snapshot();
      }

      if (advancing) {
        throw new Error('Generation advance is not reentrant.');
      }

      advancing = true;
      let advanced = 0;

      try {
        const startedAt = now();
        while (advanced < maxOperationsPerFrame && iterator && status === 'running') {
          const next = iterator.next();

          if (next.done) {
            result = next.value;
            iterator = undefined;
            status = 'completed';
            phase = 'complete';
            phaseOperationsCompleted = 1;
            return snapshot();
          }

          advanced += 1;
          phase = next.value.phase;
          operationsCompleted = next.value.operationsCompleted;
          phaseOperationsCompleted = next.value.phaseOperationsCompleted;

          if (timeBudgetMs !== undefined && advanced > 0 && now() - startedAt >= timeBudgetMs) {
            break;
          }
        }
      } catch (caught) {
        iterator = undefined;
        result = undefined;
        status = 'failed';
        phase = undefined;
        phaseOperationsCompleted = 0;
        error = caught instanceof Error ? caught.message : String(caught);
      } finally {
        advancing = false;
      }

      return snapshot();
    },

    getProgress(): CityMapGenerationSnapshot {
      return snapshot();
    },

    takeResult(): CityMap | undefined {
      if (status !== 'completed' || !result) {
        return undefined;
      }

      const completed = result;
      result = undefined;
      return completed;
    },
  };
}
