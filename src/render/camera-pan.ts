export interface ScreenPanCamera {
  readonly yaw: number;
  readonly pitch: number;
  readonly distance: number;
  readonly fovDegrees: number;
}

export interface CameraTranslation {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface CameraTarget {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Returns camera position from a target and a fixed orbit offset. */
export function cameraPositionForTarget(
  target: CameraTarget,
  camera: Pick<ScreenPanCamera, 'yaw' | 'pitch' | 'distance'>,
): CameraTarget {
  const horizontal = Math.cos(camera.pitch) * camera.distance;
  return {
    x: target.x + Math.sin(camera.yaw) * horizontal,
    y: target.y + Math.sin(camera.pitch) * camera.distance,
    z: target.z + Math.cos(camera.yaw) * horizontal,
  };
}

/** Converts screen-pixel drag into equal-scale camera-plane translation. */
export function screenPanOffset(
  camera: ScreenPanCamera,
  deltaPixelsX: number,
  deltaPixelsY: number,
  viewportWidth: number,
  viewportHeight: number,
): CameraTranslation | undefined {
  if (
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    camera.distance <= 0 ||
    !Number.isFinite(deltaPixelsX) ||
    !Number.isFinite(deltaPixelsY)
  ) {
    return undefined;
  }
  const halfFov = (camera.fovDegrees * Math.PI) / 360;
  const worldUnitsPerPixel = (2 * camera.distance * Math.tan(halfFov)) / viewportHeight;
  const rightX = Math.cos(camera.yaw);
  const rightZ = -Math.sin(camera.yaw);
  const upX = -Math.sin(camera.yaw) * Math.sin(camera.pitch);
  const upY = Math.cos(camera.pitch);
  const upZ = -Math.cos(camera.yaw) * Math.sin(camera.pitch);
  const rightDistance = deltaPixelsX * worldUnitsPerPixel;
  const upDistance = deltaPixelsY * worldUnitsPerPixel;
  const offset = {
    x: -rightX * rightDistance + upX * upDistance,
    y: upY * upDistance,
    z: -rightZ * rightDistance + upZ * upDistance,
  };
  if (!Number.isFinite(offset.x) || !Number.isFinite(offset.y) || !Number.isFinite(offset.z)) {
    return undefined;
  }
  return offset;
}
