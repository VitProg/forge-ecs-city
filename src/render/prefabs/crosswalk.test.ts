import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../../features/city-map/setup/fixed-city-map';
import { createCityCrosswalkVisualLayout } from '../../features/city-map/crosswalk-visual-layout';
import {
  crosswalkStripeCount,
  crosswalkStripeRotation,
  ROAD_MARKING_LAYOUT,
} from '../road-markings';
import { createCrosswalkPrefab } from './crosswalk';
import { createCityModelResources } from './resources';

describe('crosswalk prefab', () => {
  it('preserves stripe count, spacing, dimensions, and world transforms', () => {
    const map = createFixedCityMap(4, 4, 23);
    const descriptor = createCityCrosswalkVisualLayout(map)[0];
    expect(descriptor).toBeDefined();
    if (!descriptor) {
      return;
    }

    const resources = createCityModelResources();
    const prefab = createCrosswalkPrefab(resources, descriptor.visual);
    try {
      const { stripes } = prefab.parts;
      const count = crosswalkStripeCount(descriptor.visual.crossingLength);
      const expectedStripeLength = Math.min(
        ROAD_MARKING_LAYOUT.crosswalkStripeLength,
        descriptor.visual.width,
      );
      expect(stripes).toHaveLength(count);

      stripes.forEach((stripe, index) => {
        const distanceAlongCrossing =
          ((index + 1) * descriptor.visual.crossingLength) / (count + 1);
        expect(stripe.position.x).toBeCloseTo(descriptor.visual.directionX * distanceAlongCrossing);
        expect(stripe.position.z).toBeCloseTo(descriptor.visual.directionZ * distanceAlongCrossing);
        expect(stripe.position.y).toBeCloseTo(0.04);
        expect(stripe.scale.x).toBeCloseTo(expectedStripeLength);
        expect(stripe.scale.y).toBeCloseTo(0.035);
        expect(stripe.scale.z).toBeCloseTo(ROAD_MARKING_LAYOUT.crosswalkStripeThickness);
        expect(stripe.rotation.y).toBeCloseTo(
          crosswalkStripeRotation(descriptor.visual.orientation),
        );
      });
    } finally {
      prefab.dispose();
      resources.dispose();
    }
  });
});
