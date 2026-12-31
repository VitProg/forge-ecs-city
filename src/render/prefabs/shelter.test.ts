import { describe, expect, it } from 'vitest';

import { STOP_SHELTER_LAYOUT } from '../stop-layout';
import { createShelterPrefab } from './shelter';
import { createCityModelResources } from './resources';

describe('shelter prefab', () => {
  it('owns the hidden four-sided platform selection outline', () => {
    const resources = createCityModelResources();
    const prefab = createShelterPrefab(resources);
    try {
      const { selectionOutline } = prefab.parts;
      const halfLength = STOP_SHELTER_LAYOUT.platformLength / 2 + 0.12;
      const halfDepth = STOP_SHELTER_LAYOUT.platformDepth / 2 + 0.12;
      expect(selectionOutline).toHaveLength(4);
      expect(selectionOutline.every((mesh) => !mesh.visible)).toBe(true);
      expect(selectionOutline[0].position.z).toBeCloseTo(
        STOP_SHELTER_LAYOUT.platformOutwardOffset - halfDepth,
      );
      expect(selectionOutline[1].position.z).toBeCloseTo(
        STOP_SHELTER_LAYOUT.platformOutwardOffset + halfDepth,
      );
      expect(selectionOutline[0].position.y).toBeCloseTo(0.185);
      expect(selectionOutline[0].scale.x).toBeCloseTo(halfLength * 2);
      expect(selectionOutline[0].scale.y).toBeCloseTo(0.025);
      expect(selectionOutline[0].scale.z).toBeCloseTo(0.055);
      expect(selectionOutline[2].scale.x).toBeCloseTo(0.055);
      expect(selectionOutline[2].scale.z).toBeCloseTo(halfDepth * 2);
    } finally {
      prefab.dispose();
      resources.dispose();
    }
  });
});
