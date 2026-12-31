import type { SimulationContext } from '../contracts/context';

/** Creates a seeded xorshift random generator for deterministic initial placement. */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;

  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

/** Derives stable per-entity speed variation without consuming simulation RNG state. */
export function seededSpeedMultiplier(
  seed: number,
  spawnIndex: number,
  kindSalt: number,
  minimum: number,
  maximum: number,
): number {
  let value = (seed ^ Math.imul(spawnIndex + 1, 0x9e3779b1) ^ kindSalt) >>> 0;
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d) >>> 0;
  value ^= value >>> 15;
  value = Math.imul(value, 0x846ca68b) >>> 0;
  value ^= value >>> 16;
  return minimum + ((value >>> 0) / 0x100000000) * (maximum - minimum);
}

/** Advances one world's deterministic random stream. */
export function nextRandom(context: SimulationContext): number {
  context.randomState ^= context.randomState << 13;
  context.randomState ^= context.randomState >>> 17;
  context.randomState ^= context.randomState << 5;
  return (context.randomState >>> 0) / 0x100000000;
}
