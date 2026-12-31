import type { CityMap } from '../../shared/contracts';
import { roadJunctions } from '../../render/road-layout';
import type { CityRoadJunctionVisualData } from './components/road-junction-visual';

/** Junction fill descriptor attached to its existing road node entity. */
export interface CityRoadJunctionVisualDescriptor {
  readonly visual: CityRoadJunctionVisualData;
}

/** Creates one grouped fill descriptor for each road node with multiple approaches. */
export function createCityRoadJunctionVisualLayout(
  map: CityMap,
): CityRoadJunctionVisualDescriptor[] {
  return roadJunctions(map).map(({ node, degree }) => ({
    visual: { nodeId: node.id, degree },
  }));
}
