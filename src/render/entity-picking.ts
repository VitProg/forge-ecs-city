import { cameraPositionForTarget } from './camera-pan';

export type PickableEntityKind = 'resident' | 'bus' | 'car' | 'stop';

export interface PickableEntity {
  readonly id: number;
  readonly kind: PickableEntityKind;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
}

export interface EntityPickCamera {
  readonly yaw: number;
  readonly pitch: number;
  readonly distance: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
  readonly fovDegrees: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
}

/** Returns whether a pointer gesture stayed within the scene-pick tap radius. */
export function isTapWithinThreshold(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  threshold = 5,
): boolean {
  return (
    Number.isFinite(startX) &&
    Number.isFinite(startY) &&
    Number.isFinite(endX) &&
    Number.isFinite(endY) &&
    Math.hypot(endX - startX, endY - startY) <= threshold
  );
}

/** Projects a world point through the renderer's orbit camera onto CSS pixels. */
export function projectWorldPoint(
  point: PickableEntity['position'],
  camera: EntityPickCamera,
): ScreenPoint | undefined {
  if (camera.viewportWidth <= 0 || camera.viewportHeight <= 0) {
    return undefined;
  }
  const cameraPosition = cameraPositionForTarget(
    { x: camera.targetX, y: camera.targetY, z: camera.targetZ },
    camera,
  );
  const relative = {
    x: point.x - cameraPosition.x,
    y: point.y - cameraPosition.y,
    z: point.z - cameraPosition.z,
  };
  const forward = {
    x: -Math.sin(camera.yaw) * Math.cos(camera.pitch),
    y: -Math.sin(camera.pitch),
    z: -Math.cos(camera.yaw) * Math.cos(camera.pitch),
  };
  const right = { x: Math.cos(camera.yaw), y: 0, z: -Math.sin(camera.yaw) };
  const up = {
    x: -Math.sin(camera.yaw) * Math.sin(camera.pitch),
    y: Math.cos(camera.pitch),
    z: -Math.cos(camera.yaw) * Math.sin(camera.pitch),
  };
  const depth = relative.x * forward.x + relative.y * forward.y + relative.z * forward.z;
  if (depth <= 0) {
    return undefined;
  }
  const cameraX = relative.x * right.x + relative.y * right.y + relative.z * right.z;
  const cameraY = relative.x * up.x + relative.y * up.y + relative.z * up.z;
  const tangent = Math.tan((camera.fovDegrees * Math.PI) / 360);
  const aspect = camera.viewportWidth / camera.viewportHeight;
  const ndcX = cameraX / (depth * tangent * aspect);
  const ndcY = cameraY / (depth * tangent);
  return {
    x: ((ndcX + 1) * camera.viewportWidth) / 2,
    y: ((1 - ndcY) * camera.viewportHeight) / 2,
    depth,
  };
}

/** Picks the closest visible screen-space target within its kind-specific radius. */
export function pickEntityAtScreen(
  entities: readonly PickableEntity[],
  camera: EntityPickCamera,
  screenX: number,
  screenY: number,
): PickableEntity | undefined {
  let best: PickableEntity | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestDepth = Number.POSITIVE_INFINITY;
  for (const entity of entities) {
    const projected = projectWorldPoint(entity.position, camera);
    if (!projected) {
      continue;
    }
    const radius =
      entity.kind === 'bus' ? 28 : entity.kind === 'car' ? 22 : entity.kind === 'stop' ? 32 : 18;
    const distance = Math.hypot(projected.x - screenX, projected.y - screenY);
    if (
      distance > radius ||
      distance > bestDistance ||
      (distance === bestDistance && projected.depth >= bestDepth)
    ) {
      continue;
    }
    best = entity;
    bestDistance = distance;
    bestDepth = projected.depth;
  }
  return best;
}
