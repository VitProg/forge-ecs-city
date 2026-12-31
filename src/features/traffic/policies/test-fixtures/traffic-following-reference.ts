// Independent simple reference for following-policy regression tests.
import type { TrafficPoint } from '../traffic-policy';

export function referenceConstrainFollowerAdvance(
  followerPath: readonly TrafficPoint[],
  leaderPath: readonly TrafficPoint[],
  desiredMove: number,
  followerHalfLength: number,
  leaderHalfLength: number,
  laneTolerance = 0.85,
  mergeApproachTolerance = 1.5,
  bodyGap = 0.55,
): number {
  if (followerPath.length < 2 || leaderPath.length === 0) {
    return desiredMove;
  }
  const currentProjection = baselineProjectTrafficPoint(followerPath, leaderPath[0]!);
  if (
    !currentProjection ||
    currentProjection.alongDistance <= 0.1 ||
    currentProjection.lateralDistance > mergeApproachTolerance
  ) {
    return desiredMove;
  }
  const leaderFirstNext = leaderPath[1];
  const leaderDirection = leaderFirstNext
    ? baselineNormalizeTrafficVector(
        leaderFirstNext.x - leaderPath[0]!.x,
        leaderFirstNext.y - leaderPath[0]!.y,
      )
    : currentProjection.direction;
  if (baselineDotTraffic(currentProjection.direction, leaderDirection) < 0.2) {
    return desiredMove;
  }

  let allowedMove = desiredMove;
  let leaderDistance = 0;
  const safeCenterDistance = followerHalfLength + leaderHalfLength + bodyGap;
  for (let pointIndex = 0; pointIndex < leaderPath.length; pointIndex += 1) {
    const leaderPoint = leaderPath[pointIndex];
    if (!leaderPoint) {
      continue;
    }
    const previousPoint = pointIndex > 0 ? leaderPath[pointIndex - 1] : undefined;
    if (previousPoint) {
      leaderDistance += baselineTrafficDistance(previousPoint, leaderPoint);
    }
    const projection = baselineProjectTrafficPoint(followerPath, leaderPoint);
    if (
      !projection ||
      projection.alongDistance <= 0.1 ||
      projection.lateralDistance > laneTolerance
    ) {
      continue;
    }
    const direction = baselineTrafficDirectionAtDistance(leaderPath, leaderDistance);
    if (baselineDotTraffic(projection.direction, direction) < 0.7) {
      continue;
    }
    allowedMove = Math.min(
      allowedMove,
      Math.max(0, projection.alongDistance - leaderDistance - safeCenterDistance),
    );
  }
  return allowedMove;
}

function baselineProjectTrafficPoint(
  points: readonly TrafficPoint[],
  target: TrafficPoint,
): { alongDistance: number; lateralDistance: number; direction: TrafficPoint } | undefined {
  let distanceFromStart = 0;
  let bestAlongDistance = 0;
  let bestLateralSquared = Number.POSITIVE_INFINITY;
  let bestDirection: TrafficPoint = { x: 0, y: 0 };
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (!start || !end) {
      continue;
    }
    const deltaX = end.x - start.x;
    const deltaY = end.y - start.y;
    const segmentLength = Math.hypot(deltaX, deltaY);
    const projection =
      segmentLength > 0
        ? Math.max(
            0,
            Math.min(
              1,
              ((target.x - start.x) * deltaX + (target.y - start.y) * deltaY) /
                (segmentLength * segmentLength),
            ),
          )
        : 0;
    const projectedX = start.x + deltaX * projection;
    const projectedY = start.y + deltaY * projection;
    const offsetX = target.x - projectedX;
    const offsetY = target.y - projectedY;
    const lateralSquared = offsetX * offsetX + offsetY * offsetY;
    if (lateralSquared < bestLateralSquared) {
      bestLateralSquared = lateralSquared;
      bestAlongDistance = distanceFromStart + segmentLength * projection;
      bestDirection =
        segmentLength > 0
          ? { x: deltaX / segmentLength, y: deltaY / segmentLength }
          : { x: 0, y: 0 };
    }
    distanceFromStart += segmentLength;
  }
  return Number.isFinite(bestLateralSquared)
    ? {
        alongDistance: bestAlongDistance,
        lateralDistance: Math.sqrt(bestLateralSquared),
        direction: bestDirection,
      }
    : undefined;
}

function baselineTrafficDirectionAtDistance(
  points: readonly TrafficPoint[],
  targetDistance: number,
): TrafficPoint {
  let traversed = 0;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (!start || !end) {
      continue;
    }
    const length = baselineTrafficDistance(start, end);
    if (traversed + length >= targetDistance || index === points.length - 1) {
      return baselineNormalizeTrafficVector(end.x - start.x, end.y - start.y);
    }
    traversed += length;
  }
  return { x: 0, y: 0 };
}

function baselineNormalizeTrafficVector(x: number, y: number): TrafficPoint {
  const length = Math.hypot(x, y);
  return length > 0 ? { x: x / length, y: y / length } : { x: 0, y: 0 };
}

function baselineDotTraffic(first: TrafficPoint, second: TrafficPoint): number {
  return first.x * second.x + first.y * second.y;
}

function baselineTrafficDistance(first: TrafficPoint, second: TrafficPoint): number {
  return Math.hypot(second.x - first.x, second.y - first.y);
}
