import type { CityBlockRecord, CityMap, Point2 } from '../../shared/contracts';
import { segmentWorldTransform } from '../../render/segment-transform';
import type { CityEntranceVisualData } from './components/entrance-visual';

/** Path prefab descriptor attached to an existing block entrance node entity. */
export interface CityEntranceVisualDescriptor {
  readonly position: Point2;
  readonly visual: CityEntranceVisualData;
}

/** Creates grouped access/block paths and park marker ownership per visible entrance. */
export function createCityEntranceVisualLayout(map: CityMap): CityEntranceVisualDescriptor[] {
  const mergedSourceIds = new Set(map.blocks.flatMap((block) => block.mergedFrom ?? []));
  const nodesById = new Map(map.nodes.map((node) => [node.id, node]));
  const descriptors: CityEntranceVisualDescriptor[] = [];

  for (const block of map.blocks) {
    if (!isVisibleBlock(block, mergedSourceIds)) {
      continue;
    }
    const entranceIds = block.entranceNodeIds?.length
      ? block.entranceNodeIds
      : [block.entranceNodeId];
    for (const entranceNodeId of entranceIds) {
      const entrance = nodesById.get(entranceNodeId);
      const accessEdge = map.edges.find(
        (edge) =>
          edge.mode === 'walk' && (edge.from === entranceNodeId || edge.to === entranceNodeId),
      );
      const neighborId = accessEdge?.from === entranceNodeId ? accessEdge.to : accessEdge?.from;
      const neighbor = neighborId ? nodesById.get(neighborId) : undefined;
      if (!entrance || !neighbor) {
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
      descriptors.push({
        position: entrance.position,
        visual: {
          entranceNodeId,
          blockId: block.id,
          blockKind: block.kind,
          accessPathOffsetX: accessPath.centerX - entrance.position.x,
          accessPathOffsetZ: accessPath.centerZ - entrance.position.y,
          accessPathLength: accessPath.length,
          accessPathRotationY: accessPath.rotationY,
          blockPathOffsetX: blockPath.centerX - entrance.position.x,
          blockPathOffsetZ: blockPath.centerZ - entrance.position.y,
          blockPathLength: blockPath.length,
          blockPathRotationY: blockPath.rotationY,
        },
      });
    }
  }

  return descriptors;
}

function isVisibleBlock(block: CityBlockRecord, mergedSourceIds: ReadonlySet<string>): boolean {
  return Boolean(block.mergedFrom?.length) || !mergedSourceIds.has(block.id);
}
