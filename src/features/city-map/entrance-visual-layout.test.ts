import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../../simulation/city-map';
import { segmentWorldTransform } from '../../render/segment-transform';
import { createCityEntranceVisualLayout } from './entrance-visual-layout';

describe('City entrance visual layout', () => {
  it('keeps both path centers and lengths on their existing entrance owners', () => {
    const map = createFixedCityMap(4, 4, 23);
    const descriptors = createCityEntranceVisualLayout(map);
    const visibleBlocks = map.blocks.filter((block) => {
      const mergedSourceIds = new Set(
        map.blocks.flatMap((candidate) => candidate.mergedFrom ?? []),
      );
      return Boolean(block.mergedFrom?.length) || !mergedSourceIds.has(block.id);
    });
    const entranceNodeIds = visibleBlocks.flatMap((block) => {
      return block.entranceNodeIds?.length ? block.entranceNodeIds : [block.entranceNodeId];
    });
    const nodesById = new Map(map.nodes.map((node) => [node.id, node]));

    expect(descriptors.map((descriptor) => descriptor.visual.entranceNodeId).sort()).toEqual(
      entranceNodeIds.sort(),
    );
    for (const descriptor of descriptors) {
      const block = visibleBlocks.find((candidate) => candidate.id === descriptor.visual.blockId);
      const entrance = nodesById.get(descriptor.visual.entranceNodeId);
      const accessEdge = map.edges.find(
        (edge) =>
          edge.mode === 'walk' &&
          (edge.from === descriptor.visual.entranceNodeId ||
            edge.to === descriptor.visual.entranceNodeId),
      );
      const neighborId =
        accessEdge?.from === descriptor.visual.entranceNodeId ? accessEdge.to : accessEdge?.from;
      const neighbor = neighborId ? nodesById.get(neighborId) : undefined;
      expect(block).toBeDefined();
      expect(entrance).toBeDefined();
      expect(neighbor).toBeDefined();
      if (!block || !entrance || !neighbor) {
        continue;
      }
      const accessPath = segmentWorldTransform(
        { x: neighbor.position.x, z: neighbor.position.y },
        { x: entrance.position.x, z: entrance.position.y },
      );
      const blockPath = segmentWorldTransform(
        { x: entrance.position.x, z: entrance.position.y },
        { x: block.center.x, z: block.center.y },
      );
      expect(descriptor.position).toEqual(entrance.position);
      expect(descriptor.visual.accessPathOffsetX + entrance.position.x).toBeCloseTo(
        accessPath.centerX,
      );
      expect(descriptor.visual.accessPathOffsetZ + entrance.position.y).toBeCloseTo(
        accessPath.centerZ,
      );
      expect(descriptor.visual.accessPathLength).toBeCloseTo(accessPath.length);
      expect(descriptor.visual.accessPathRotationY).toBeCloseTo(accessPath.rotationY);
      expect(descriptor.visual.blockPathOffsetX + entrance.position.x).toBeCloseTo(
        blockPath.centerX,
      );
      expect(descriptor.visual.blockPathOffsetZ + entrance.position.y).toBeCloseTo(
        blockPath.centerZ,
      );
      expect(descriptor.visual.blockPathLength).toBeCloseTo(blockPath.length);
      expect(descriptor.visual.blockPathRotationY).toBeCloseTo(blockPath.rotationY);
    }
  });
});
