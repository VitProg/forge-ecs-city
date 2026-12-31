import type { CityBlockRecord, CityMap, Point2 } from '../../../shared/contracts';
import type { PedestrianRuntimeContext } from '../pedestrian-runtime-contract';
import type { createWalkingRouteIndex } from './walking-route-index';
export function getResidentWalkPath(
  context: PedestrianRuntimeContext,
  resident: Readonly<{ currentNodeId: string; nextWalkNodeId: string; targetNodeId: string }>,
): readonly string[] {
  const firstNodeId = resident.nextWalkNodeId;
  if (
    firstNodeId &&
    firstNodeId !== resident.currentNodeId &&
    context.walkEdgesByPair.has(resident.currentNodeId + '>' + firstNodeId)
  ) {
    const continuation = getWalkPath(context, firstNodeId, resident.targetNodeId);
    if (continuation.length > 0) {
      return [resident.currentNodeId, ...continuation];
    }
  }
  return getWalkPath(context, resident.currentNodeId, resident.targetNodeId);
}

function getWalkPath(
  context: PedestrianRuntimeContext,
  fromNodeId: string,
  toNodeId: string,
): readonly string[] {
  return context.walkRoutes.path(fromNodeId, toNodeId);
}

export function shortestWalkDistance(
  routes: ReturnType<typeof createWalkingRouteIndex>,
  fromNodeId: string,
  toNodeId: string,
): number {
  return routes.distance(fromNodeId, toNodeId);
}

export function choosePedestrianBlockEntrance(
  map: CityMap,
  block: CityBlockRecord,
  originNodeId: string,
  routes: ReturnType<typeof createWalkingRouteIndex>,
): CityMap['nodes'][number] | undefined {
  let nearest: CityMap['nodes'][number] | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (const entranceId of getBlockEntranceNodeIds(block)) {
    const candidate = map.nodes.find((node) => node.id === entranceId);
    if (!candidate) {
      continue;
    }
    const routeDistance = shortestWalkDistance(routes, originNodeId, entranceId);
    if (routeDistance < nearestDistance) {
      nearest = candidate;
      nearestDistance = routeDistance;
    }
  }

  return nearest;
}

export function getBlockEntranceNodeIds(block: CityBlockRecord): readonly string[] {
  return block.entranceNodeIds?.length ? block.entranceNodeIds : [block.entranceNodeId];
}

export function getStopQueueMaxDistance(
  map: CityMap,
  platformPosition: Point2,
  tangent: Point2,
): number {
  let nearestCrosswalkDistance = Number.POSITIVE_INFINITY;
  for (const crosswalk of map.crosswalks) {
    const center = {
      x: (crosswalk.from.x + crosswalk.to.x) * 0.5,
      y: (crosswalk.from.y + crosswalk.to.y) * 0.5,
    };
    const deltaX = center.x - platformPosition.x;
    const deltaY = center.y - platformPosition.y;
    const behindDistance = -(deltaX * tangent.x + deltaY * tangent.y);
    const lateralDistance = Math.abs(deltaX * tangent.y - deltaY * tangent.x);
    if (behindDistance > 0.5 && lateralDistance <= crosswalk.width * 0.5 + 1.8) {
      nearestCrosswalkDistance = Math.min(nearestCrosswalkDistance, behindDistance);
    }
  }
  return Number.isFinite(nearestCrosswalkDistance)
    ? Math.max(0, nearestCrosswalkDistance - 0.8)
    : 5;
}

export function directionOnPolyline(points: readonly Point2[], routeDistance: number): Point2 {
  let remaining = routeDistance;

  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];

    if (!from || !to) {
      continue;
    }

    const length = distance(from, to);

    if (remaining <= length || index === points.length - 1) {
      return {
        x: (to.x - from.x) / Math.max(length, 0.0001),
        y: (to.y - from.y) / Math.max(length, 0.0001),
      };
    }

    remaining -= length;
  }

  return { x: 1, y: 0 };
}

export function rotationYFromPlanarDirection(direction: Point2): number {
  return Math.atan2(-direction.y, direction.x);
}

export function distance(left: Point2, right: Point2): number {
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  return Math.sqrt(dx * dx + dy * dy);
}
