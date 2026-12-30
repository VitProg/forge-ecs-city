import { describe, expect, it } from 'vitest';

import {
  crosswalkStripeCount,
  crosswalkStripeRotation,
  laneMarkLength,
  ROAD_MARKING_LAYOUT,
} from './road-markings';

describe('road marking layout', () => {
  it('keeps lane markings outside the junction and zebra clearance', () => {
    expect(laneMarkLength(8)).toBeCloseTo(3.7, 8);
    expect(ROAD_MARKING_LAYOUT.laneJunctionTrim).toBeGreaterThan(
      1.6 + ROAD_MARKING_LAYOUT.crosswalkStripeLength / 2,
    );
  });

  it('orients short zebra bars across pedestrian travel', () => {
    expect(crosswalkStripeRotation('horizontal')).toBeCloseTo(Math.PI / 2, 8);
    expect(crosswalkStripeRotation('vertical')).toBe(0);
    expect(ROAD_MARKING_LAYOUT.crosswalkStripeLength).toBeLessThan(1);
    expect(ROAD_MARKING_LAYOUT.crosswalkStripeThickness).toBeGreaterThanOrEqual(0.12);
    expect(ROAD_MARKING_LAYOUT.crosswalkStripeThickness).toBeLessThanOrEqual(0.2);
    expect(crosswalkStripeCount(3.2)).toBe(7);
  });
});
