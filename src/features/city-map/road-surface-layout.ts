import type { CityMap, Point2 } from '../../shared/contracts';
import { segmentWorldTransform } from '../../render/segment-transform';
import { sidewalkEndpointTrims, uniqueRoadSegments } from '../../render/road-layout';
import type { CityRoadSurfaceVisualData } from './components/road-surface-visual';

const ROAD_WIDTH = 2.6;
const SIDEWALK_OFFSET = 1.6;
const SIDEWALK_WIDTH = 0.5;
const SURFACE_THICKNESS = 0.12;

/** ECS entity position and visual data for one road or sidewalk surface. */
export interface CityRoadSurfaceDescriptor {
  readonly position: Point2;
  readonly visual: CityRoadSurfaceVisualData;
}

/** Creates asphalt and both trimmed sidewalk surfaces for each unique road edge. */
export function createCityRoadSurfaceLayout(map: CityMap): CityRoadSurfaceDescriptor[] {
  const nodesById = new Map(map.nodes.map((node) => [node.id, node]));
  const descriptors: CityRoadSurfaceDescriptor[] = [];

  for (const edge of uniqueRoadSegments(map)) {
    const start = nodesById.get(edge.from);
    const end = nodesById.get(edge.to);
    if (!start || !end) {
      continue;
    }

    const segment = segmentWorldTransform(
      { x: start.position.x, z: start.position.y },
      { x: end.position.x, z: end.position.y },
    );
    if (segment.length === 0) {
      continue;
    }

    const dx = end.position.x - start.position.x;
    const dz = end.position.y - start.position.y;
    const normalX = dz / segment.length;
    const normalZ = -dx / segment.length;
    descriptors.push({
      position: { x: segment.centerX, y: segment.centerZ },
      visual: {
        kind: 'asphalt',
        roadEdgeId: edge.id,
        side: 'center',
        length: segment.length,
        width: ROAD_WIDTH,
        thickness: SURFACE_THICKNESS,
        elevation: -0.06,
        rotationY: segment.rotationY,
      },
    });

    for (const side of ['left', 'right'] as const) {
      const sideSign = side === 'left' ? 1 : -1;
      const trims = sidewalkEndpointTrims(map, edge, SIDEWALK_OFFSET, sideSign);
      const centerX =
        (start.position.x + end.position.x + (dx / segment.length) * (trims.from - trims.to)) / 2;
      const centerZ =
        (start.position.y + end.position.y + (dz / segment.length) * (trims.from - trims.to)) / 2;
      const length = Math.max(0.5, segment.length - trims.from - trims.to);

      descriptors.push({
        position: {
          x: centerX + normalX * SIDEWALK_OFFSET * sideSign,
          y: centerZ + normalZ * SIDEWALK_OFFSET * sideSign,
        },
        visual: {
          kind: 'sidewalk',
          roadEdgeId: edge.id,
          side,
          length,
          width: SIDEWALK_WIDTH,
          thickness: SURFACE_THICKNESS,
          elevation: 0.02,
          rotationY: segment.rotationY,
        },
      });
    }
  }

  return descriptors;
}
