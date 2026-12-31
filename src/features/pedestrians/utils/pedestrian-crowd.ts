import type { Point2 } from '../../../shared/contracts';

const FOLLOWING_GAP = 0.08;
const CROWD_DENSITY = 1.5;

/** Size values that preserve the existing pedestrian center-spacing policy. */
export interface PedestrianCrowdBodySize {
  readonly radius: number;
  readonly personalClearance: number;
}

/** Returns a deterministic physical radius shared by simulation and renderer. */
export function pedestrianRadius(seed: number, id: number): number {
  const hash = stableHash(seed, id);
  return 0.18 + (hash / 0xffffffff) * 0.04;
}

/** Maps a visual radius to CrowdBody values with the existing density factor. */
export function pedestrianCrowdBody(physicalRadius: number): PedestrianCrowdBodySize {
  return {
    radius: physicalRadius / CROWD_DENSITY,
    personalClearance: FOLLOWING_GAP / CROWD_DENSITY,
  };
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

/** Returns a stable unsigned hash for a seed and ECS entity ID. */
function stableHash(seed: number, id: number): number {
  let hash = (Math.trunc(seed) ^ Math.imul(Math.trunc(id), 0x9e3779b1)) >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  return (hash ^ (hash >>> 16)) >>> 0;
}
