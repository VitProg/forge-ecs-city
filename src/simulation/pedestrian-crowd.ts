import type { Point2 } from '../shared/contracts';

const DEFAULT_RADIUS = 0.2;
const LANE_BIAS = 0.28;
const FOLLOWING_GAP = 0.08;
const CROWD_DENSITY = 1.5;
const MAX_LATERAL_ADJUSTMENT = 0.1;

/** A resident currently indexed for local pedestrian separation. */
export interface PedestrianCrowdMember {
  readonly id: number;
  readonly position: Point2;
  readonly radius: number;
}

/** Inputs for resolving one desired walking position on a sidewalk corridor. */
export interface PedestrianCrowdResolveRequest {
  readonly id: number;
  readonly from: Point2;
  readonly to: Point2;
  readonly desiredPosition: Point2;
  readonly radius: number;
  readonly corridorHalfWidth: number;
  readonly seed: number;
  /** Preferred side relative to this corridor, including reverse queue corridors. */
  readonly laneOffset?: number;
  /** Allows a bounded retreat while clearing a prolonged local deadlock. */
  readonly recovering?: boolean;
  /** Maximum distance this resident may move during the current simulation step. */
  readonly maxMoveDistance?: number;
}

/** Mutable per-tick spatial hash used to separate only nearby walking residents. */
export interface PedestrianCrowdIndex {
  clear(): void;
  add(member: PedestrianCrowdMember): void;
  update(id: number, position: Point2): void;
  /** Returns members in hash cells overlapping the requested search area. */
  queryCandidates(point: Point2, searchRadius: number): readonly PedestrianCrowdMember[];
  resolve(request: PedestrianCrowdResolveRequest): Point2;
}

/** Creates a local spatial hash for deterministic pedestrian separation. */
export function createPedestrianCrowdIndex(cellSize = 1.5): PedestrianCrowdIndex {
  const safeCellSize = Math.max(0.4, cellSize);
  const buckets = new Map<string, Map<number, PedestrianCrowdMember>>();
  const members = new Map<number, PedestrianCrowdMember>();

  const bucketKey = (x: number, y: number): string =>
    `${Math.floor(x / safeCellSize)},${Math.floor(y / safeCellSize)}`;

  const removeFromBucket = (member: PedestrianCrowdMember): void => {
    const key = bucketKey(member.position.x, member.position.y);
    const bucket = buckets.get(key);
    bucket?.delete(member.id);
    if (bucket?.size === 0) {
      buckets.delete(key);
    }
  };

  const store = (member: PedestrianCrowdMember): void => {
    members.set(member.id, member);
    const key = bucketKey(member.position.x, member.position.y);
    const bucket = buckets.get(key) ?? new Map<number, PedestrianCrowdMember>();
    bucket.set(member.id, member);
    buckets.set(key, bucket);
  };

  const nearby = (point: Point2, searchRadius: number): PedestrianCrowdMember[] => {
    const minX = Math.floor((point.x - searchRadius) / safeCellSize);
    const maxX = Math.floor((point.x + searchRadius) / safeCellSize);
    const minY = Math.floor((point.y - searchRadius) / safeCellSize);
    const maxY = Math.floor((point.y + searchRadius) / safeCellSize);
    const result: PedestrianCrowdMember[] = [];

    for (let cellY = minY; cellY <= maxY; cellY++) {
      for (let cellX = minX; cellX <= maxX; cellX++) {
        const bucket = buckets.get(`${cellX},${cellY}`);
        if (!bucket) {
          continue;
        }
        for (const member of bucket.values()) {
          result.push(member);
        }
      }
    }

    return result;
  };

  return {
    clear() {
      buckets.clear();
      members.clear();
    },
    add(member) {
      const current = members.get(member.id);
      if (current) {
        removeFromBucket(current);
      }
      store(member);
    },
    update(id, position) {
      const current = members.get(id);
      if (!current) {
        return;
      }
      removeFromBucket(current);
      store({ ...current, position });
    },
    queryCandidates(point, searchRadius) {
      return nearby(point, searchRadius);
    },
    resolve(request) {
      const deltaX = request.to.x - request.from.x;
      const deltaY = request.to.y - request.from.y;
      const pathLength = Math.hypot(deltaX, deltaY);
      if (pathLength < 0.0001) {
        return request.desiredPosition;
      }

      const tangent = { x: deltaX / pathLength, y: deltaY / pathLength };
      const normal = { x: -tangent.y, y: tangent.x };
      const maximumLateral = Math.max(0, request.corridorHalfWidth - request.radius);
      const current = members.get(request.id)?.position;
      if (!current) {
        return request.desiredPosition;
      }
      const maximumMove = Math.max(0, request.maxMoveDistance ?? 0.12);
      const laneBias = clamp(request.laneOffset ?? LANE_BIAS, -maximumLateral, maximumLateral);
      const currentDelta = {
        x: current.x - request.from.x,
        y: current.y - request.from.y,
      };
      // Preserve the short approach behind a new edge when turning around a graph corner.
      // Clamping it to zero would require a jump larger than this tick's movement budget.
      const currentAlong = currentDelta.x * tangent.x + currentDelta.y * tangent.y;
      const currentLateral = currentDelta.x * normal.x + currentDelta.y * normal.y;
      const transitionLateral = Math.max(maximumLateral, Math.abs(currentLateral));
      const desiredDelta = {
        x: request.desiredPosition.x - request.from.x,
        y: request.desiredPosition.y - request.from.y,
      };
      const desiredAlong = clamp(
        desiredDelta.x * tangent.x + desiredDelta.y * tangent.y,
        0,
        pathLength,
      );
      const desiredLateral = clamp(
        desiredDelta.x * normal.x + desiredDelta.y * normal.y + laneBias,
        -maximumLateral,
        maximumLateral,
      );
      const searchRadius =
        request.radius + DEFAULT_RADIUS + request.corridorHalfWidth + maximumMove;
      const neighbors = nearby(current, searchRadius)
        .filter((member) => member.id !== request.id)
        .sort((left, right) => left.id - right.id);
      const lateralStep = Math.min(MAX_LATERAL_ADJUSTMENT, maximumMove * 0.5);
      const lateralTowardPreferred =
        currentLateral + clamp(desiredLateral - currentLateral, -lateralStep, lateralStep);
      const lateralTargets = uniqueValues([
        currentLateral,
        lateralTowardPreferred,
        clamp(currentLateral + lateralStep, -transitionLateral, transitionLateral),
        clamp(currentLateral - lateralStep, -transitionLateral, transitionLateral),
      ]);
      const minAlong = currentAlong - (request.recovering ? maximumMove : 0.02);
      const maxAlong = Math.min(pathLength, currentAlong + maximumMove);
      const targetAlong = clamp(desiredAlong, minAlong, maxAlong);
      const alongTargets = uniqueValues([
        targetAlong,
        Math.min(
          targetAlong,
          currentAlong +
            Math.sqrt(Math.max(0, maximumMove * maximumMove - lateralStep * lateralStep)),
        ),
        clamp(targetAlong - maximumMove * 0.5, minAlong, maxAlong),
        currentAlong,
        ...(request.recovering ? [minAlong] : []),
      ]);
      const wantsForward = targetAlong > currentAlong + 0.00001;
      const currentClearance = neighbors.reduce(
        (minimum, neighbor) =>
          Math.min(
            minimum,
            pointDistance(current, neighbor.position) -
              pedestrianSeparation(request.radius, neighbor.radius),
          ),
        Number.POSITIVE_INFINITY,
      );
      let bestCost = Number.POSITIVE_INFINITY;
      let escapeCost = Number.POSITIVE_INFINITY;
      let escapePosition: Point2 | undefined;
      let bestPosition: Point2 | undefined;
      for (const along of alongTargets) {
        for (const lateral of lateralTargets) {
          if (
            Math.abs(currentLateral) > maximumLateral + 0.0001 &&
            Math.abs(lateral) >= Math.abs(currentLateral) - 0.00001
          ) {
            continue;
          }
          const candidate = pointOnCorridor(request.from, tangent, normal, along, lateral);
          if (pointDistance(candidate, current) > maximumMove + 0.0001) {
            continue;
          }
          let collides = false;
          let nearestClearance = Number.POSITIVE_INFINITY;
          for (const neighbor of neighbors) {
            const separation = pointDistance(candidate, neighbor.position);
            const preferredSeparation = pedestrianSeparation(request.radius, neighbor.radius);
            const currentSeparation = pointDistance(current, neighbor.position);
            // A recovery can use the actual square-body footprint without intersecting bodies.
            // Restore personal space gradually if a previous recovery compressed this pair.
            const requiredSeparation =
              request.recovering || currentSeparation < preferredSeparation - 0.0001
                ? Math.min(
                    preferredSeparation,
                    (request.radius + neighbor.radius) * Math.SQRT1_2 + 0.005,
                  )
                : preferredSeparation;
            nearestClearance = Math.min(nearestClearance, separation - preferredSeparation);
            if (separation < requiredSeparation) {
              collides = true;
              break;
            }
          }
          if (collides) {
            continue;
          }
          if (wantsForward && along <= currentAlong + 0.00001) {
            // Make room around a stationary obstacle instead of preferring an endless hold.
            const rejoinsLane =
              Math.abs(lateral - laneBias) < Math.abs(currentLateral - laneBias) - 0.00001;
            const improvesClearance = nearestClearance > currentClearance + 0.00001;
            const canRetreat = request.recovering && along < currentAlong - 0.00001;
            const candidateEscapeCost =
              Math.abs(lateral - laneBias) +
              Math.max(0, currentAlong - along) * 0.25 -
              Math.min(1, Math.max(0, nearestClearance));
            if (
              (rejoinsLane || improvesClearance || canRetreat) &&
              candidateEscapeCost < escapeCost
            ) {
              escapeCost = candidateEscapeCost;
              escapePosition = candidate;
            }
            continue;
          }
          const cost =
            pointDistance(candidate, request.desiredPosition) * 0.25 +
            pointDistance(candidate, current) * 0.18 +
            Math.abs(lateral - currentLateral) * 0.2 +
            Math.abs(lateral - laneBias) * 0.7 +
            Math.abs(along - targetAlong) * 0.12 -
            Math.max(0, along - currentAlong) * 2 -
            Math.min(0.25, Math.max(0, nearestClearance)) * 2;
          if (cost < bestCost) {
            bestPosition = candidate;
            bestCost = cost;
          }
        }
      }

      return bestPosition ?? escapePosition ?? current;
    },
  };
}

/** Returns a deterministic physical radius shared by simulation and renderer. */
export function pedestrianRadius(seed: number, id: number): number {
  const hash = stableHash(seed, id);
  return 0.18 + (hash / 0xffffffff) * 0.04;
}

/** Minimum center spacing for the visible pedestrian footprint and personal gap. */
export function pedestrianSeparation(firstRadius: number, secondRadius: number): number {
  return (firstRadius + secondRadius + FOLLOWING_GAP) / CROWD_DENSITY;
}

/** Tracks deterministic reusable queue slot indices per stop. */
export class PedestrianQueueSlots {
  private readonly slotsByStop = new Map<string, Map<number, number>>();

  /** Reserves the lowest free slot for a resident at a stop. */
  acquire(stopId: string, residentId: number): number {
    const slots = this.slotsByStop.get(stopId) ?? new Map<number, number>();
    const existing = slots.get(residentId);
    if (existing !== undefined) {
      return existing;
    }

    const occupied = new Set(slots.values());
    let slot = 0;
    while (occupied.has(slot)) {
      slot++;
    }
    slots.set(residentId, slot);
    this.slotsByStop.set(stopId, slots);
    return slot;
  }

  /** Releases a resident's slot after boarding or leaving the queue. */
  release(stopId: string, residentId: number): boolean {
    const slots = this.slotsByStop.get(stopId);
    if (!slots?.delete(residentId)) {
      return false;
    }
    if (slots.size === 0) {
      this.slotsByStop.delete(stopId);
    }
    return true;
  }

  /** Returns a resident's active slot index, if one is allocated. */
  getSlot(stopId: string, residentId: number): number | undefined {
    return this.slotsByStop.get(stopId)?.get(residentId);
  }
}

/** Places a queued pedestrian along the sidewalk behind a stop platform. */
export function queueSlotPosition(
  platformPosition: Point2,
  routeTangent: Point2,
  slotIndex: number,
  radius: number,
  maxDistance = Number.POSITIVE_INFINITY,
): Point2 | undefined {
  if (slotIndex < 0 || !Number.isInteger(slotIndex)) {
    return undefined;
  }
  const tangentLength = Math.hypot(routeTangent.x, routeTangent.y);
  if (tangentLength < 0.0001) {
    return undefined;
  }
  const offset = slotIndex * pedestrianSeparation(Math.max(radius, 0.22), Math.max(radius, 0.22));
  if (offset > maxDistance) {
    return undefined;
  }
  return {
    x: platformPosition.x - (routeTangent.x / tangentLength) * offset,
    y: platformPosition.y - (routeTangent.y / tangentLength) * offset,
  };
}

/** Returns the corridor position described by tangent and lateral coordinates. */
function pointOnCorridor(
  origin: Point2,
  tangent: Point2,
  normal: Point2,
  along: number,
  lateral: number,
): Point2 {
  return {
    x: origin.x + tangent.x * along + normal.x * lateral,
    y: origin.y + tangent.y * along + normal.y * lateral,
  };
}

/** Returns the Euclidean distance between two planar positions. */
function pointDistance(left: Point2, right: Point2): number {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

/** Returns a stable unsigned hash for a seed and ECS entity ID. */
function stableHash(seed: number, id: number): number {
  let hash = (Math.trunc(seed) ^ Math.imul(Math.trunc(id), 0x9e3779b1)) >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  return (hash ^ (hash >>> 16)) >>> 0;
}

/** Clamps a scalar to an inclusive interval. */
function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/** Removes repeated deterministic search choices. */
function uniqueValues(values: readonly number[]): number[] {
  return [...new Set(values)];
}
