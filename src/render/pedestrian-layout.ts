export const PEDESTRIAN_CLOTHING_COLORS = [
  0x26343b, 0x3b3038, 0x344039, 0x35384a, 0x46382f, 0x29403e,
] as const;

/** Converts the shared crowd radius into a stable renderer body half-width. */
export function pedestrianBodyScale(crowdRadius: number | undefined): number {
  if (crowdRadius === undefined || !Number.isFinite(crowdRadius)) {
    return 0.2;
  }
  return Math.min(0.22, Math.max(0.18, crowdRadius));
}

/** Selects clothing deterministically from the map seed and entity id. */
export function pedestrianClothingColor(seed: number, entityId: number): number {
  let hash = (seed ^ Math.imul(entityId, 0x9e3779b1)) >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d) >>> 0;
  hash ^= hash >>> 15;
  return PEDESTRIAN_CLOTHING_COLORS[hash % PEDESTRIAN_CLOTHING_COLORS.length] ?? 0x26343b;
}
