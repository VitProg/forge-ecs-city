import { describe, expect, it } from 'vitest';

import {
  carPaintColor,
  vehicleBoxParts,
  vehicleHeadlightAnchors,
  vehicleLocalToWorld,
  vehicleScale,
  vehicleWheelAnchors,
  vehicleWheelRadius,
  vehicleWheelScale,
  vehicleWheelThickness,
  type VehicleKind,
  type VehiclePose,
} from './vehicle-layout';

describe('vehicle local model layout', () => {
  it.each([0, Math.PI / 4, Math.PI / 2])(
    'keeps all wheel anchors attached and grounded at yaw %s',
    (rotationY) => {
      for (const kind of ['car', 'bus'] as const) {
        const pose: VehiclePose = { x: 7.25, z: -4.5, rotationY };
        const modelScale = vehicleScale(kind);
        const wheels = vehicleWheelAnchors(kind);
        const worldWheels = wheels.map((wheel) => vehicleLocalToWorld(pose, wheel, modelScale));

        expect(wheels).toHaveLength(4);
        for (let index = 0; index < wheels.length; index += 1) {
          const local = wheels[index];
          const world = worldWheels[index];
          expect(local).toBeDefined();
          expect(world).toBeDefined();
          if (!local || !world) {
            continue;
          }
          expect(world.y).toBeCloseTo(local.y * modelScale, 8);
          expect(world.x - pose.x).toBeCloseTo(
            modelScale * (local.x * Math.cos(rotationY) + local.z * Math.sin(rotationY)),
            8,
          );
          expect(world.z - pose.z).toBeCloseTo(
            modelScale * (-local.x * Math.sin(rotationY) + local.z * Math.cos(rotationY)),
            8,
          );
          expect(world.y - vehicleWheelRadius(kind) * modelScale).toBeCloseTo(0, 8);
        }
      }
    },
  );

  it('keeps headlights in the same root transform and ahead of all wheel anchors', () => {
    for (const kind of ['car', 'bus'] as const) {
      const pose: VehiclePose = { x: -3, z: 8, rotationY: Math.PI / 2 };
      const wheels = vehicleWheelAnchors(kind);
      const lamps = vehicleHeadlightAnchors(kind);
      expect(lamps).toHaveLength(2);
      for (const lamp of lamps) {
        expect(lamp.x).toBeGreaterThan(Math.max(...wheels.map((wheel) => wheel.x)));
        expect(vehicleLocalToWorld(pose, lamp, vehicleScale(kind)).y).toBeCloseTo(
          lamp.y * vehicleScale(kind),
          8,
        );
      }
    }
  });

  it('defines compound hatchback and bus silhouettes instead of single boxes', () => {
    const carKeys = new Set(vehicleBoxParts('car').map((part) => part.key));
    const busKeys = new Set(vehicleBoxParts('bus').map((part) => part.key));

    expect(carKeys.size).toBeGreaterThan(1);
    expect(carKeys.has('windshield')).toBe(true);
    expect(carKeys.has('cabin')).toBe(true);
    expect(carKeys.has('hood')).toBe(false);
    expect(carKeys.has('roof')).toBe(false);
    expect(carKeys.has('rear-deck')).toBe(true);
    expect(busKeys.has('upper-body')).toBe(true);
    expect(busKeys.has('roof')).toBe(false);
    expect([...busKeys].some((key) => key.startsWith('left-window-'))).toBe(true);
  });

  it('scales only passenger cars and keeps their wheels under the body', () => {
    expect(vehicleScale('car')).toBe(0.8);
    expect(vehicleScale('bus')).toBe(1);

    const bodyHalfWidth =
      (vehicleBoxParts('car').find((part) => part.key === 'chassis')?.scale.z ?? 0) / 2;
    const wheel = vehicleWheelAnchors('car')[0];
    expect(wheel).toBeDefined();
    if (!wheel) {
      return;
    }
    const wheelHalfWidth = vehicleWheelThickness('car') / 2;
    expect(Math.abs(wheel.z) + wheelHalfWidth).toBeLessThan(bodyHalfWidth);
  });

  it.each([
    { x: 1, z: 0 },
    { x: 0, z: 1 },
    { x: -1, z: 0 },
    { x: 0, z: -1 },
    { x: 0.6, z: 0.8 },
    { x: -0.8, z: 0.6 },
  ])('keeps local +X aligned with actual travel tangent $x,$z', (velocity) => {
    const yaw = Math.atan2(-velocity.z, velocity.x);
    const forward = vehicleLocalToWorld({ x: 0, z: 0, rotationY: yaw }, { x: 1, y: 0, z: 0 });
    const speed = Math.hypot(velocity.x, velocity.z);
    const alignment = (forward.x * velocity.x + forward.z * velocity.z) / speed;
    expect(alignment).toBeCloseTo(1, 8);
  });

  it.each(['car', 'bus'] as const)('uses circular radial wheel dimensions for %s', (kind) => {
    const wheel = vehicleWheelScale(kind);
    const rootScale = vehicleScale(kind);
    expect(wheel.x).toBeCloseTo(wheel.z, 8);
    expect(wheel.x * rootScale).toBeCloseTo(wheel.z * rootScale, 8);
    expect(wheel.y).toBe(vehicleWheelThickness(kind));
    expect(vehicleWheelRadius(kind) * 2).toBeCloseTo(wheel.x, 8);
  });

  it('uses stable pastel paint assignments across repeated frames', () => {
    const ids = Array.from({ length: 100 }, (_, index) => index + 1);
    const assigned = ids.map(carPaintColor);
    expect(assigned).toEqual(ids.map(carPaintColor));
    expect(new Set(assigned).size).toBe(5);
  });

  it.each(['car', 'bus'] as const)('leaves a stationary %s pose unchanged', (kind: VehicleKind) => {
    const pose: VehiclePose = { x: 1.25, z: 9.5, rotationY: (3 * Math.PI) / 4 };
    const initialPose = { ...pose };
    for (let frame = 0; frame < 20; frame += 1) {
      const wheels = vehicleWheelAnchors(kind).map((wheel) => vehicleLocalToWorld(pose, wheel));
      expect(wheels.every((wheel) => Number.isFinite(wheel.x) && Number.isFinite(wheel.z))).toBe(
        true,
      );
      expect(pose).toEqual(initialPose);
    }
  });
});
