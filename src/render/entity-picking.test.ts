import { describe, expect, it } from 'vitest';

import { screenPanOffset } from './camera-pan';
import {
  isTapWithinThreshold,
  pickEntityAtScreen,
  projectWorldPoint,
  type EntityPickCamera,
} from './entity-picking';

const camera: EntityPickCamera = {
  yaw: Math.PI / 4,
  pitch: 0.8,
  distance: 24,
  targetX: 0,
  targetY: 0,
  targetZ: 0,
  fovDegrees: 48,
  viewportWidth: 1200,
  viewportHeight: 700,
};

describe('screen-space entity picking', () => {
  it('keeps a short tap separate from pan, orbit, and pinch drags', () => {
    expect(isTapWithinThreshold(10, 10, 13, 14)).toBe(true);
    expect(isTapWithinThreshold(10, 10, 16, 10)).toBe(false);
    expect(isTapWithinThreshold(10, 10, 10, 10)).toBe(true);
  });

  it('projects a point at the camera target to the viewport center', () => {
    const projected = projectWorldPoint({ x: 0, y: 0, z: 0 }, camera);
    expect(projected?.x).toBeCloseTo(camera.viewportWidth / 2, 8);
    expect(projected?.y).toBeCloseTo(camera.viewportHeight / 2, 8);
  });

  it('picks the nearest unit under the pointer with the matching kind and id', () => {
    const entities = [
      { id: 1, kind: 'resident' as const, position: { x: 0, y: 0.5, z: 0 } },
      { id: 2, kind: 'bus' as const, position: { x: 2, y: 0.6, z: -2 } },
    ];
    const point = projectWorldPoint(entities[0]!.position, camera);
    expect(point).toBeDefined();
    if (!point) {
      return;
    }
    expect(pickEntityAtScreen(entities, camera, point.x, point.y)?.id).toBe(1);
  });

  it('picks the closest platform or vehicle under overlapping screen hit regions', () => {
    const center = { x: 0, y: 0.6, z: 0 };
    const projectedCenter = projectWorldPoint(center, camera);
    expect(projectedCenter).toBeDefined();
    if (!projectedCenter) {
      return;
    }
    const worldUnitsPerPixel =
      (2 * projectedCenter.depth * Math.tan((camera.fovDegrees * Math.PI) / 360)) /
      camera.viewportHeight;
    const right = { x: Math.cos(camera.yaw), z: -Math.sin(camera.yaw) };
    const target = { x: projectedCenter.x, y: projectedCenter.y };
    const stop = {
      id: 8,
      kind: 'stop' as const,
      position: {
        x: center.x + right.x * worldUnitsPerPixel * 12,
        y: center.y,
        z: center.z + right.z * worldUnitsPerPixel * 12,
      },
    };
    const bus = {
      id: 3,
      kind: 'bus' as const,
      position: {
        x: center.x + right.x * worldUnitsPerPixel * 11,
        y: center.y,
        z: center.z + right.z * worldUnitsPerPixel * 11,
      },
    };

    expect(pickEntityAtScreen([stop, bus], camera, target.x, target.y)).toMatchObject({
      kind: 'bus',
      id: 3,
    });
  });

  it('ignores clicks outside the projected picking radius and points behind camera', () => {
    const entity = { id: 7, kind: 'car' as const, position: { x: 0, y: 0.4, z: 0 } };
    const point = projectWorldPoint(entity.position, camera);
    expect(point).toBeDefined();
    if (!point) {
      return;
    }
    expect(pickEntityAtScreen([entity], camera, point.x + 40, point.y)).toBeUndefined();
    const behind = { ...entity, position: { x: 200, y: 0.4, z: 200 } };
    expect(projectWorldPoint(behind.position, camera)).toBeUndefined();
  });

  it('preserves point depth under screen-plane camera and target translation', () => {
    const point = { x: 3, y: 1, z: -5 };
    const before = projectWorldPoint(point, camera);
    const pan = screenPanOffset(camera, 60, -35, camera.viewportWidth, camera.viewportHeight);
    expect(pan).toBeDefined();
    if (!pan) {
      return;
    }
    const after = projectWorldPoint(point, {
      ...camera,
      targetX: camera.targetX + pan.x,
      targetY: camera.targetY + pan.y,
      targetZ: camera.targetZ + pan.z,
    });
    expect(before).toBeDefined();
    expect(after?.depth).toBeCloseTo(before?.depth ?? 0, 8);
    const depthScale = camera.distance / (before?.depth ?? camera.distance);
    expect(after?.x).toBeCloseTo((before?.x ?? 0) + 60 * depthScale, 6);
    expect(after?.y).toBeCloseTo((before?.y ?? 0) - 35 * depthScale, 6);
  });
});
