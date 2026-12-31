import type { CityMap, Point2 } from '../../../shared/contracts';
import type { createWalkingRouteIndex } from '../utils/walking-route-index';

/** Places an initial resident along a deterministic sidewalk corridor. */
export function initialResidentWalkPosition(
  map: CityMap,
  walkEdgesByFrom: ReadonlyMap<string, readonly CityMap['edges'][number][]>,
  entranceNodeId: string,
  slotIndex: number,
): { position: Point2; currentNodeId: string } {
  const start = map.nodes.find((node) => node.id === entranceNodeId);
  if (!start) {
    return { position: { x: 0, y: 0 }, currentNodeId: entranceNodeId };
  }
  const nodes = [start];
  const visited = new Set([start.id]);
  let previousId = '';
  let current = start;
  let totalLength = 0;
  while (totalLength < 12) {
    const edge = (walkEdgesByFrom.get(current.id) ?? [])
      .filter((candidate) => !candidate.crosswalkId && candidate.to !== previousId)
      .filter((candidate) => {
        const next = map.nodes.find((node) => node.id === candidate.to);
        return next?.kind === 'sidewalk' && !visited.has(candidate.to);
      })
      .slice()
      .sort((left, right) => left.id.localeCompare(right.id))[0];
    const next = edge ? map.nodes.find((node) => node.id === edge.to) : undefined;
    if (!edge || !next) {
      break;
    }
    totalLength += edge.length;
    nodes.push(next);
    visited.add(next.id);
    previousId = current.id;
    current = next;
  }

  const desiredDistance = Math.min(0.25 + slotIndex * 0.52, Math.max(0, totalLength - 0.15));
  let distanceFromStart = 0;
  for (let index = 1; index < nodes.length; index += 1) {
    const from = nodes[index - 1];
    const to = nodes[index];
    if (!from || !to) {
      continue;
    }
    const segmentLength = distance(from.position, to.position);
    if (desiredDistance <= distanceFromStart + segmentLength) {
      const progress = Math.max(
        0,
        Math.min(1, (desiredDistance - distanceFromStart) / segmentLength),
      );
      return {
        position: {
          x: from.position.x + (to.position.x - from.position.x) * progress,
          y: from.position.y + (to.position.y - from.position.y) * progress,
        },
        currentNodeId: from.id,
      };
    }
    distanceFromStart += segmentLength;
  }
  const lastNode = nodes.at(-1) ?? start;
  return { position: lastNode.position, currentNodeId: lastNode.id };
}

/** Finds the nearest bus stop by pedestrian graph distance with stable index ties. */
export function nearestStopIndex(
  map: CityMap,
  nodeId: string,
  routes: ReturnType<typeof createWalkingRouteIndex>,
): number {
  let nearestIndex = -1;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (let index = 0; index < map.stops.length; index++) {
    const stop = map.stops[index];
    if (!stop) {
      continue;
    }
    const candidateDistance = routes.distance(nodeId, stop.platformNodeId);
    if (candidateDistance < nearestDistance) {
      nearestIndex = index;
      nearestDistance = candidateDistance;
    }
  }

  return nearestIndex;
}

function distance(left: Point2, right: Point2): number {
  return Math.hypot(right.x - left.x, right.y - left.y);
}
