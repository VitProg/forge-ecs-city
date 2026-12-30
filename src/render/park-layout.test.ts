import { describe, expect, it } from 'vitest';

import { createParkLayout } from './park-layout';

describe('park layout', () => {
  it.each([
    { width: 4, depth: 4, treeCount: 4 },
    { width: 12, depth: 4, treeCount: 8 },
    { width: 4, depth: 12, treeCount: 8 },
    { width: 12, depth: 12, treeCount: 12 },
  ])(
    'builds paths, $treeCount trees, and exactly two benches inside $width × $depth',
    ({ width, depth, treeCount }) => {
      const park = createParkLayout(width, depth);

      expect(park.lawnInset).toBeGreaterThanOrEqual(0.5);
      expect(park.paths.length).toBeGreaterThanOrEqual(2);
      expect(park.trees).toHaveLength(treeCount);
      expect(park.benches).toHaveLength(2);
      for (const point of [...park.trees, ...park.benches]) {
        expect(Math.abs(point.x)).toBeLessThan(width / 2 - park.lawnInset);
        expect(Math.abs(point.z)).toBeLessThan(depth / 2 - park.lawnInset);
      }
    },
  );
});
