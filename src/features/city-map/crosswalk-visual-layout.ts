import type { CityMap, Point2 } from '../../shared/contracts';
import type { CityCrosswalkVisualData } from './components/crosswalk-visual';

/** One ECS visual descriptor representing the full stripe group of one crossing. */
export interface CityCrosswalkVisualDescriptor {
  readonly position: Point2;
  readonly visual: CityCrosswalkVisualData;
}

/** Creates one grouped ECS visual for each non-degenerate crosswalk record. */
export function createCityCrosswalkVisualLayout(map: CityMap): CityCrosswalkVisualDescriptor[] {
  return map.crosswalks.flatMap((crosswalk) => {
    const dx = crosswalk.to.x - crosswalk.from.x;
    const dz = crosswalk.to.y - crosswalk.from.y;
    const crossingLength = Math.hypot(dx, dz);
    if (crossingLength === 0) {
      return [];
    }
    return [
      {
        position: crosswalk.from,
        visual: {
          crosswalkId: crosswalk.id,
          directionX: dx / crossingLength,
          directionZ: dz / crossingLength,
          crossingLength,
          width: crosswalk.width,
          orientation: crosswalk.orientation,
        },
      },
    ];
  });
}
