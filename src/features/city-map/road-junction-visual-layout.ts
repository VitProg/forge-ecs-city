import type { CityMap } from '../../shared/contracts';
import { outerSidewalkCornerSegments, roadJunctions } from '../../render/road-layout';
import type { CityRoadJunctionVisualData } from './components/road-junction-visual';

/** Junction fill descriptor attached to its existing road node entity. */
export interface CityRoadJunctionVisualDescriptor {
  readonly visual: CityRoadJunctionVisualData;
}

/** Creates one grouped fill descriptor for each road node with multiple approaches. */
export function createCityRoadJunctionVisualLayout(
  map: CityMap,
): CityRoadJunctionVisualDescriptor[] {
  const outerCornersByNodeId = new Map(
    outerSidewalkCornerSegments(map).map((segment) => [segment.nodeId, segment]),
  );
  return roadJunctions(map).map(({ node, degree }) => ({
    visual: {
      nodeId: node.id,
      degree,
      cornerOutwardX: outerCornersByNodeId.get(node.id)?.outwardX ?? 0,
      cornerOutwardZ: outerCornersByNodeId.get(node.id)?.outwardZ ?? 0,
    },
  }));
}
