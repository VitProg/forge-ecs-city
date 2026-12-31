import { createWorld } from '@forge-ecs/core';
import { describe, expect, it } from 'vitest';
import { createFixedCityMap, createFixedCityMapGenerator } from '../city-map/setup/fixed-city-map';
import {
  createCityMapGenerationFeature,
  getCityMapGenerationContext,
} from './city-map-generation-feature';

const baselineHashes: Readonly<Record<string, string>> = {
  '4:4:0': '2c6eede8',
  '4:4:1': 'a58f7dbe',
  '4:4:23': '01efd665',
  '6:4:0': '7cff26f7',
  '6:4:1': '48900883',
  '6:4:23': '9c55b402',
  '4:6:0': 'ec90d2a2',
  '4:6:1': 'a35dd44f',
  '4:6:23': 'd331afab',
  '6:6:0': 'd3711151',
  '6:6:1': '531776cc',
  '6:6:23': 'f86d0e94',
  '4:8:0': '341c9d84',
  '4:8:1': 'd93f211e',
  '4:8:23': '2690bd82',
  '6:8:0': '59973fc1',
  '6:8:1': 'c09f39ab',
  '6:8:23': 'aa996a2b',
};

describe('resumable city map generation', () => {
  it('keeps all seeded public map outputs equal to the synchronous baseline', () => {
    for (const [key, expected] of Object.entries(baselineHashes)) {
      const [stopCount, citySize, seed] = key.split(':').map(Number);
      const map = createFixedCityMap(stopCount, citySize as 4 | 6 | 8, seed);
      expect(checksum(JSON.stringify(map))).toBe(expected);
    }
  });

  it.each([4, 6, 8] as const)(
    'drains a size-%s map identically with chunk limits 4, 6, and 8',
    (citySize) => {
      const baseline = createFixedCityMap(6, citySize, 23);
      const results = [4, 6, 8].map((operationLimit) =>
        drainInChunks(createFixedCityMapGenerator(6, citySize, 23), operationLimit),
      );

      for (const result of results) {
        expect(result).toEqual(baseline);
      }
    },
    20_000,
  );

  it('yields during inner graph work instead of hiding one full graph operation', () => {
    const generator = createFixedCityMapGenerator(6, 8, 23);
    const first = generator.next();
    if (first.done) {
      throw new Error('Generator returned before emitting its first operation.');
    }
    expect(first.value.phase).toBe('junction-nodes');
    expect(first.value.operationsCompleted).toBe(1);

    let sawLongGraphPhase = false;
    let yieldedCount = 1;

    for (let step = generator.next(); !step.done; step = generator.next()) {
      yieldedCount += 1;
      if (step.value.phase === 'sidewalk-node-lookup') {
        sawLongGraphPhase = true;
      }
      expect(step.value.operationsCompleted).toBe(yieldedCount);
    }

    expect(sawLongGraphPhase).toBe(true);
    expect(yieldedCount).toBeGreaterThan(1_000);
  }, 20_000);

  it('supports render-phase limits, cancel, restart, and single result consumption', () => {
    const world = createWorld();
    world.features.add(
      createCityMapGenerationFeature({ maxOperationsPerFrame: 5, now: fixedClock }),
    );
    world.initialize();
    const context = getCityMapGenerationContext(world);
    const firstRequestId = context.start({ stopCount: 4, citySize: 8, seed: 1 });

    world.systems.render(0);
    expect(context.getProgress().operationsCompleted).toBe(5);
    expect(context.getProgress().status).toBe('running');
    expect(context.cancel()).toBe(true);
    expect(context.getProgress().status).toBe('cancelled');
    expect(context.takeResult()).toBeUndefined();

    const secondRequestId = context.start({ stopCount: 6, citySize: 6, seed: 23 });
    expect(secondRequestId).toBeGreaterThan(firstRequestId);
    let frameCount = 0;
    while (context.getProgress().status === 'running') {
      world.systems.render(0);
      frameCount += 1;
      expect(context.getProgress().operationsCompleted).toBeLessThanOrEqual(frameCount * 5);
      expect(frameCount).toBeLessThan(10_000);
    }

    expect(context.getProgress().status).toBe('completed');
    const result = context.takeResult();
    expect(result).toEqual(createFixedCityMap(6, 6, 23));
    expect(context.takeResult()).toBeUndefined();
    const completedOperations = context.getProgress().operationsCompleted;
    world.systems.render(0);
    expect(context.getProgress().operationsCompleted).toBe(completedOperations);
    world.dispose();
  });

  it('keeps task state isolated between worlds', () => {
    const firstWorld = createWorld();
    const secondWorld = createWorld();
    firstWorld.features.add(
      createCityMapGenerationFeature({ maxOperationsPerFrame: 3, now: fixedClock }),
    );
    secondWorld.features.add(
      createCityMapGenerationFeature({ maxOperationsPerFrame: 7, now: fixedClock }),
    );
    firstWorld.initialize();
    secondWorld.initialize();

    const first = getCityMapGenerationContext(firstWorld);
    const second = getCityMapGenerationContext(secondWorld);
    first.start({ citySize: 4, seed: 1 });
    second.start({ citySize: 6, seed: 23 });

    firstWorld.systems.render(0);
    expect(first.getProgress().operationsCompleted).toBe(3);
    expect(second.getProgress().operationsCompleted).toBe(0);
    secondWorld.systems.render(0);
    expect(second.getProgress().operationsCompleted).toBe(7);

    firstWorld.dispose();
    secondWorld.dispose();
  });

  it('uses an optional time budget without advancing beyond operation yields', () => {
    let clock = 0;
    const world = createWorld();
    world.features.add(
      createCityMapGenerationFeature({
        maxOperationsPerFrame: 100,
        timeBudgetMs: 3,
        now: () => clock++,
      }),
    );
    world.initialize();
    const context = getCityMapGenerationContext(world);
    context.start({ stopCount: 6, citySize: 8, seed: 23 });

    world.systems.render(0);

    expect(context.getProgress().operationsCompleted).toBe(3);
    expect(context.getProgress().status).toBe('running');
    world.dispose();
  });
});

function drainInChunks(
  generator: Generator<
    {
      readonly phase: string;
      readonly operationsCompleted: number;
      readonly phaseOperationsCompleted: number;
    },
    ReturnType<typeof createFixedCityMap>,
    void
  >,
  operationLimit: number,
): ReturnType<typeof createFixedCityMap> {
  let step = generator.next();

  while (!step.done) {
    let advanced = 1;

    while (!step.done && advanced < operationLimit) {
      step = generator.next();
      advanced += 1;
    }

    expect(advanced).toBeLessThanOrEqual(operationLimit);
  }

  return step.value;
}

function checksum(value: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }

  return (hash >>> 0).toString(16).padStart(8, '0');
}

// Quota checks must not depend on the speed or load of the test machine.
function fixedClock(): number {
  return 0;
}
