import type { CityMap, MapEdge, Point2 } from '../shared/contracts';

const BASE_OFFSET = 2;
const JUNCTION_SETBACK = 2.35;
const STOP_CLEARANCE = 2.3;

/** A streetlight base placement and the yaw needed to point its arm toward the road. */
export interface StreetlightPlacement {
  readonly position: Point2;
  readonly rotationY: number;
  readonly roadEdgeId: string;
  readonly endpoint: 'from' | 'to';
}

/** Projects the local positive-X lamp arm endpoint into map coordinates. */
export function streetlightArmWorldPoint(base: Point2, rotationY: number, localX = 0.32): Point2 {
  return {
    x: base.x + localX * Math.cos(rotationY),
    y: base.y - localX * Math.sin(rotationY),
  };
}

/** Builds unique near-end streetlights along the actual undirected road graph. */
export function streetlightLayout(map: CityMap): readonly StreetlightPlacement[] {
  const nodesById = new Map(map.nodes.map((node) => [node.id, node]));
  const stopPositions = map.stops.map((stop) => stop.position);
  const canonicalEdges = new Map<string, MapEdge>();

  for (const edge of map.edges) {
    if (edge.mode !== 'road') {
      continue;
    }

    const [first, second] = [edge.from, edge.to].sort();
    const key = `${first}|${second}`;

    if (!canonicalEdges.has(key)) {
      canonicalEdges.set(key, edge);
    }
  }

  const placements: StreetlightPlacement[] = [];

  for (const edge of canonicalEdges.values()) {
    const from = nodesById.get(edge.from)?.position;
    const to = nodesById.get(edge.to)?.position;

    if (!from || !to) {
      continue;
    }

    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy);

    if (length <= JUNCTION_SETBACK * 2) {
      continue;
    }

    const direction = { x: dx / length, y: dy / length };
    const leftNormal = { x: -direction.y, y: direction.x };
    const leftCandidate = makePlacement(edge, 'from', from, direction, leftNormal, 1);
    const rightCandidate = makePlacement(edge, 'to', to, direction, leftNormal, -1);

    if (
      !nearStop(leftCandidate.longitudinalPoint, stopPositions, STOP_CLEARANCE) &&
      !nearCrosswalk(leftCandidate.placement.position, map.crosswalks) &&
      shouldKeepPlacement(map.seed ?? 23, leftCandidate.placement)
    ) {
      placements.push(leftCandidate.placement);
    }
    if (
      !nearStop(rightCandidate.longitudinalPoint, stopPositions, STOP_CLEARANCE) &&
      !nearCrosswalk(rightCandidate.placement.position, map.crosswalks) &&
      shouldKeepPlacement(map.seed ?? 23, rightCandidate.placement)
    ) {
      placements.push(rightCandidate.placement);
    }
  }

  return placements;
}

/** Keeps about seventy percent of placements with a seed-stable spatial hash. */
function shouldKeepPlacement(seed: number, placement: StreetlightPlacement): boolean {
  const key = `${Math.trunc(seed)}|${placement.roadEdgeId}|${placement.endpoint}`;
  let hash = 2166136261;

  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0) % 10 < 7;
}

/** Creates one lamp with its base outside the sidewalk and arm facing the road. */
function makePlacement(
  edge: MapEdge,
  endpoint: 'from' | 'to',
  point: Point2,
  direction: Point2,
  leftNormal: Point2,
  side: 1 | -1,
): { placement: StreetlightPlacement; longitudinalPoint: Point2 } {
  const travelSign = endpoint === 'from' ? 1 : -1;
  const longitudinalPoint = {
    x: point.x + direction.x * JUNCTION_SETBACK * travelSign,
    y: point.y + direction.y * JUNCTION_SETBACK * travelSign,
  };
  const position = {
    x: longitudinalPoint.x + leftNormal.x * BASE_OFFSET * side,
    y: longitudinalPoint.y + leftNormal.y * BASE_OFFSET * side,
  };
  const towardRoad = { x: -leftNormal.x * side, y: -leftNormal.y * side };

  return {
    placement: {
      position,
      rotationY: Math.atan2(-towardRoad.y, towardRoad.x),
      roadEdgeId: edge.id,
      endpoint,
    },
    longitudinalPoint,
  };
}

/** Reports whether a candidate lies too close to a stop pavilion along the street. */
function nearStop(point: Point2, stopPositions: readonly Point2[], clearance: number): boolean {
  return stopPositions.some((stop) => Math.hypot(stop.x - point.x, stop.y - point.y) < clearance);
}

/** Reports whether the lamp base overlaps the curb-to-curb crosswalk segment. */
function nearCrosswalk(point: Point2, crosswalks: CityMap['crosswalks']): boolean {
  return crosswalks.some((crosswalk) => {
    const dx = crosswalk.to.x - crosswalk.from.x;
    const dy = crosswalk.to.y - crosswalk.from.y;
    const lengthSquared = dx * dx + dy * dy;
    const progress =
      lengthSquared === 0
        ? 0
        : Math.max(
            0,
            Math.min(
              1,
              ((point.x - crosswalk.from.x) * dx + (point.y - crosswalk.from.y) * dy) /
                lengthSquared,
            ),
          );
    const closestPoint = {
      x: crosswalk.from.x + dx * progress,
      y: crosswalk.from.y + dy * progress,
    };
    return Math.hypot(point.x - closestPoint.x, point.y - closestPoint.y) < 0.2;
  });
}
