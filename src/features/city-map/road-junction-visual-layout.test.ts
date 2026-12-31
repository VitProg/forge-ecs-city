import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../../simulation/city-map';
import { roadJunctions } from '../../render/road-layout';
import { createCityRoadJunctionVisualLayout } from './road-junction-visual-layout';

describe('City road junction visual layout', () => {
  it('creates one fill descriptor for each existing road node junction', () => {
    const map = createFixedCityMap(4, 4, 23);
    const junctions = roadJunctions(map);
    const descriptors = createCityRoadJunctionVisualLayout(map);

    expect(descriptors).toHaveLength(junctions.length);
    for (const junction of junctions) {
      expect(
        descriptors.filter((descriptor) => descriptor.visual.nodeId === junction.node.id),
      ).toEqual([{ visual: { nodeId: junction.node.id, degree: junction.degree } }]);
      expect(map.nodes.some((node) => node.id === junction.node.id)).toBe(true);
    }
  });
});
