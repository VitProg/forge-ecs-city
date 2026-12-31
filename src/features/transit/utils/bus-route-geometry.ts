import type { CityMap, Point2 } from '../../../shared/contracts';

const BUS_LANE_OFFSET = 0.56;

/** Returns the ordered polyline for one bus route segment. */
export function getBusRoutePoints(map: CityMap, routeIndex: number): Point2[] {
  const from = map.stops[routeIndex];
  const to = map.stops[(routeIndex + 1) % map.stops.length];

  if (!from || !to) {
    return [{ x: 0, y: 0 }];
  }

  const edge = map.edges.find(
    (candidate) =>
      candidate.mode === 'bus' && candidate.from === from.nodeId && candidate.to === to.nodeId,
  );
  return [from.position, ...(edge?.via ?? []), to.position];
}

/** Builds the smoothed bus route on the right-hand lane of each directed segment. */
export function createBusLaneRoutePoints(map: CityMap, routeIndex: number): Point2[] {
  return offsetPolylineRight(
    smoothRouteCorners(getBusRoutePoints(map, routeIndex)),
    BUS_LANE_OFFSET,
  );
}

/** Offsets a sampled path to the vehicle's right while following its local tangent. */
function offsetPolylineRight(points: readonly Point2[], offset: number): Point2[] {
  return points.map((point, index) => {
    const previous = points[Math.max(0, index - 1)] ?? point;
    const next = points[Math.min(points.length - 1, index + 1)] ?? point;
    const deltaX = next.x - previous.x;
    const deltaY = next.y - previous.y;
    const length = Math.max(0.0001, Math.hypot(deltaX, deltaY));
    return {
      x: point.x - (deltaY / length) * offset,
      y: point.y + (deltaX / length) * offset,
    };
  });
}

/** Replaces sharp route corners with sampled cubic arcs and preserves each endpoint. */
function smoothRouteCorners(points: readonly Point2[]): Point2[] {
  if (points.length < 3) {
    return [...points];
  }

  const result: Point2[] = [points[0] ?? { x: 0, y: 0 }];
  const radius = 1.15;

  for (let index = 1; index < points.length - 1; index++) {
    const previous = points[index - 1];
    const corner = points[index];
    const next = points[index + 1];

    if (!previous || !corner || !next) {
      continue;
    }

    const incomingLength = distance(previous, corner);
    const outgoingLength = distance(corner, next);
    const trim = Math.min(radius, incomingLength * 0.35, outgoingLength * 0.35);

    if (trim < 0.05) {
      result.push(corner);
      continue;
    }

    const incoming = {
      x: (corner.x - previous.x) / incomingLength,
      y: (corner.y - previous.y) / incomingLength,
    };
    const outgoing = {
      x: (next.x - corner.x) / outgoingLength,
      y: (next.y - corner.y) / outgoingLength,
    };
    const start = { x: corner.x - incoming.x * trim, y: corner.y - incoming.y * trim };
    const end = { x: corner.x + outgoing.x * trim, y: corner.y + outgoing.y * trim };
    const controlOne = {
      x: start.x + incoming.x * trim * 0.55,
      y: start.y + incoming.y * trim * 0.55,
    };
    const controlTwo = {
      x: end.x - outgoing.x * trim * 0.55,
      y: end.y - outgoing.y * trim * 0.55,
    };

    result.push(start);
    for (let sample = 1; sample <= 12; sample++) {
      const t = sample / 12;
      const inverse = 1 - t;
      result.push({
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
  }

  const last = points.at(-1);
  if (last) {
    result.push(last);
  }
  return result;
}

function distance(left: Point2, right: Point2): number {
  return Math.hypot(right.x - left.x, right.y - left.y);
}
