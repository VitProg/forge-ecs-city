export const MIN_CAMERA_DISTANCE = 10 / 3;
export const MAX_CAMERA_DISTANCE = 180;

/** Applies the shared camera distance limits used by pointer and wheel zoom. */
export function clampCameraDistance(distance: number): number {
  return Math.min(MAX_CAMERA_DISTANCE, Math.max(MIN_CAMERA_DISTANCE, distance));
}

/** Returns the camera distance after a wheel zoom gesture. */
export function wheelZoomDistance(currentDistance: number, deltaY: number): number {
  return clampCameraDistance(currentDistance * Math.exp(deltaY * 0.001));
}

/** Returns the camera distance after a two-pointer pinch gesture. */
export function pinchZoomDistance(
  currentDistance: number,
  previousGap: number,
  nextGap: number,
): number {
  return clampCameraDistance(currentDistance * (previousGap / Math.max(1, nextGap)));
}
