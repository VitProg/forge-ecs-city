export interface SegmentPoint {
  readonly x: number;
  readonly z: number;
}

export interface SegmentTransform {
  readonly centerX: number;
  readonly centerZ: number;
  readonly length: number;
  readonly rotationY: number;
}

/** Returns the transform for a box whose local positive X follows the segment. */
export function segmentWorldTransform(from: SegmentPoint, to: SegmentPoint): SegmentTransform {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return {
    centerX: (from.x + to.x) / 2,
    centerZ: (from.z + to.z) / 2,
    length: Math.hypot(dx, dz),
    rotationY: Math.atan2(-dz, dx),
  };
}

/** Applies the renderer's local-X yaw convention to one endpoint coordinate. */
export function transformSegmentLocalX(transform: SegmentTransform, localX: number): SegmentPoint {
  return {
    x: transform.centerX + localX * Math.cos(transform.rotationY),
    z: transform.centerZ - localX * Math.sin(transform.rotationY),
  };
}
