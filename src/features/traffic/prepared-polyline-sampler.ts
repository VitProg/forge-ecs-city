import { preparePath, samplePath } from '@forge-ecs/path-following';
import type { PathSample, PathSection, PreparedPath } from '@forge-ecs/path-following';
import type { Point2 } from '../../shared/contracts';

/** Creates a per-world sampler that prepares each immutable point array once. */
export function createPreparedPolylineSampler(): (
  points: readonly Point2[],
  routeDistance: number,
) => PathSample | undefined {
  const preparedPaths = new WeakMap<readonly Point2[], PreparedPath>();

  return (points, routeDistance) => {
    let prepared = preparedPaths.get(points);

    if (!prepared) {
      if (!Object.isFrozen(points)) {
        throw new TypeError('Prepared polyline sampling requires an immutable points array.');
      }

      const sections: PathSection[] = [];

      for (let index = 1; index < points.length; index += 1) {
        const start = points[index - 1];
        const end = points[index];

        if (start && end) {
          sections.push({ kind: 'line', start, end });
        }
      }

      prepared = preparePath(sections);
      preparedPaths.set(points, prepared);
    }

    return samplePath(prepared, routeDistance);
  };
}
