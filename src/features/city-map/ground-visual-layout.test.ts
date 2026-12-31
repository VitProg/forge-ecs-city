import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../../simulation/city-map';
import { createCityGroundVisualLayout } from './ground-visual-layout';

describe('City ground visual layout', () => {
  it('creates one centered plane with the renderer bounds padding', () => {
    const map = createFixedCityMap(4, 4, 23);
    const descriptor = createCityGroundVisualLayout(map);

    expect(descriptor.position).toEqual({
      x: (map.bounds.minX + map.bounds.maxX) / 2,
      y: (map.bounds.minY + map.bounds.maxY) / 2,
    });
    expect(descriptor.visual.width).toBe(map.bounds.maxX - map.bounds.minX + 8);
    expect(descriptor.visual.depth).toBe(map.bounds.maxY - map.bounds.minY + 8);
  });
});
