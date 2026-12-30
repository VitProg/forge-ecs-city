export type CardinalDirection = 'north' | 'east' | 'south' | 'west';

export interface RoadGraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

export interface RoadDestinationPlan {
  readonly goalNodeId: string;
  readonly edgeIds: readonly string[];
  readonly hopDistance: number;
}

export interface TrafficPoint {
  readonly x: number;
  readonly y: number;
}

export interface PreparedTrafficSegment {
  readonly start: TrafficPoint;
  readonly end: TrafficPoint;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly length: number;
  readonly direction: TrafficPoint;
  readonly cumulativeStart: number;
}

export interface PreparedTrafficPath {
  readonly points: readonly TrafficPoint[];
  readonly segments: readonly (PreparedTrafficSegment | undefined)[];
  readonly length: number;
}

/** Precomputes immutable segment geometry for repeated traffic-path queries. */
export function prepareTrafficPath(points: readonly TrafficPoint[]): PreparedTrafficPath {
  const segments: Array<PreparedTrafficSegment | undefined> = new Array(points.length);
  let cumulativeLength = 0;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (!start || !end) {
      continue;
    }
    const deltaX = end.x - start.x;
    const deltaY = end.y - start.y;
    const length = Math.hypot(deltaX, deltaY);
    segments[index] = {
      start,
      end,
      deltaX,
      deltaY,
      length,
      direction: length > 0 ? { x: deltaX / length, y: deltaY / length } : { x: 0, y: 0 },
      cumulativeStart: cumulativeLength,
    };
    cumulativeLength += length;
  }
  return { points, segments, length: cumulativeLength };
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

/** Caps motion at the safe body gap to an ahead same-lane leader, including a near merge. */
export function constrainFollowerAdvance(
  followerPath: readonly TrafficPoint[],
  leaderPath: readonly TrafficPoint[],
  desiredMove: number,
  followerHalfLength: number,
  leaderHalfLength: number,
  laneTolerance = 0.85,
  mergeApproachTolerance = 1.5,
  bodyGap = 0.55,
  preparedFollowerPath?: PreparedTrafficPath,
  preparedLeaderPath?: PreparedTrafficPath,
): number {
  if (followerPath.length < 2 || leaderPath.length === 0) {
    return desiredMove;
  }
  const followerGeometry = preparedFollowerPath ?? prepareTrafficPath(followerPath);
  const leaderGeometry = preparedLeaderPath ?? prepareTrafficPath(leaderPath);
  const currentProjection = projectTrafficPoint(followerGeometry, leaderPath[0]!);
  if (
    !currentProjection ||
    currentProjection.alongDistance <= 0.1 ||
    currentProjection.lateralDistance > mergeApproachTolerance
  ) {
    return desiredMove;
  }
  const leaderFirstNext = leaderPath[1];
  const leaderFirstSegment = leaderGeometry.segments[1];
  const leaderDirection = leaderFirstNext
    ? (leaderFirstSegment?.direction ??
      normalizeTrafficVector(
        leaderFirstNext.x - leaderPath[0]!.x,
        leaderFirstNext.y - leaderPath[0]!.y,
      ))
    : currentProjection.direction;
  if (dotTraffic(currentProjection.direction, leaderDirection) < 0.2) {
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
      const segment = leaderGeometry.segments[pointIndex];
      if (segment) {
        leaderDistance += segment.length;
      } else {
        leaderDistance += trafficDistance(previousPoint, leaderPoint);
      }
    }
    const projection = projectTrafficPoint(followerGeometry, leaderPoint);
    if (
      !projection ||
      projection.alongDistance <= 0.1 ||
      projection.lateralDistance > laneTolerance
    ) {
      continue;
    }
    const direction = trafficDirectionAtDistance(leaderGeometry, leaderDistance);
    if (dotTraffic(projection.direction, direction) < 0.7) {
      continue;
    }
    allowedMove = Math.min(
      allowedMove,
      Math.max(0, projection.alongDistance - leaderDistance - safeCenterDistance),
    );
  }
  return allowedMove;
}

function projectTrafficPoint(
  path: PreparedTrafficPath,
  target: TrafficPoint,
): { alongDistance: number; lateralDistance: number; direction: TrafficPoint } | undefined {
  let bestAlongDistance = 0;
  let bestLateralSquared = Number.POSITIVE_INFINITY;
  let bestDirection: TrafficPoint = { x: 0, y: 0 };
  for (let index = 1; index < path.points.length; index += 1) {
    const segment = path.segments[index];
    if (!segment) {
      continue;
    }
    const projection =
      segment.length > 0
        ? Math.max(
            0,
            Math.min(
              1,
              ((target.x - segment.start.x) * segment.deltaX +
                (target.y - segment.start.y) * segment.deltaY) /
                (segment.length * segment.length),
            ),
          )
        : 0;
    const projectedX = segment.start.x + segment.deltaX * projection;
    const projectedY = segment.start.y + segment.deltaY * projection;
    const offsetX = target.x - projectedX;
    const offsetY = target.y - projectedY;
    const lateralSquared = offsetX * offsetX + offsetY * offsetY;
    if (lateralSquared < bestLateralSquared) {
      bestLateralSquared = lateralSquared;
      bestAlongDistance = segment.cumulativeStart + segment.length * projection;
      bestDirection = segment.direction;
    }
  }
  return Number.isFinite(bestLateralSquared)
    ? {
        alongDistance: bestAlongDistance,
        lateralDistance: Math.sqrt(bestLateralSquared),
        direction: bestDirection,
      }
    : undefined;
}

function trafficDirectionAtDistance(
  path: PreparedTrafficPath,
  targetDistance: number,
): TrafficPoint {
  for (let index = 1; index < path.points.length; index += 1) {
    const segment = path.segments[index];
    if (!segment) {
      continue;
    }
    if (
      segment.cumulativeStart + segment.length >= targetDistance ||
      index === path.points.length - 1
    ) {
      return segment.direction;
    }
  }
  return { x: 0, y: 0 };
}

function normalizeTrafficVector(x: number, y: number): TrafficPoint {
  const length = Math.hypot(x, y);
  return length > 0 ? { x: x / length, y: y / length } : { x: 0, y: 0 };
}

function dotTraffic(first: TrafficPoint, second: TrafficPoint): number {
  return first.x * second.x + first.y * second.y;
}

function trafficDistance(first: TrafficPoint, second: TrafficPoint): number {
  return Math.hypot(second.x - first.x, second.y - first.y);
}

/** Chooses a reachable seeded junction goal and a shortest directed route to it. */
export function chooseRoadDestinationPlan(
  edges: readonly RoadGraphEdge[],
  currentEdge: RoadGraphEdge,
  random: () => number,
): RoadDestinationPlan | undefined {
  const outgoingByNode = new Map<string, RoadGraphEdge[]>();
  for (const edge of edges) {
    const outgoing = outgoingByNode.get(edge.from) ?? [];
    outgoing.push(edge);
    outgoingByNode.set(edge.from, outgoing);
  }
  for (const outgoing of outgoingByNode.values()) {
    outgoing.sort((left, right) => compareIds(left.id, right.id));
  }

  interface SearchState {
    readonly previousNodeId: string;
    readonly nodeId: string;
    readonly edgeIds: readonly string[];
    readonly distance: number;
  }
  const queue: SearchState[] = [
    {
      previousNodeId: currentEdge.from,
      nodeId: currentEdge.to,
      edgeIds: [],
      distance: 0,
    },
  ];
  const visited = new Set([`${currentEdge.from}\u0000${currentEdge.to}`]);
  const destinations = new Map<string, SearchState>();

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const state = queue[cursor];
    if (!state) {
      continue;
    }
    const outgoing = outgoingByNode.get(state.nodeId) ?? [];
    const alternatives = outgoing.filter((edge) => edge.to !== state.previousNodeId);
    const candidates = alternatives.length > 0 ? alternatives : outgoing;
    for (const edge of candidates) {
      const stateKey = `${state.nodeId}\u0000${edge.to}`;
      if (visited.has(stateKey)) {
        continue;
      }
      visited.add(stateKey);
      const nextState: SearchState = {
        previousNodeId: state.nodeId,
        nodeId: edge.to,
        edgeIds: [...state.edgeIds, edge.id],
        distance: state.distance + 1,
      };
      queue.push(nextState);
      const existing = destinations.get(edge.to);
      if (!existing || nextState.distance < existing.distance) {
        destinations.set(edge.to, nextState);
      }
    }
  }

  const reachable = [...destinations.values()];
  if (reachable.length === 0) {
    return undefined;
  }
  const maxDistance = Math.max(...reachable.map((destination) => destination.distance));
  const sample = random();
  const normalizedSample = Number.isFinite(sample) ? Math.max(0, Math.min(0.999999999, sample)) : 0;
  const targetDistance = 1 + Math.floor(normalizedSample * maxDistance);
  const layer = reachable.filter((destination) => destination.distance === targetDistance);
  const destinationSample = random();
  const normalizedDestination = Number.isFinite(destinationSample)
    ? Math.max(0, Math.min(0.999999999, destinationSample))
    : 0;
  const destination = layer[Math.floor(normalizedDestination * layer.length)];
  return destination
    ? {
        goalNodeId: destination.nodeId,
        edgeIds: [currentEdge.id, ...destination.edgeIds],
        hopDistance: destination.distance,
      }
    : undefined;
}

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
  const lane = 0.56 / 2.4;
  const startX = -approach[0] - approach[1] * lane;
  const startY = -approach[1] + approach[0] * lane;
  const endX = exit[0] - exit[1] * lane;
  const endY = exit[1] + exit[0] * lane;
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
  return (egoIndex + 1) % DIRECTIONS.length === otherIndex;
}

/** Explains a real priority conflict using the approaching road and the selected turn. */
export function getPriorityYieldReason(
  candidate: JunctionIntent,
  other: JunctionIntent,
): 'wait-right' | 'oncoming' | undefined {
  if (candidate.vehicleId === other.vehicleId || !junctionPathsConflict(candidate, other)) {
    return undefined;
  }
  const index = DIRECTIONS.indexOf(candidate.approachDirection);
  const otherIndex = DIRECTIONS.indexOf(other.approachDirection);
  const isLeftTurn = candidate.exitDirection === DIRECTIONS[(index + 1) % DIRECTIONS.length];
  const oncomingHasPriority =
    isOpposite(candidate.approachDirection, other.approachDirection) &&
    (other.exitDirection === other.approachDirection ||
      other.exitDirection === DIRECTIONS[(otherIndex + DIRECTIONS.length - 1) % DIRECTIONS.length]);
  if (isLeftTurn && oncomingHasPriority) {
    return 'oncoming';
  }
  return isApproachOnRight(candidate.approachDirection, other.approachDirection)
    ? 'wait-right'
    : undefined;
}

function mustYieldTo(candidate: JunctionIntent, other: JunctionIntent): boolean {
  return getPriorityYieldReason(candidate, other) !== undefined;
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
