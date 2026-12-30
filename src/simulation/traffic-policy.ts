export type CardinalDirection = 'north' | 'east' | 'south' | 'west';

export interface RoadGraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

export interface JunctionIntent {
  readonly vehicleId: string;
  readonly arrivalTick: number;
  /** Cardinal travel direction as the vehicle approaches the junction. */
  readonly approachDirection: CardinalDirection;
  /** Cardinal travel direction after leaving the junction. */
  readonly exitDirection: CardinalDirection;
  /** True when the vehicle has already come to a full stop at the junction. */
  readonly stopped: boolean;
  /** True from entry until the rear of the vehicle clears the junction. */
  readonly inside: boolean;
}

export interface JunctionDecision {
  readonly vehicleId: string;
  readonly action: 'yield' | 'enter' | 'inside';
  readonly reservationHeld: boolean;
}

const DIRECTIONS: readonly CardinalDirection[] = ['north', 'east', 'south', 'west'];
const DIRECTION_VECTORS: Readonly<Record<CardinalDirection, readonly [number, number]>> = {
  north: [0, 1],
  east: [1, 0],
  south: [0, -1],
  west: [-1, 0],
};
const PATH_SAMPLE_COUNT = 20;
const PATH_CONFLICT_DISTANCE = 0.3;

/** Chooses a seeded outgoing road edge and avoids an immediate U-turn when possible. */
export function chooseNextRoadEdge(
  outgoingEdges: readonly RoadGraphEdge[],
  currentNodeId: string,
  previousNodeId: string | undefined,
  random: () => number,
): RoadGraphEdge | undefined {
  const outgoing = outgoingEdges
    .filter((edge) => edge.from === currentNodeId)
    .slice()
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const alternatives =
    previousNodeId === undefined ? outgoing : outgoing.filter((edge) => edge.to !== previousNodeId);
  const candidates = alternatives.length > 0 ? alternatives : outgoing;
  if (candidates.length === 0) {
    return undefined;
  }

  const sample = random();
  const normalizedSample = Number.isFinite(sample) ? Math.max(0, Math.min(0.999999999, sample)) : 0;
  const index = Math.floor(normalizedSample * candidates.length);
  return candidates[index];
}

/** Resolves unsignalized junction requests and retains reservations while vehicles are inside. */
export function arbitrateJunction(intents: readonly JunctionIntent[]): JunctionDecision[] {
  const ordered = intents
    .slice()
    .sort(
      (left, right) =>
        left.arrivalTick - right.arrivalTick || compareIds(left.vehicleId, right.vehicleId),
    );
  const inside = ordered.filter((intent) => intent.inside);
  const waiting = ordered.filter((intent) => !intent.inside);
  const candidates = waiting.filter(
    (intent) => !inside.some((reservation) => junctionPathsConflict(intent, reservation)),
  );
  const preferred = candidates.filter(
    (candidate) =>
      !candidates.some(
        (other) =>
          other.vehicleId !== candidate.vehicleId &&
          junctionPathsConflict(candidate, other) &&
          mustYieldTo(candidate, other),
      ),
  );
  const deadlockFallback = preferred.length === 0 ? candidates.slice(0, 1) : preferred;
  const entering: JunctionIntent[] = [];

  for (const candidate of deadlockFallback) {
    if (!entering.some((reservation) => junctionPathsConflict(candidate, reservation))) {
      entering.push(candidate);
    }
  }

  return ordered.map((intent) => {
    if (intent.inside) {
      return { vehicleId: intent.vehicleId, action: 'inside', reservationHeld: true };
    }
    if (entering.some((candidate) => candidate.vehicleId === intent.vehicleId)) {
      return { vehicleId: intent.vehicleId, action: 'enter', reservationHeld: true };
    }
    return { vehicleId: intent.vehicleId, action: 'yield', reservationHeld: false };
  });
}

/** Returns whether two sampled vehicle centerlines occupy the same junction space. */
export function junctionPathsConflict(first: JunctionIntent, second: JunctionIntent): boolean {
  if (first.vehicleId === second.vehicleId) {
    return false;
  }
  return PATH_CONFLICTS.get(conflictKey(movementKey(first), movementKey(second))) ?? true;
}

function samplePath(intent: JunctionIntent): Array<readonly [number, number]> {
  const approach = DIRECTION_VECTORS[intent.approachDirection];
  const exit = DIRECTION_VECTORS[intent.exitDirection];
  const startX = -approach[0];
  const startY = -approach[1];
  const endX = exit[0];
  const endY = exit[1];
  const controlOneX = startX + approach[0] * 0.72;
  const controlOneY = startY + approach[1] * 0.72;
  const controlTwoX = endX - exit[0] * 0.72;
  const controlTwoY = endY - exit[1] * 0.72;
  const points: Array<readonly [number, number]> = [];

  for (let index = 0; index <= PATH_SAMPLE_COUNT; index += 1) {
    const t = index / PATH_SAMPLE_COUNT;
    const inverse = 1 - t;
    const inverseSquared = inverse * inverse;
    const tSquared = t * t;
    const x =
      inverseSquared * inverse * startX +
      3 * inverseSquared * t * controlOneX +
      3 * inverse * tSquared * controlTwoX +
      tSquared * t * endX;
    const y =
      inverseSquared * inverse * startY +
      3 * inverseSquared * t * controlOneY +
      3 * inverse * tSquared * controlTwoY +
      tSquared * t * endY;
    points.push([x, y]);
  }
  return points;
}

function segmentDistanceSquared(
  firstStart: readonly [number, number],
  firstEnd: readonly [number, number],
  secondStart: readonly [number, number],
  secondEnd: readonly [number, number],
): number {
  const firstVectorX = firstEnd[0] - firstStart[0];
  const firstVectorY = firstEnd[1] - firstStart[1];
  const secondVectorX = secondEnd[0] - secondStart[0];
  const secondVectorY = secondEnd[1] - secondStart[1];
  const denominator = cross(firstVectorX, firstVectorY, secondVectorX, secondVectorY);
  if (Math.abs(denominator) > 1e-8) {
    const deltaX = secondStart[0] - firstStart[0];
    const deltaY = secondStart[1] - firstStart[1];
    const firstAlong = cross(deltaX, deltaY, secondVectorX, secondVectorY) / denominator;
    const secondAlong = cross(deltaX, deltaY, firstVectorX, firstVectorY) / denominator;
    if (firstAlong >= 0 && firstAlong <= 1 && secondAlong >= 0 && secondAlong <= 1) {
      return 0;
    }
  }
  return Math.min(
    pointSegmentDistanceSquared(firstStart, secondStart, secondEnd),
    pointSegmentDistanceSquared(firstEnd, secondStart, secondEnd),
    pointSegmentDistanceSquared(secondStart, firstStart, firstEnd),
    pointSegmentDistanceSquared(secondEnd, firstStart, firstEnd),
  );
}

function pointSegmentDistanceSquared(
  point: readonly [number, number],
  start: readonly [number, number],
  end: readonly [number, number],
): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  const projection =
    lengthSquared > 0
      ? Math.max(
          0,
          Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared),
        )
      : 0;
  const offsetX = point[0] - start[0] - dx * projection;
  const offsetY = point[1] - start[1] - dy * projection;
  return offsetX * offsetX + offsetY * offsetY;
}

function cross(firstX: number, firstY: number, secondX: number, secondY: number): number {
  return firstX * secondY - firstY * secondX;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isApproachOnRight(
  egoApproach: CardinalDirection,
  otherApproach: CardinalDirection,
): boolean {
  const egoIndex = DIRECTIONS.indexOf(egoApproach);
  const otherIndex = DIRECTIONS.indexOf(otherApproach);
  return (egoIndex + DIRECTIONS.length - 1) % DIRECTIONS.length === otherIndex;
}

function mustYieldTo(candidate: JunctionIntent, other: JunctionIntent): boolean {
  const candidateDirectionIndex = DIRECTIONS.indexOf(candidate.approachDirection);
  const leftDirection =
    DIRECTIONS[(candidateDirectionIndex + DIRECTIONS.length - 1) % DIRECTIONS.length];
  const isLeftTurn = candidate.exitDirection === leftDirection;
  const otherIsOncomingStraight =
    isOpposite(candidate.approachDirection, other.approachDirection) &&
    other.exitDirection === other.approachDirection;
  if (isLeftTurn && otherIsOncomingStraight) {
    return true;
  }
  return isApproachOnRight(candidate.approachDirection, other.approachDirection);
}

function isOpposite(first: CardinalDirection, second: CardinalDirection): boolean {
  return (DIRECTIONS.indexOf(first) + 2) % DIRECTIONS.length === DIRECTIONS.indexOf(second);
}

function movementKey(intent: Pick<JunctionIntent, 'approachDirection' | 'exitDirection'>): string {
  return `${intent.approachDirection}>${intent.exitDirection}`;
}

function conflictKey(firstMovement: string, secondMovement: string): string {
  return firstMovement < secondMovement
    ? `${firstMovement}|${secondMovement}`
    : `${secondMovement}|${firstMovement}`;
}

function pathsConflictByGeometry(first: JunctionIntent, second: JunctionIntent): boolean {
  if (
    isOpposite(first.approachDirection, second.approachDirection) &&
    first.exitDirection === first.approachDirection &&
    second.exitDirection === second.approachDirection
  ) {
    return false;
  }

  const firstPath = samplePath(first);
  const secondPath = samplePath(second);
  const thresholdSquared = PATH_CONFLICT_DISTANCE * PATH_CONFLICT_DISTANCE;
  for (let firstIndex = 0; firstIndex < firstPath.length - 1; firstIndex += 1) {
    const firstStart = firstPath[firstIndex];
    const firstEnd = firstPath[firstIndex + 1];
    if (!firstStart || !firstEnd) {
      continue;
    }
    for (let secondIndex = 0; secondIndex < secondPath.length - 1; secondIndex += 1) {
      const secondStart = secondPath[secondIndex];
      const secondEnd = secondPath[secondIndex + 1];
      if (!secondStart || !secondEnd) {
        continue;
      }
      if (
        segmentDistanceSquared(firstStart, firstEnd, secondStart, secondEnd) <= thresholdSquared
      ) {
        return true;
      }
    }
  }
  return false;
}

function buildPathConflictCache(): ReadonlyMap<string, boolean> {
  const movements: JunctionIntent[] = DIRECTIONS.flatMap((approachDirection) =>
    DIRECTIONS.map((exitDirection) => ({
      vehicleId: `${approachDirection}-${exitDirection}`,
      arrivalTick: 0,
      approachDirection,
      exitDirection,
      stopped: true,
      inside: false,
    })),
  );
  const conflicts = new Map<string, boolean>();
  for (let firstIndex = 0; firstIndex < movements.length; firstIndex += 1) {
    const first = movements[firstIndex];
    if (!first) {
      continue;
    }
    for (let secondIndex = firstIndex; secondIndex < movements.length; secondIndex += 1) {
      const second = movements[secondIndex];
      if (!second) {
        continue;
      }
      conflicts.set(
        conflictKey(movementKey(first), movementKey(second)),
        pathsConflictByGeometry(first, second),
      );
    }
  }
  return conflicts;
}

const PATH_CONFLICTS = buildPathConflictCache();
