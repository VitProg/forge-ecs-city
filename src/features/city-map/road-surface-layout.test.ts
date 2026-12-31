import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../../simulation/city-map';
import { segmentWorldTransform } from '../../render/segment-transform';
import { sidewalkEndpointTrims, uniqueRoadSegments } from '../../render/road-layout';
import { createCityRoadSurfaceLayout } from './road-surface-layout';

describe('City road surface layout', () => {
  it('creates asphalt and two continuous trimmed sidewalks per unique road edge', () => {
    const map = createFixedCityMap(4, 4, 23);
    const descriptors = createCityRoadSurfaceLayout(map);
    const nodesById = new Map(map.nodes.map((node) => [node.id, node]));
    const roadEdges = uniqueRoadSegments(map);

    expect(descriptors).toHaveLength(roadEdges.length * 3);

    for (const edge of roadEdges) {
      const start = nodesById.get(edge.from);
      const end = nodesById.get(edge.to);
      expect(start).toBeDefined();
      expect(end).toBeDefined();
      if (!start || !end) {
        continue;
      }

      const segment = segmentWorldTransform(
        { x: start.position.x, z: start.position.y },
        { x: end.position.x, z: end.position.y },
      );
      const edgeDescriptors = descriptors.filter((descriptor) => {
        return descriptor.visual.roadEdgeId === edge.id;
      });
      const asphalt = edgeDescriptors.find((descriptor) => descriptor.visual.side === 'center');
      const left = edgeDescriptors.find((descriptor) => descriptor.visual.side === 'left');
      const right = edgeDescriptors.find((descriptor) => descriptor.visual.side === 'right');
      const leftTrims = sidewalkEndpointTrims(map, edge, 1.6, 1);
      const rightTrims = sidewalkEndpointTrims(map, edge, 1.6, -1);

      expect(asphalt?.visual.kind).toBe('asphalt');
      expect(asphalt?.visual.length).toBeCloseTo(segment.length);
      expect(asphalt?.visual.width).toBe(2.6);
      expect(left?.visual.kind).toBe('sidewalk');
      expect(right?.visual.kind).toBe('sidewalk');
      expect(left?.visual.length).toBeCloseTo(
        Math.max(0.5, segment.length - leftTrims.from - leftTrims.to),
      );
      expect(right?.visual.length).toBeCloseTo(
        Math.max(0.5, segment.length - rightTrims.from - rightTrims.to),
      );
      expect(left?.visual.width).toBe(0.5);
      expect(right?.visual.width).toBe(0.5);
    }
  });
});
