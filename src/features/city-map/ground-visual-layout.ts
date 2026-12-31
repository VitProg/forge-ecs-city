import type { CityMap, Point2 } from '../../shared/contracts';
import type { CityGroundVisualData } from './components/ground-visual';

/** One map-level ground plane owner positioned at the city bounds center. */
export interface CityGroundVisualDescriptor {
  readonly position: Point2;
  readonly visual: CityGroundVisualData;
}

/** Preserves the renderer's eight-unit padded ground plane around the map bounds. */
export function createCityGroundVisualLayout(map: CityMap): CityGroundVisualDescriptor {
  return {
    position: {
      x: (map.bounds.minX + map.bounds.maxX) / 2,
      y: (map.bounds.minY + map.bounds.maxY) / 2,
    },
    visual: {
      width: map.bounds.maxX - map.bounds.minX + 8,
      depth: map.bounds.maxY - map.bounds.minY + 8,
    },
  };
}
