import type { CrosswalkRecord, Point2 } from '../../../shared/contracts';

const VEHICLE_HALF_WIDTH = 0.32;

/** Returns distance along a vehicle centerline to the first band of a finite crosswalk. */
export function distanceToCrosswalk(
  points: readonly Point2[],
  crosswalk: CrosswalkRecord,
): number | undefined {
  const horizontal = Math.abs(crosswalk.to.x - crosswalk.from.x) > 0.001;
  const centerX = (crosswalk.from.x + crosswalk.to.x) / 2;
  const centerY = (crosswalk.from.y + crosswalk.to.y) / 2;
  const halfX = horizontal
    ? Math.abs(crosswalk.to.x - crosswalk.from.x) / 2 + VEHICLE_HALF_WIDTH
    : crosswalk.width / 2;
  const halfY = horizontal
    ? crosswalk.width / 2
    : Math.abs(crosswalk.to.y - crosswalk.from.y) / 2 + VEHICLE_HALF_WIDTH;
  let traversed = 0;
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];
    if (!from || !to) {
      continue;
    }
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    let entry = 0;
    let exit = 1;
    let intersects = true;
    for (const [origin, delta, minimum, maximum] of [
      [from.x, to.x - from.x, centerX - halfX, centerX + halfX],
      [from.y, to.y - from.y, centerY - halfY, centerY + halfY],
    ] as const) {
      if (Math.abs(delta) < 1e-9) {
        if (origin < minimum || origin > maximum) {
          intersects = false;
          break;
        }
        continue;
      }
      const first = (minimum - origin) / delta;
      const second = (maximum - origin) / delta;
      entry = Math.max(entry, Math.min(first, second));
      exit = Math.min(exit, Math.max(first, second));
      if (entry > exit) {
        intersects = false;
        break;
      }
    }
    if (intersects) {
      return traversed + entry * length;
    }
    traversed += length;
  }
  return undefined;
}

/** Tests the oriented vehicle body against the actual finite crossing rectangle. */
export function vehicleOverlapsCrosswalk(
  position: Point2,
  direction: Point2,
  halfLength: number,
  crosswalk: CrosswalkRecord,
): boolean {
  const magnitude = Math.max(0.0001, Math.hypot(direction.x, direction.y));
  const forward = { x: direction.x / magnitude, y: direction.y / magnitude };
  const side = { x: -forward.y, y: forward.x };
  const horizontal = Math.abs(crosswalk.to.x - crosswalk.from.x) > 0.001;
  const halfX = horizontal ? Math.abs(crosswalk.to.x - crosswalk.from.x) / 2 : crosswalk.width / 2;
  const halfY = horizontal ? crosswalk.width / 2 : Math.abs(crosswalk.to.y - crosswalk.from.y) / 2;
  const deltaX = position.x - (crosswalk.from.x + crosswalk.to.x) / 2;
  const deltaY = position.y - (crosswalk.from.y + crosswalk.to.y) / 2;
  for (const axis of [{ x: 1, y: 0 }, { x: 0, y: 1 }, forward, side]) {
    const centerDistance = Math.abs(deltaX * axis.x + deltaY * axis.y);
    const crossingRadius = halfX * Math.abs(axis.x) + halfY * Math.abs(axis.y);
    const vehicleRadius =
      halfLength * Math.abs(forward.x * axis.x + forward.y * axis.y) +
      VEHICLE_HALF_WIDTH * Math.abs(side.x * axis.x + side.y * axis.y);
    if (centerDistance > crossingRadius + vehicleRadius + 0.0001) {
      return false;
    }
  }
  return true;
}
