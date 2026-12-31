import { describe, expect, it } from 'vitest';

import {
  PedestrianQueueSlots,
  pedestrianCrowdBody,
  pedestrianRadius,
  pedestrianSeparation,
  queueSlotPosition,
} from './pedestrian-crowd';

describe('pedestrian crowd policy', () => {
  it('maps visible body sizes to the existing center-spacing policy', () => {
    const firstRadius = pedestrianRadius(11, 42);
    const secondRadius = pedestrianRadius(11, 43);
    const firstBody = pedestrianCrowdBody(firstRadius);
    const secondBody = pedestrianCrowdBody(secondRadius);

    expect(firstBody.radius + secondBody.radius + firstBody.personalClearance).toBeCloseTo(
      pedestrianSeparation(firstRadius, secondRadius),
    );
    expect(firstBody.personalClearance).toBe(0.08 / 1.5);
  });

  it('keeps queue allocations stable and reuses a released slot', () => {
    const slots = new PedestrianQueueSlots();
    expect(slots.acquire('stop-a', 10)).toBe(0);
    expect(slots.acquire('stop-a', 11)).toBe(1);
    expect(slots.acquire('stop-a', 10)).toBe(0);
    expect(slots.release('stop-a', 10)).toBe(true);
    expect(slots.getSlot('stop-a', 10)).toBeUndefined();
    expect(slots.acquire('stop-a', 12)).toBe(0);
    expect(slots.getSlot('stop-a', 11)).toBe(1);
  });

  it('places queue positions along the supplied sidewalk tangent within its clear run', () => {
    const platform = { x: 4, y: 3 };
    const first = queueSlotPosition(platform, { x: 1, y: 0 }, 0, 0.2, 2);
    const second = queueSlotPosition(platform, { x: 1, y: 0 }, 1, 0.2, 2);
    const overflow = queueSlotPosition(platform, { x: 1, y: 0 }, 6, 0.2, 2);
    expect(first).toEqual(platform);
    expect(second?.x).toBeCloseTo(4 - 0.52 / 1.5);
    expect(second?.y).toBe(3);
    expect(overflow).toBeUndefined();
  });

  it('keeps seeded body radii stable and bounded', () => {
    expect(pedestrianRadius(11, 42)).toBe(pedestrianRadius(11, 42));
    expect(pedestrianRadius(11, 42)).toBeGreaterThanOrEqual(0.18);
    expect(pedestrianRadius(11, 42)).toBeLessThanOrEqual(0.22);
    expect(pedestrianRadius(11, 42)).not.toBe(pedestrianRadius(12, 42));
  });
});
