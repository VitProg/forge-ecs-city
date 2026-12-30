import { describe, expect, it } from 'vitest';

import { groundPanOffset, groundPointAtScreen } from './camera-pan';

describe('ground camera pan', () => {
  it.each([
    [0, 390 / 844],
    [Math.PI / 4, 390 / 844],
    [Math.PI / 2, 390 / 844],
    [Math.PI, 390 / 844],
    [0, 1440 / 900],
    [Math.PI / 4, 1440 / 900],
    [Math.PI / 2, 1440 / 900],
    [Math.PI, 1440 / 900],
  ])('keeps the ground anchor under the pointer at yaw %s', (yaw, aspect) => {
    const base = {
      targetX: 1.5,
      targetY: 1.4,
      targetZ: -2.25,
      yaw,
      pitch: 0.7,
      distance: 36,
      fovDegrees: 48,
      aspect,
    };
    const pointer = { x: 0.31, y: -0.18 };
    const anchor = groundPointAtScreen(base, pointer.x, pointer.y);
    expect(anchor).toBeDefined();
    if (!anchor) {
      return;
    }

    const moved = { ...base, targetX: base.targetX + 4, targetZ: base.targetZ - 3 };
    const offset = groundPanOffset(moved, pointer.x, pointer.y, anchor);
    expect(offset).toBeDefined();
    if (!offset) {
      return;
    }
    const recentered = {
      ...moved,
      targetX: moved.targetX + offset.x,
      targetZ: moved.targetZ + offset.z,
    };
    const result = groundPointAtScreen(recentered, pointer.x, pointer.y);
    expect(result?.x).toBeCloseTo(anchor.x, 8);
    expect(result?.z).toBeCloseTo(anchor.z, 8);
  });

  it('returns no point for a near-horizon ray without producing non-finite values', () => {
    const camera = {
      targetX: 0,
      targetY: 1.4,
      targetZ: 0,
      yaw: Math.PI / 2,
      pitch: 0.28,
      distance: 24,
      fovDegrees: 48,
      aspect: 16 / 9,
    };
    const result = groundPointAtScreen(camera, 0, 1);
    expect(result).toBeUndefined();
  });
});
