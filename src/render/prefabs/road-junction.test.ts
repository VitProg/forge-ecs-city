import { describe, expect, it } from 'vitest';

import { createCityRoadJunctionVisualLayout } from '../../features/city-map/road-junction-visual-layout';
import { createFixedCityMap } from '../../features/city-map/setup/fixed-city-map';
import { outerSidewalkCornerSegments } from '../road-layout';
import { createRoadJunctionPrefab } from './road-junction';
import { createCityModelResources } from './resources';

describe('road junction prefab', () => {
  it('preserves the renderer junction fill dimensions and elevation', () => {
    const resources = createCityModelResources();
    const prefab = createRoadJunctionPrefab(resources, {
      nodeId: 'junction',
      degree: 4,
      cornerOutwardX: 0,
      cornerOutwardZ: 0,
    });
    try {
      expect(prefab.parts.surface.position.y).toBeCloseTo(-0.06);
      expect(prefab.parts.surface.scale.x).toBeCloseTo(2.6);
      expect(prefab.parts.surface.scale.y).toBeCloseTo(0.12);
      expect(prefab.parts.surface.scale.z).toBeCloseTo(2.6);
      expect(prefab.parts.outerCorners).toHaveLength(0);
    } finally {
      prefab.dispose();
      resources.dispose();
    }
  });

  it('keeps the existing outer sidewalk bevel segments inside the node prefab', () => {
    const map = createFixedCityMap(4, 4, 23);
    const junction = createCityRoadJunctionVisualLayout(map).find(
      (descriptor) => descriptor.visual.cornerOutwardX !== 0,
    );
    expect(junction).toBeDefined();
    if (!junction) {
      return;
    }
    const node = map.nodes.find((candidate) => candidate.id === junction.visual.nodeId);
    expect(node).toBeDefined();
    if (!node) {
      return;
    }

    const resources = createCityModelResources();
    const prefab = createRoadJunctionPrefab(resources, junction.visual);
    try {
      const sourceSegments = outerSidewalkCornerSegments(map).filter(
        (segment) => segment.nodeId === junction.visual.nodeId,
      );
      expect(prefab.parts.outerCorners).toHaveLength(sourceSegments.length);
      for (const [index, segment] of sourceSegments.entries()) {
        const mesh = prefab.parts.outerCorners[index];
        expect(mesh).toBeDefined();
        expect(mesh?.position.x).toBeCloseTo(segment.x - node.position.x);
        expect(mesh?.position.z).toBeCloseTo(segment.z - node.position.y);
        expect(mesh?.position.y).toBeCloseTo(0.02);
        expect(mesh?.scale.x).toBeCloseTo(segment.length);
        expect(mesh?.scale.y).toBeCloseTo(0.12);
        expect(mesh?.scale.z).toBeCloseTo(0.5);
        expect(mesh?.rotation.y).toBeCloseTo(segment.rotationY);
      }
    } finally {
      prefab.dispose();
      resources.dispose();
    }
  });
});
