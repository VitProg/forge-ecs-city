import { describe, expect, it } from 'vitest';

import { createGroundPrefab } from './ground';
import { createCityModelResources } from './resources';

describe('ground prefab', () => {
  it('preserves the renderer ground thickness and elevation', () => {
    const resources = createCityModelResources();
    const prefab = createGroundPrefab(resources, { width: 40, depth: 34 });
    try {
      expect(prefab.parts.surface.position.y).toBeCloseTo(-0.3);
      expect(prefab.parts.surface.scale.x).toBeCloseTo(40);
      expect(prefab.parts.surface.scale.y).toBeCloseTo(0.35);
      expect(prefab.parts.surface.scale.z).toBeCloseTo(34);
    } finally {
      prefab.dispose();
      resources.dispose();
    }
  });
});
