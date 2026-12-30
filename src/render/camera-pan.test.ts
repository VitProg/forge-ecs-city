import { describe, expect, it } from 'vitest';

import { cameraPositionForTarget, screenPanOffset, type ScreenPanCamera } from './camera-pan';

const PITCHES = [0.05, 0.22, 0.8, 1.3] as const;
const YAWS = [0, Math.PI / 4, Math.PI / 2, Math.PI, (3 * Math.PI) / 2] as const;
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
] as const;

function basis(yaw: number, pitch: number) {
  return {
    right: { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) },
    up: {
      x: -Math.sin(yaw) * Math.sin(pitch),
      y: Math.cos(pitch),
      z: -Math.cos(yaw) * Math.sin(pitch),
    },
    forward: {
      x: -Math.sin(yaw) * Math.cos(pitch),
      y: -Math.sin(pitch),
      z: -Math.cos(yaw) * Math.cos(pitch),
    },
  };
}

function dot(
  first: { readonly x: number; readonly y: number; readonly z: number },
  second: { readonly x: number; readonly y: number; readonly z: number },
): number {
  return first.x * second.x + first.y * second.y + first.z * second.z;
}

describe('screen-aligned camera pan', () => {
  it.each(PITCHES.flatMap((pitch) => YAWS.map((yaw) => ({ pitch, yaw }))))(
    'keeps pixel scale linear at yaw $yaw pitch $pitch',
    ({ pitch, yaw }) => {
      for (const viewport of VIEWPORTS) {
        for (const distance of [10, 24, 80]) {
          const camera: ScreenPanCamera = { yaw, pitch, distance, fovDegrees: 48 };
          const oneHundredPixels = screenPanOffset(camera, 100, 0, viewport.width, viewport.height);
          const vertical = screenPanOffset(camera, 0, 100, viewport.width, viewport.height);
          const diagonal = screenPanOffset(camera, 100, 100, viewport.width, viewport.height);
          expect(oneHundredPixels).toBeDefined();
          expect(vertical).toBeDefined();
          expect(diagonal).toBeDefined();
          if (!oneHundredPixels || !vertical || !diagonal) {
            continue;
          }
          const { right, up } = basis(yaw, pitch);
          const worldUnitsPerPixel =
            (2 * distance * Math.tan((48 * Math.PI) / 360)) / viewport.height;
          expect(-dot(oneHundredPixels, right) / worldUnitsPerPixel).toBeCloseTo(100, 8);
          expect(dot(vertical, up) / worldUnitsPerPixel).toBeCloseTo(100, 8);
          expect(Math.hypot(...Object.values(diagonal))).toBeCloseTo(
            Math.hypot(...Object.values(oneHundredPixels)) * Math.SQRT2,
            8,
          );
          expect(
            [oneHundredPixels, vertical, diagonal].flatMap(Object.values).every(Number.isFinite),
          ).toBe(true);
        }
      }
    },
  );

  it('does not clamp either drag axis near the horizon and rejects invalid dimensions', () => {
    const camera: ScreenPanCamera = {
      yaw: Math.PI / 2,
      pitch: 1.3,
      distance: 180,
      fovDegrees: 48,
    };
    const result = screenPanOffset(camera, 100, -100, 390, 844);
    expect(result).toBeDefined();
    expect(screenPanOffset(camera, 100, 100, 0, 844)).toBeUndefined();
    expect(screenPanOffset(camera, 100, 100, 390, 0)).toBeUndefined();
  });

  it.each(PITCHES.flatMap((pitch) => YAWS.map((yaw) => ({ pitch, yaw }))))(
    'keeps translation perpendicular to camera forward at yaw $yaw pitch $pitch',
    ({ pitch, yaw }) => {
      const { right, up, forward } = basis(yaw, pitch);
      expect(dot(right, forward)).toBeCloseTo(0, 10);
      expect(dot(up, forward)).toBeCloseTo(0, 10);
      expect(dot(right, up)).toBeCloseTo(0, 10);
      const offset = screenPanOffset(
        { yaw, pitch, distance: 36, fovDegrees: 48 },
        75,
        -75,
        1440,
        900,
      );
      expect(offset).toBeDefined();
      if (offset) {
        expect(dot(offset, forward)).toBeCloseTo(0, 10);
      }
    },
  );

  it.each([
    { yaw: 0, pitch: 0.22 },
    { yaw: Math.PI / 4, pitch: 0.8 },
    { yaw: Math.PI / 2, pitch: 0.22 },
    { yaw: Math.PI, pitch: 0.8 },
  ])('keeps camera forward unchanged during full 3D pan at $yaw/$pitch', ({ yaw, pitch }) => {
    const camera: ScreenPanCamera = { yaw, pitch, distance: 24, fovDegrees: 48 };
    const target = { x: 2, y: 1.4, z: -7 };
    const before = cameraPositionForTarget(target, camera);
    const beforeDirection = {
      x: target.x - before.x,
      y: target.y - before.y,
      z: target.z - before.z,
    };
    const pan = screenPanOffset(camera, 100, -100, 390, 844);
    expect(pan).toBeDefined();
    if (!pan) {
      return;
    }
    const movedTarget = {
      x: target.x + pan.x,
      y: target.y + pan.y,
      z: target.z + pan.z,
    };
    const after = cameraPositionForTarget(movedTarget, camera);
    expect(after.x - movedTarget.x).toBeCloseTo(before.x - target.x, 10);
    expect(after.y - movedTarget.y).toBeCloseTo(before.y - target.y, 10);
    expect(after.z - movedTarget.z).toBeCloseTo(before.z - target.z, 10);
    const { forward } = basis(yaw, pitch);
    for (const point of [
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 6, z: 0 },
      { x: 0, y: 12, z: 0 },
    ]) {
      const beforeDepth = dot(
        { x: point.x - before.x, y: point.y - before.y, z: point.z - before.z },
        forward,
      );
      const afterDepth = dot(
        { x: point.x - after.x, y: point.y - after.y, z: point.z - after.z },
        forward,
      );
      const beforePixelScale = 900 / (2 * beforeDepth * Math.tan((48 * Math.PI) / 360));
      const afterPixelScale = 900 / (2 * afterDepth * Math.tan((48 * Math.PI) / 360));
      expect(afterDepth).toBeCloseTo(beforeDepth, 10);
      expect(afterPixelScale).toBeCloseTo(beforePixelScale, 10);
    }
    expect(beforeDirection.y).toBeLessThan(0);
  });
});
