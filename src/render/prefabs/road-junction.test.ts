import { describe, expect, it } from 'vitest';

import { createRoadJunctionPrefab } from './road-junction';
import { createCityModelResources } from './resources';

describe('road junction prefab', () => {
  it('preserves the renderer junction fill dimensions and elevation', () => {
    const resources = createCityModelResources();
    const prefab = createRoadJunctionPrefab(resources);
    try {
      expect(prefab.parts.surface.position.y).toBeCloseTo(-0.06);
      expect(prefab.parts.surface.scale.x).toBeCloseTo(2.6);
      expect(prefab.parts.surface.scale.y).toBeCloseTo(0.12);
      expect(prefab.parts.surface.scale.z).toBeCloseTo(2.6);
    } finally {
      prefab.dispose();
      resources.dispose();
    }
  });
});
