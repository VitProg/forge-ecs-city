import type { CityMap, Point2 } from '../../shared/contracts';
import type { CityParkVisualData } from './components/park-visual';

/** One park model root positioned at the center of its source map block. */
export interface CityParkVisualDescriptor {
  readonly position: Point2;
  readonly rotationY: number;
  readonly visual: CityParkVisualData;
}

/** Creates one ECS visual descriptor for each visible park block. */
export function createCityParkVisualLayout(map: CityMap): CityParkVisualDescriptor[] {
  const mergedSourceIds = new Set(map.blocks.flatMap((block) => block.mergedFrom ?? []));
  return map.blocks.flatMap((block) => {
    if (block.kind !== 'park' || (!block.mergedFrom?.length && mergedSourceIds.has(block.id))) {
      return [];
    }
    return [
      {
        position: block.center,
        rotationY: block.rotationY,
        visual: {
          blockId: block.id,
          width: block.footprint.width,
          depth: block.footprint.depth,
        },
      },
    ];
  });
}
