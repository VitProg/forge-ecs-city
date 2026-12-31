import { describe, expect, it } from 'vitest';
import type { CrosswalkRecord } from '../../../shared/contracts';
import { distanceToCrosswalk, vehicleOverlapsCrosswalk } from './crosswalk-geometry';

const crossing: CrosswalkRecord = {
  id: 'north-zebra',
  junctionNodeId: 'junction',
  from: { x: -1.6, y: 1.6 },
  to: { x: 1.6, y: 1.6 },
  width: 0.9,
  orientation: 'horizontal',
};

describe('finite crosswalk conflicts', () => {
  it('lets eastbound traffic pass a northern crossing that its lane never intersects', () => {
    expect(
      distanceToCrosswalk(
        [
          { x: -4, y: -0.56 },
          { x: 4, y: -0.56 },
        ],
        crossing,
      ),
    ).toBeUndefined();
  });

  it('finds the start of the actual crossing band on an intersecting lane', () => {
    expect(
      distanceToCrosswalk(
        [
          { x: -0.56, y: -4 },
          { x: -0.56, y: 4 },
        ],
        crossing,
      ),
    ).toBeCloseTo(5.15);
  });

  it('recognizes a turning route that really crosses the zebra', () => {
    expect(
      distanceToCrosswalk(
        [
          { x: -4, y: 0.56 },
          { x: -1.8, y: 0.56 },
          { x: -0.56, y: 1 },
          { x: -0.56, y: 4 },
        ],
        crossing,
      ),
    ).toBeDefined();
  });

  it('does not block a turn away from the pedestrian route', () => {
    expect(
      distanceToCrosswalk(
        [
          { x: -4, y: 0.56 },
          { x: -1.8, y: 0.56 },
          { x: -0.56, y: -1 },
          { x: -0.56, y: -4 },
        ],
        crossing,
      ),
    ).toBeUndefined();
  });

  it('holds pedestrian entry while the body occupies the stripe and releases after rear clearance', () => {
    const direction = { x: 0, y: 1 };
    expect(vehicleOverlapsCrosswalk({ x: -0.56, y: 0 }, direction, 0.8, crossing)).toBe(false);
    expect(vehicleOverlapsCrosswalk({ x: -0.56, y: 0.5 }, direction, 0.8, crossing)).toBe(true);
    expect(vehicleOverlapsCrosswalk({ x: -0.56, y: 3 }, direction, 0.8, crossing)).toBe(false);
  });
});
