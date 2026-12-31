import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../../simulation/city-map';
import { crosswalkStripeCount, crosswalkStripeRotation } from '../../render/road-markings';
import { createCityCrosswalkVisualLayout } from './crosswalk-visual-layout';

describe('City crosswalk visual layout', () => {
  it('creates one stripe-group entity descriptor per non-degenerate crossing', () => {
    const map = createFixedCityMap(4, 4, 23);
    const descriptors = createCityCrosswalkVisualLayout(map);
    const crossings = map.crosswalks.filter((crosswalk) => {
      return Math.hypot(crosswalk.to.x - crosswalk.from.x, crosswalk.to.y - crosswalk.from.y) > 0;
    });

    expect(descriptors).toHaveLength(crossings.length);
    for (const descriptor of descriptors) {
      const crossing = crossings.find(
        (candidate) => candidate.id === descriptor.visual.crosswalkId,
      );
      expect(crossing).toBeDefined();
      if (!crossing) {
        continue;
      }
      const crossingLength = Math.hypot(
        crossing.to.x - crossing.from.x,
        crossing.to.y - crossing.from.y,
      );
      expect(descriptor.position).toEqual(crossing.from);
      expect(descriptor.visual.crossingLength).toBeCloseTo(crossingLength);
      expect(descriptor.visual.directionX).toBeCloseTo(
        (crossing.to.x - crossing.from.x) / crossingLength,
      );
      expect(descriptor.visual.directionZ).toBeCloseTo(
        (crossing.to.y - crossing.from.y) / crossingLength,
      );
      expect(crosswalkStripeCount(descriptor.visual.crossingLength)).toBe(
        crosswalkStripeCount(crossingLength),
      );
      expect(crosswalkStripeRotation(descriptor.visual.orientation)).toBe(
        crosswalkStripeRotation(crossing.orientation),
      );
    }
  });
});
