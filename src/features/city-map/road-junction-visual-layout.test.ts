import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../../simulation/city-map';
import { outerSidewalkCornerSegments, roadJunctions } from '../../render/road-layout';
import { createCityRoadJunctionVisualLayout } from './road-junction-visual-layout';

describe('City road junction visual layout', () => {
  it('creates one fill descriptor for each existing road node junction', () => {
    const map = createFixedCityMap(4, 4, 23);
    const junctions = roadJunctions(map);
    const cornerSegments = outerSidewalkCornerSegments(map);
    const descriptors = createCityRoadJunctionVisualLayout(map);

    expect(descriptors).toHaveLength(junctions.length);
    for (const junction of junctions) {
      const descriptor = descriptors.find((item) => item.visual.nodeId === junction.node.id);
      expect(descriptor?.visual.degree).toBe(junction.degree);
      expect(descriptor?.visual.cornerOutwardX).toBeGreaterThanOrEqual(-1);
      expect(descriptor?.visual.cornerOutwardX).toBeLessThanOrEqual(1);
      expect(descriptor?.visual.cornerOutwardZ).toBeGreaterThanOrEqual(-1);
      expect(descriptor?.visual.cornerOutwardZ).toBeLessThanOrEqual(1);
      const corner = cornerSegments.find((segment) => segment.nodeId === junction.node.id);
      expect(descriptor?.visual.cornerOutwardX).toBe(corner?.outwardX ?? 0);
      expect(descriptor?.visual.cornerOutwardZ).toBe(corner?.outwardZ ?? 0);
      expect(map.nodes.some((node) => node.id === junction.node.id)).toBe(true);
    }
  });
});
