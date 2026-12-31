import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../../simulation/city-map';
import { createCityParkVisualLayout } from './park-visual-layout';

describe('City park visual layout', () => {
  it('creates exactly one centered visual descriptor for each visible park block', () => {
    const map = createFixedCityMap(4, 4, 23);
    const descriptors = createCityParkVisualLayout(map);
    const mergedSourceIds = new Set(map.blocks.flatMap((block) => block.mergedFrom ?? []));
    const visibleParks = map.blocks.filter((block) => {
      return block.kind === 'park' && (block.mergedFrom?.length || !mergedSourceIds.has(block.id));
    });

    expect(descriptors).toHaveLength(visibleParks.length);
    for (const descriptor of descriptors) {
      const block = visibleParks.find((candidate) => candidate.id === descriptor.visual.blockId);
      expect(block).toBeDefined();
      expect(descriptor.position).toEqual(block?.center);
      expect(descriptor.rotationY).toBe(block?.rotationY);
      expect(descriptor.visual.width).toBe(block?.footprint.width);
      expect(descriptor.visual.depth).toBe(block?.footprint.depth);
    }
  });
});
