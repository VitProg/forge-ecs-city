import { preparePath } from '@forge-ecs/path-following';
import type { PathFollowingState, PathSection, PreparedPath } from '@forge-ecs/path-following';
import type { Point2 } from '../../shared/contracts';

export interface CarPathProgress {
  readonly edgeProgress: number;
  readonly turnProgress: number;
}

/** Prepares one immutable route from the current edge position through its cached turn. */
export function prepareCarPath(position: Point2, turnPoints: readonly Point2[]): PreparedPath {
  const points = [position, ...turnPoints];
  const sections: PathSection[] = [];

  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];

    if (start && end) {
      sections.push({ kind: 'line', start, end });
    }
  }

  return preparePath(sections);
}

/** Derives road policy progress from the shared path's single authoritative distance. */
export function readCarPathProgress(
  following: Readonly<PathFollowingState>,
  edgeStart: Point2,
  edgeEnd: Point2,
  edgeLength: number,
): CarPathProgress {
  const path = following.path;
  const firstSection = path?.sections[0];

  if (!path || !firstSection || edgeLength <= 0) {
    return { edgeProgress: 0, turnProgress: -1 };
  }

  const deltaX = edgeEnd.x - edgeStart.x;
  const deltaY = edgeEnd.y - edgeStart.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const firstPoint =
    firstSection.kind === 'line'
      ? firstSection.start
      : {
          x: firstSection.center.x + Math.cos(firstSection.startAngle) * firstSection.radius,
          y: firstSection.center.y + Math.sin(firstSection.startAngle) * firstSection.radius,
        };
  const startProgress =
    lengthSquared > 0
      ? Math.max(
          0,
          Math.min(
            1,
            ((firstPoint.x - edgeStart.x) * deltaX + (firstPoint.y - edgeStart.y) * deltaY) /
              lengthSquared,
          ),
        )
      : 0;

  const turnEntryDistance = firstSection.length;
  const distanceOnCurrentEdge = Math.min(following.distance, turnEntryDistance);
  const edgeProgress = Math.max(0, Math.min(1, startProgress + distanceOnCurrentEdge / edgeLength));

  return {
    edgeProgress,
    turnProgress:
      following.distance >= turnEntryDistance ? following.distance - turnEntryDistance : -1,
  };
}
