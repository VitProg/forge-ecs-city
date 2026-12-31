import { describe, expect, it } from 'vitest';

import { createCityEntranceVisualLayout } from '../../features/city-map/entrance-visual-layout';
import { createFixedCityMap } from '../../features/city-map/setup/fixed-city-map';
import { createEntrancePrefab } from './entrance';
import { createCityModelResources } from './resources';

describe('entrance prefab', () => {
  it('groups both original path meshes and only adds markers for park entrances', () => {
    const map = createFixedCityMap(4, 4, 23);
    const descriptors = createCityEntranceVisualLayout(map);
    const parkEntrance = descriptors.find((descriptor) => descriptor.visual.blockKind === 'park');
    const buildingEntrance = descriptors.find(
      (descriptor) => descriptor.visual.blockKind !== 'park',
    );
    expect(parkEntrance).toBeDefined();
    expect(buildingEntrance).toBeDefined();
    if (!parkEntrance || !buildingEntrance) {
      return;
    }

    const resources = createCityModelResources();
    const parkPrefab = createEntrancePrefab(resources, parkEntrance.visual);
    const buildingPrefab = createEntrancePrefab(resources, buildingEntrance.visual);
    try {
      expect(parkPrefab.parts.accessPath.scale.x).toBeCloseTo(parkEntrance.visual.accessPathLength);
      expect(parkPrefab.parts.accessPath.scale.y).toBeCloseTo(0.1);
      expect(parkPrefab.parts.accessPath.scale.z).toBeCloseTo(0.48);
      expect(parkPrefab.parts.blockPath.scale.x).toBeCloseTo(parkEntrance.visual.blockPathLength);
      expect(parkPrefab.parts.blockPath.scale.y).toBeCloseTo(0.08);
      expect(parkPrefab.parts.blockPath.scale.z).toBeCloseTo(0.42);
      expect(parkPrefab.parts.parkMarker).toBeDefined();
      expect(parkPrefab.parts.parkMarker?.position.y).toBeCloseTo(0.145);
      expect(buildingPrefab.parts.parkMarker).toBeUndefined();
    } finally {
      parkPrefab.dispose();
      buildingPrefab.dispose();
      resources.dispose();
    }
  });
});
