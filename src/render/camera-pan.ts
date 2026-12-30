export interface GroundPanCamera {
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly distance: number;
  readonly fovDegrees: number;
  readonly aspect: number;
}

export interface GroundPoint {
  readonly x: number;
  readonly z: number;
}

/** Projects normalized screen coordinates onto the ground plane. */
export function groundPointAtScreen(
  camera: GroundPanCamera,
  ndcX: number,
  ndcY: number,
): GroundPoint | undefined {
  const halfFov = (camera.fovDegrees * Math.PI) / 360;
  const tangent = Math.tan(halfFov);
  const horizontal = Math.cos(camera.pitch) * camera.distance;
  const cameraX = camera.targetX + Math.sin(camera.yaw) * horizontal;
  const cameraY = camera.targetY + Math.sin(camera.pitch) * camera.distance;
  const cameraZ = camera.targetZ + Math.cos(camera.yaw) * horizontal;
  const forwardX = -Math.sin(camera.yaw) * Math.cos(camera.pitch);
  const forwardY = -Math.sin(camera.pitch);
  const forwardZ = -Math.cos(camera.yaw) * Math.cos(camera.pitch);
  const rightX = Math.cos(camera.yaw);
  const rightZ = -Math.sin(camera.yaw);
  const upX = Math.sin(camera.yaw) * Math.sin(camera.pitch);
  const upY = Math.cos(camera.pitch);
  const upZ = Math.cos(camera.yaw) * Math.sin(camera.pitch);
  const rayX = forwardX + rightX * ndcX * tangent * camera.aspect + upX * ndcY * tangent;
  const rayY = forwardY + upY * ndcY * tangent;
  const rayZ = forwardZ + rightZ * ndcX * tangent * camera.aspect + upZ * ndcY * tangent;
  if (rayY >= -0.035) {
    return undefined;
  }
  const rayScale = -cameraY / rayY;
  if (!Number.isFinite(rayScale) || rayScale < 0) {
    return undefined;
  }
  const point = { x: cameraX + rayX * rayScale, z: cameraZ + rayZ * rayScale };
  if (!Number.isFinite(point.x) || !Number.isFinite(point.z)) {
    return undefined;
  }
  return point;
}

/** Returns the target adjustment that keeps a ground point under the pointer. */
export function groundPanOffset(
  camera: GroundPanCamera,
  ndcX: number,
  ndcY: number,
  anchor: GroundPoint,
): GroundPoint | undefined {
  const current = groundPointAtScreen(camera, ndcX, ndcY);
  if (!current) {
    return undefined;
  }
  return { x: anchor.x - current.x, z: anchor.z - current.z };
}
