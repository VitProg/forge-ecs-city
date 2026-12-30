import { describe, expect, it } from 'vitest';

import {
  createPedestrianCrowdIndex,
  PedestrianQueueSlots,
  pedestrianRadius,
  queueSlotPosition,
} from './pedestrian-crowd';

describe('pedestrian crowd helper', () => {
  it('returns broad-phase candidates from overlapping cells after updates', () => {
    const index = createPedestrianCrowdIndex(1);
    index.add({ id: 1, position: { x: 0.1, y: 0.1 }, radius: 0.2 });
    index.add({ id: 2, position: { x: 5, y: 5 }, radius: 0.2 });
    index.add({ id: 3, position: { x: 10, y: 10 }, radius: 0.2 });
    index.update(2, { x: -0.2, y: 0.2 });

    const candidates = index.queryCandidates({ x: 0, y: 0 }, 0.5);
    expect(candidates.map((member) => member.id).sort((left, right) => left - right)).toEqual([
      1, 2,
    ]);
    expect(candidates.find((member) => member.id === 2)?.position).toEqual({ x: -0.2, y: 0.2 });
  });

  it('resolves a same-seed crowd deterministically without corridor escape', () => {
    const resolveCrowd = (): Array<{ x: number; y: number }> => {
      const index = createPedestrianCrowdIndex(1.2);
      const initial = Array.from({ length: 8 }, (_, offset) => ({
        id: offset + 1,
        position: { x: offset * 0.52, y: 0 },
        radius: pedestrianRadius(73, offset + 1),
      }));
      for (const member of initial) index.add(member);
      const result: Array<{ x: number; y: number }> = [];

      for (const member of initial) {
        const position = index.resolve({
          id: member.id,
          from: { x: 0, y: 0 },
          to: { x: 10, y: 0 },
          desiredPosition: { x: member.position.x + 0.08, y: 0 },
          radius: member.radius,
          corridorHalfWidth: 0.7,
          seed: 73,
          maxMoveDistance: 0.1,
        });
        index.update(member.id, position);
        result.push(position);
      }

      return result;
    };

    const first = resolveCrowd();
    const repeated = resolveCrowd();
    expect(first).toEqual(repeated);
    expect(first.every((point) => Math.abs(point.y) <= 0.52)).toBe(true);
    expect(first.every((point, index) => point.x >= index * 0.52 - 0.02)).toBe(true);
  });

  it('keeps converging residents on bounded, non-oscillating steps', () => {
    const index = createPedestrianCrowdIndex();
    let positions = [
      { x: 3, y: 0 },
      { x: 4, y: 0 },
    ];
    const radii = [0.2, 0.2];

    for (let tick = 0; tick < 30; tick++) {
      index.clear();
      for (let resident = 0; resident < positions.length; resident++) {
        index.add({ id: resident + 1, position: positions[resident]!, radius: radii[resident]! });
      }
      const next = positions.map((position, resident) => {
        const desiredX = resident === 0 ? 3.5 : 3.5;
        const resolved = index.resolve({
          id: resident + 1,
          from: { x: 0, y: 0 },
          to: { x: 10, y: 0 },
          desiredPosition: { x: desiredX, y: 0 },
          radius: radii[resident]!,
          corridorHalfWidth: 0.7,
          seed: 44,
          maxMoveDistance: 0.1,
        });
        expect(Math.hypot(resolved.x - position.x, resolved.y - position.y)).toBeLessThanOrEqual(
          0.1001,
        );
        expect(resolved.x).toBeGreaterThanOrEqual(position.x - 0.0201);
        index.update(resident + 1, resolved);
        return resolved;
      });
      const spacing = Math.hypot(next[0]!.x - next[1]!.x, next[0]!.y - next[1]!.y);
      expect(spacing).toBeGreaterThanOrEqual(0.319);
      positions = next;
    }
  });

  it('lets opposing residents pass in a corridor with room for two bodies', () => {
    const index = createPedestrianCrowdIndex();
    let positions = [
      { x: 4, y: 0 },
      { x: 6, y: 0 },
    ];
    const directions = [1, -1];
    let passed = false;

    for (let tick = 0; tick < 100; tick++) {
      index.clear();
      for (let resident = 0; resident < 2; resident++) {
        index.add({ id: resident + 1, position: positions[resident]!, radius: 0.2 });
      }
      const next = positions.map((position, resident) => {
        const from = resident === 0 ? { x: 0, y: 0 } : { x: 10, y: 0 };
        const to = resident === 0 ? { x: 10, y: 0 } : { x: 0, y: 0 };
        const desired = {
          x: position.x + directions[resident]! * 0.1,
          y: position.y,
        };
        const resolved = index.resolve({
          id: resident + 1,
          from,
          to,
          desiredPosition: desired,
          radius: 0.2,
          corridorHalfWidth: 0.72,
          maxMoveDistance: 0.1,
          seed: 33,
        });
        index.update(resident + 1, resolved);
        return resolved;
      });
      const spacing = Math.hypot(next[0]!.x - next[1]!.x, next[0]!.y - next[1]!.y);
      expect(spacing).toBeGreaterThanOrEqual(0.319);
      expect(
        Math.hypot(next[0]!.x - positions[0]!.x, next[0]!.y - positions[0]!.y),
      ).toBeLessThanOrEqual(0.1001);
      expect(
        Math.hypot(next[1]!.x - positions[1]!.x, next[1]!.y - positions[1]!.y),
      ).toBeLessThanOrEqual(0.1001);
      positions = next;
      if (positions[0]!.x > positions[1]!.x) {
        passed = true;
        break;
      }
    }

    expect(passed, JSON.stringify(positions)).toBe(true);
  });

  it('continues around a graph corner without jumping to the next edge origin', () => {
    const index = createPedestrianCrowdIndex();
    let position = { x: 1.48, y: 4 };
    for (let tick = 0; tick < 20; tick++) {
      index.clear();
      index.add({ id: 21, position, radius: 0.2 });
      const next = index.resolve({
        id: 21,
        from: { x: 1.6, y: 4 },
        to: { x: 3, y: 4 },
        desiredPosition: { x: Math.max(1.6, position.x) + 0.05, y: 4 },
        radius: 0.2,
        corridorHalfWidth: 0.72,
        maxMoveDistance: 0.05,
        seed: 23,
      });
      expect(Math.hypot(next.x - position.x, next.y - position.y)).toBeLessThanOrEqual(0.0501);
      position = next;
    }
    expect(position.x).toBeGreaterThan(1.8);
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

  it('keeps the stable lane bias anchored to the graph segment without drift', () => {
    const index = createPedestrianCrowdIndex();
    let position = { x: 2, y: 0 };
    index.add({ id: 21, position, radius: 0.2 });

    for (let tick = 0; tick < 40; tick++) {
      index.clear();
      index.add({ id: 21, position, radius: 0.2 });
      position = index.resolve({
        id: 21,
        from: { x: 0, y: 0 },
        to: { x: 10, y: 0 },
        desiredPosition: { x: 2, y: 0 },
        radius: 0.2,
        corridorHalfWidth: 0.55,
        seed: 9,
        maxMoveDistance: 0.12,
      });
      index.update(21, position);
    }

    expect(position.x).toBeCloseTo(2, 8);
    expect(Math.abs(position.y)).toBeCloseTo(0.28, 8);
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

it('rejoins a new corner corridor gradually when the incoming offset is outside it', () => {
  const crowd = createPedestrianCrowdIndex();
  let position = { x: 1.0, y: 4 };
  for (let tick = 0; tick < 30; tick++) {
    crowd.clear();
    crowd.add({ id: 1, position, radius: 0.2 });
    const next = crowd.resolve({
      id: 1,
      from: { x: 1.6, y: 4 },
      to: { x: 1.6, y: 6 },
      desiredPosition: { x: 1.6, y: position.y + 0.05 },
      radius: 0.2,
      corridorHalfWidth: 0.72,
      maxMoveDistance: 0.05,
      seed: 1,
    });
    expect(Math.hypot(next.x - position.x, next.y - position.y)).toBeLessThanOrEqual(0.0501);
    position = next;
  }
  expect(position.y).toBeGreaterThan(4.5);
  expect(position.x).toBeGreaterThan(1.05);
});

it('keeps a reverse waiting queue clear of the incoming crossing lane', () => {
  const crowd = createPedestrianCrowdIndex();
  let waiting = { x: 0, y: 0.28 };
  let crossing = { x: -0.5, y: 0.28 };
  for (let tick = 0; tick < 40; tick++) {
    crowd.clear();
    crowd.add({ id: 1, position: waiting, radius: 0.2 });
    crowd.add({ id: 2, position: crossing, radius: 0.2 });
    waiting = crowd.resolve({
      id: 1,
      from: { x: 0, y: 0 },
      to: { x: 2, y: 0 },
      desiredPosition: { x: 0, y: 0 },
      laneOffset: -0.28,
      radius: 0.2,
      corridorHalfWidth: 0.72,
      maxMoveDistance: 0.05,
      seed: 1,
    });
    crowd.update(1, waiting);
    crossing = crowd.resolve({
      id: 2,
      from: { x: -3, y: 0 },
      to: { x: 0, y: 0 },
      desiredPosition: { x: Math.min(0, crossing.x + 0.05), y: 0 },
      radius: 0.2,
      corridorHalfWidth: 0.72,
      maxMoveDistance: 0.05,
      seed: 1,
    });
    expect(Math.hypot(waiting.x - crossing.x, waiting.y - crossing.y)).toBeGreaterThanOrEqual(
      0.319,
    );
  }
  expect(waiting.y).toBeLessThan(-0.2);
  expect(crossing.x).toBeGreaterThan(-0.05);
});

it('clears a compressed corner after recovery without intersecting the visible bodies', () => {
  const crowd = createPedestrianCrowdIndex();
  const obstacle = { x: -0.14, y: 0.295 };
  const current = { x: 0, y: 0 };
  crowd.add({ id: 1, position: current, radius: 0.2 });
  crowd.add({ id: 2, position: obstacle, radius: 0.2 });
  const next = crowd.resolve({
    id: 1,
    from: { x: 2, y: 0 },
    to: { x: -2, y: 0 },
    desiredPosition: { x: -0.05, y: 0 },
    radius: 0.2,
    corridorHalfWidth: 0.72,
    maxMoveDistance: 0.05,
    recovering: true,
    seed: 1,
  });
  expect(next.x).toBeLessThan(-0.02);
  expect(Math.hypot(next.x - obstacle.x, next.y - obstacle.y)).toBeGreaterThanOrEqual(
    0.4 * Math.SQRT1_2 + 0.0049,
  );
  expect(Math.hypot(next.x, next.y)).toBeLessThanOrEqual(0.0501);
});
