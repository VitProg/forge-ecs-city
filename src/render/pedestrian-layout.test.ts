import { describe, expect, it } from 'vitest';

import {
  PEDESTRIAN_CLOTHING_COLORS,
  pedestrianBodyScale,
  pedestrianClothingColor,
} from './pedestrian-layout';

describe('pedestrian appearance layout', () => {
  it('uses the crowd radius within the intended narrow width range', () => {
    expect(pedestrianBodyScale(0.18)).toBe(0.18);
    expect(pedestrianBodyScale(0.2)).toBe(0.2);
    expect(pedestrianBodyScale(0.22)).toBe(0.22);
    expect(pedestrianBodyScale(0.4)).toBe(0.22);
    expect(pedestrianBodyScale(undefined)).toBe(0.2);
  });

  it('keeps clothing colors stable for a seed and entity id', () => {
    const first = pedestrianClothingColor(23, 1001);
    expect(pedestrianClothingColor(23, 1001)).toBe(first);
    expect(PEDESTRIAN_CLOTHING_COLORS).toContain(first);
    expect(PEDESTRIAN_CLOTHING_COLORS).toHaveLength(6);
  });
});
