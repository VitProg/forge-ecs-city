export type VehicleKind = 'car' | 'bus';

export interface VehicleLocalPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface VehiclePose {
  readonly x: number;
  readonly z: number;
  readonly rotationY: number;
}

/** Returns the display scale for each vehicle class. */
export function vehicleScale(kind: VehicleKind): number {
  return kind === 'car' ? 0.8 : 1;
}

export interface VehicleBoxPart {
  readonly key: string;
  readonly position: VehicleLocalPoint;
  readonly scale: VehicleLocalPoint;
  readonly rotationZ?: number;
  readonly material: 'body' | 'glass' | 'trim';
}

const CAR_PAINT_PALETTE = [0x79aebe, 0x8eae93, 0xd8877f, 0xa595bd, 0x9ca5a5] as const;

/** Returns a deterministic pastel body color for the supplied vehicle ID. */
export function carPaintColor(id: number): number {
  let hash = id | 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x45d9f3b);
  hash ^= hash >>> 16;
  return CAR_PAINT_PALETTE[(hash >>> 0) % CAR_PAINT_PALETTE.length] ?? CAR_PAINT_PALETTE[0];
}

const CAR_BOX_PARTS: readonly VehicleBoxPart[] = [
  {
    key: 'chassis',
    position: { x: 0, y: 0.38, z: 0 },
    scale: { x: 1.52, y: 0.34, z: 0.82 },
    material: 'body',
  },
  {
    key: 'rear-deck',
    position: { x: -0.56, y: 0.5, z: 0 },
    scale: { x: 0.32, y: 0.22, z: 0.76 },
    material: 'body',
  },
  {
    key: 'cabin',
    position: { x: -0.06, y: 0.68, z: 0 },
    scale: { x: 0.72, y: 0.4, z: 0.66 },
    material: 'body',
  },
  {
    key: 'windshield',
    position: { x: 0.27, y: 0.7, z: 0 },
    scale: { x: 0.09, y: 0.3, z: 0.58 },
    rotationZ: -0.28,
    material: 'glass',
  },
  {
    key: 'rear-glass',
    position: { x: -0.4, y: 0.69, z: 0 },
    scale: { x: 0.08, y: 0.27, z: 0.56 },
    rotationZ: 0.42,
    material: 'glass',
  },
  {
    key: 'front-bumper',
    position: { x: 0.79, y: 0.3, z: 0 },
    scale: { x: 0.08, y: 0.12, z: 0.84 },
    material: 'trim',
  },
  {
    key: 'rear-bumper',
    position: { x: -0.79, y: 0.3, z: 0 },
    scale: { x: 0.08, y: 0.12, z: 0.84 },
    material: 'trim',
  },
];

const BUS_BOX_PARTS: readonly VehicleBoxPart[] = [
  {
    key: 'lower-body',
    position: { x: 0, y: 0.47, z: 0 },
    scale: { x: 2.08, y: 0.48, z: 0.9 },
    material: 'body',
  },
  {
    key: 'upper-body',
    position: { x: -0.02, y: 0.81, z: 0 },
    scale: { x: 1.98, y: 0.3, z: 0.86 },
    material: 'body',
  },
  {
    key: 'front-windshield',
    position: { x: 1.03, y: 0.75, z: 0 },
    scale: { x: 0.06, y: 0.38, z: 0.72 },
    material: 'glass',
  },
  {
    key: 'rear-window',
    position: { x: -1.03, y: 0.75, z: 0 },
    scale: { x: 0.06, y: 0.34, z: 0.7 },
    material: 'glass',
  },
  {
    key: 'front-bumper',
    position: { x: 1.08, y: 0.28, z: 0 },
    scale: { x: 0.09, y: 0.14, z: 0.92 },
    material: 'trim',
  },
  {
    key: 'rear-bumper',
    position: { x: -1.08, y: 0.28, z: 0 },
    scale: { x: 0.09, y: 0.14, z: 0.92 },
    material: 'trim',
  },
  ...[-0.7, -0.24, 0.22, 0.66].flatMap((localX) => [
    {
      key: `left-window-${localX}`,
      position: { x: localX, y: 0.8, z: -0.46 },
      scale: { x: 0.34, y: 0.28, z: 0.04 },
      material: 'glass' as const,
    },
    {
      key: `right-window-${localX}`,
      position: { x: localX, y: 0.8, z: 0.46 },
      scale: { x: 0.34, y: 0.28, z: 0.04 },
      material: 'glass' as const,
    },
  ]),
];

/** Returns the low-poly body panels for one vehicle kind in its local frame. */
export function vehicleBoxParts(kind: VehicleKind): readonly VehicleBoxPart[] {
  return kind === 'car' ? CAR_BOX_PARTS : BUS_BOX_PARTS;
}

/** Returns four wheel anchors with their lowest point resting on the ground plane. */
export function vehicleWheelAnchors(kind: VehicleKind): readonly VehicleLocalPoint[] {
  const axleDistance = kind === 'car' ? 0.52 : 0.76;
  const halfTrack = kind === 'car' ? 0.33 : 0.46;
  const radius = kind === 'car' ? 0.2 : 0.25;
  return [
    { x: axleDistance, y: radius, z: -halfTrack },
    { x: axleDistance, y: radius, z: halfTrack },
    { x: -axleDistance, y: radius, z: -halfTrack },
    { x: -axleDistance, y: radius, z: halfTrack },
  ];
}

/** Returns the shared wheel radius used for model anchors and tire geometry. */
export function vehicleWheelRadius(kind: VehicleKind): number {
  return kind === 'car' ? 0.2 : 0.25;
}

/** Returns the wheel thickness along its axle. */
export function vehicleWheelThickness(kind: VehicleKind): number {
  return kind === 'car' ? 0.12 : 0.16;
}

/** Returns the unrotated cylinder scale with equal radial dimensions. */
export function vehicleWheelScale(kind: VehicleKind): VehicleLocalPoint {
  const diameter = vehicleWheelRadius(kind) * 2;
  return { x: diameter, y: vehicleWheelThickness(kind), z: diameter };
}

/** Returns front lamp anchors attached to the vehicle's local body frame. */
export function vehicleHeadlightAnchors(kind: VehicleKind): readonly VehicleLocalPoint[] {
  const frontX = kind === 'car' ? 0.78 : 1.08;
  const sideOffset = kind === 'car' ? 0.28 : 0.32;
  const height = kind === 'car' ? 0.43 : 0.43;
  return [
    { x: frontX, y: height, z: -sideOffset },
    { x: frontX, y: height, z: sideOffset },
  ];
}

/** Applies the same yaw and origin transform used by a vehicle's Container3D root. */
export function vehicleLocalToWorld(
  pose: VehiclePose,
  local: VehicleLocalPoint,
  scale = 1,
): VehicleLocalPoint {
  const cosine = Math.cos(pose.rotationY);
  const sine = Math.sin(pose.rotationY);
  return {
    x: pose.x + scale * (local.x * cosine + local.z * sine),
    y: local.y * scale,
    z: pose.z + scale * (-local.x * sine + local.z * cosine),
  };
}
