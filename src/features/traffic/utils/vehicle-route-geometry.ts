import type { CityMap, Point2 } from '../../../shared/contracts';
import type { CardinalDirection } from '../policies/traffic-policy';

const CAR_TURN_ENTRY_DISTANCE = 1.8;
const CAR_TURN_EXIT_DISTANCE = 2.4;

/** Measures route polyline length with a small lower bound for progress calculations. */
export function getPolylineLength(points: readonly Point2[]): number {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    if (from && to) total += distance(from, to);
  }
  return Math.max(total, 0.0001);
}

/** Returns a point on a polyline with an optional lane offset. */
export function pointOnPolyline(
  points: readonly Point2[],
  routeDistance: number,
  laneOffset = 0,
): Point2 {
  let remaining = routeDistance;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    if (!from || !to) continue;
    const length = distance(from, to);
    if (remaining <= length || index === points.length - 1) {
      const progress = Math.min(1, remaining / Math.max(length, 0.0001));
      const normalX = -(to.y - from.y) / Math.max(length, 0.0001);
      const normalY = (to.x - from.x) / Math.max(length, 0.0001);
      return {
        x: from.x + (to.x - from.x) * progress + normalX * laneOffset,
        y: from.y + (to.y - from.y) * progress + normalY * laneOffset,
      };
    }
    remaining -= length;
  }
  return points.at(-1) ?? { x: 0, y: 0 };
}

/** Returns the unit travel direction at a distance along a polyline. */
export function directionOnPolyline(points: readonly Point2[], routeDistance: number): Point2 {
  let remaining = routeDistance;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    if (!from || !to) continue;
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

/** Builds a bounded route remainder from the current position. */
export function getRemainingPolylinePoints(
  points: readonly Point2[],
  routeDistance: number,
  currentPosition: Point2,
): Point2[] {
  const remaining = [{ x: currentPosition.x, y: currentPosition.y }];
  let distanceFromStart = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (!previous || !current) continue;
    distanceFromStart += distance(previous, current);
    if (distanceFromStart > routeDistance + 0.001) remaining.push(current);
  }
  return remaining.slice(0, 32);
}

/** Reduces a polyline point count with samples distributed by route distance. */
export function resamplePolyline(points: readonly Point2[], maximumPoints: number): Point2[] {
  if (points.length <= maximumPoints) return [...points];
  const totalLength = getPolylineLength(points);
  if (totalLength <= 0.0001) return [points[0] ?? { x: 0, y: 0 }];
  const sampled: Point2[] = [];
  for (let index = 0; index < maximumPoints; index += 1) {
    sampled.push(pointOnPolyline(points, (totalLength * index) / (maximumPoints - 1)));
  }
  return sampled;
}

/** Measures a road edge using node positions, falling back to its map length. */
export function getRoadEdgeLength(
  map: CityMap,
  edge: CityMap['edges'][number],
  nodesById?: ReadonlyMap<string, CityMap['nodes'][number]>,
): number {
  const from = nodesById?.get(edge.from) ?? map.nodes.find((node) => node.id === edge.from);
  const to = nodesById?.get(edge.to) ?? map.nodes.find((node) => node.id === edge.to);
  return from && to ? distance(from.position, to.position) : edge.length;
}

/** Returns the cardinal direction for a directed road edge. */
export function directionOfRoadEdge(
  map: CityMap,
  edge: Pick<CityMap['edges'][number], 'from' | 'to'>,
  nodesById?: ReadonlyMap<string, CityMap['nodes'][number]>,
): CardinalDirection {
  const from = nodesById?.get(edge.from) ?? map.nodes.find((node) => node.id === edge.from);
  const to = nodesById?.get(edge.to) ?? map.nodes.find((node) => node.id === edge.to);
  if (!from || !to) return 'north';
  const deltaX = to.position.x - from.position.x;
  const deltaY = to.position.y - from.position.y;
  if (Math.abs(deltaX) > Math.abs(deltaY)) return deltaX > 0 ? 'east' : 'west';
  return deltaY > 0 ? 'north' : 'south';
}

/** Returns a unit vector for a directed road edge. */
export function directionVectorOfRoadEdge(
  map: CityMap,
  edge: CityMap['edges'][number],
  nodesById?: ReadonlyMap<string, CityMap['nodes'][number]>,
): Point2 {
  const from = nodesById?.get(edge.from) ?? map.nodes.find((node) => node.id === edge.from);
  const to = nodesById?.get(edge.to) ?? map.nodes.find((node) => node.id === edge.to);
  if (!from || !to) return { x: 0, y: 1 };
  const length = Math.max(0.0001, distance(from.position, to.position));
  return {
    x: (to.position.x - from.position.x) / length,
    y: (to.position.y - from.position.y) / length,
  };
}

/** Returns a position along a road edge with a lateral lane offset. */
export function positionOnRoadEdge(
  map: CityMap,
  edge: CityMap['edges'][number],
  progress: number,
  laneOffset: number,
  nodesById?: ReadonlyMap<string, CityMap['nodes'][number]>,
): Point2 {
  const from = nodesById?.get(edge.from) ?? map.nodes.find((node) => node.id === edge.from);
  const to = nodesById?.get(edge.to) ?? map.nodes.find((node) => node.id === edge.to);
  if (!from || !to) return { x: 0, y: 0 };
  const clampedProgress = Math.max(0, Math.min(1, progress));
  const dx = to.position.x - from.position.x;
  const dy = to.position.y - from.position.y;
  const length = Math.max(0.0001, Math.hypot(dx, dy));
  return {
    x: from.position.x + dx * clampedProgress - (dy / length) * laneOffset,
    y: from.position.y + dy * clampedProgress + (dx / length) * laneOffset,
  };
}

/** Builds a smoothed vehicle turn path offset to the selected lane. */
export function createVehicleTurnPath(
  map: CityMap,
  incoming: CityMap['edges'][number],
  outgoing: CityMap['edges'][number],
  laneOffset: number,
  nodesById: ReadonlyMap<string, CityMap['nodes'][number]>,
): Point2[] {
  const junction = nodesById.get(incoming.to);
  const incomingStart = nodesById.get(incoming.from);
  const outgoingEnd = nodesById.get(outgoing.to);
  if (!junction || !incomingStart || !outgoingEnd) {
    return [junction?.position ?? { x: 0, y: 0 }];
  }
  const incomingDirection = directionVectorOfRoadEdge(map, incoming, nodesById);
  const outgoingDirection = directionVectorOfRoadEdge(map, outgoing, nodesById);
  const start = {
    x:
      junction.position.x -
      incomingDirection.x * CAR_TURN_ENTRY_DISTANCE -
      incomingDirection.y * laneOffset,
    y:
      junction.position.y -
      incomingDirection.y * CAR_TURN_ENTRY_DISTANCE +
      incomingDirection.x * laneOffset,
  };
  const end = {
    x:
      junction.position.x +
      outgoingDirection.x * CAR_TURN_EXIT_DISTANCE -
      outgoingDirection.y * laneOffset,
    y:
      junction.position.y +
      outgoingDirection.y * CAR_TURN_EXIT_DISTANCE +
      outgoingDirection.x * laneOffset,
  };
  const controlOne = {
    x: start.x + incomingDirection.x * 1.25,
    y: start.y + incomingDirection.y * 1.25,
  };
  const controlTwo = {
    x: end.x - outgoingDirection.x * 1.25,
    y: end.y - outgoingDirection.y * 1.25,
  };
  const points: Point2[] = [start];
  for (let sample = 1; sample <= 20; sample += 1) {
    const t = sample / 20;
    const inverse = 1 - t;
    points.push({
      x:
        inverse ** 3 * start.x +
        3 * inverse ** 2 * t * controlOne.x +
        3 * inverse * t ** 2 * controlTwo.x +
        t ** 3 * end.x,
      y:
        inverse ** 3 * start.y +
        3 * inverse ** 2 * t * controlOne.y +
        3 * inverse * t ** 2 * controlTwo.y +
        t ** 3 * end.y,
    });
  }
  return points;
}

/** Converts a planar direction into the renderer's yaw convention. */
export function rotationYFromPlanarDirection(direction: Point2): number {
  return Math.atan2(-direction.y, direction.x);
}
function distance(left: Point2, right: Point2): number {
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  return Math.sqrt(dx * dx + dy * dy);
}
