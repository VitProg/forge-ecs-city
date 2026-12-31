import type { Mesh3D } from '@pixi/3d';
import { pedestrianBodyScale, pedestrianClothingColor } from '../pedestrian-layout';
import type { CityModelResources } from './resources';
import type { CityPrefab, ResidentPrefabOptions, ResidentPrefabParts } from './types';

const HEAD_COLOR = 0xe9dfc8;
const LEG_COLOR = 0x17211f;

/** Creates the current City resident body, head, and leg meshes in one owned root. */
export function createResidentPrefab(
  resources: CityModelResources,
  options: ResidentPrefabOptions = {},
): CityPrefab<ResidentPrefabParts> {
  const seed = options.seed ?? 0;
  const entityId = options.entityId ?? 0;
  if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(entityId)) {
    throw new RangeError('Resident seed and entityId must be safe integers.');
  }
  const bodyScale = options.bodyScale ?? pedestrianBodyScale(undefined);
  if (!Number.isFinite(bodyScale) || bodyScale <= 0) {
    throw new RangeError('Resident bodyScale must be a positive finite number.');
  }
  const root = resources.createRoot();

  try {
    const body = createBox(
      resources,
      root,
      options.bodyColor ?? pedestrianClothingColor(seed, entityId),
    );
    body.position.set(0, 0.42, 0);
    body.scale.set(bodyScale, 0.46, bodyScale);

    const head = createBox(resources, root, options.headColor ?? HEAD_COLOR, false);
    head.position.set(0, 0.78, 0);
    head.scale.set(0.13, 0.13, 0.13);

    const leftLeg = createBox(resources, root, options.legColor ?? LEG_COLOR);
    const rightLeg = createBox(resources, root, options.legColor ?? LEG_COLOR);
    leftLeg.position.set(-bodyScale * 0.28, 0.27, 0);
    rightLeg.position.set(bodyScale * 0.28, 0.27, 0);
    leftLeg.scale.set(bodyScale * 0.24, 0.34, bodyScale * 0.24);
    rightLeg.scale.set(bodyScale * 0.24, 0.34, bodyScale * 0.24);

    return resources.createPrefab(root, { body, head, legs: [leftLeg, rightLeg] });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}

function createBox(
  resources: CityModelResources,
  root: import('@pixi/3d').Container3D,
  color: number,
  castShadow = true,
): Mesh3D {
  return resources.createMesh(root, resources.cube(), resources.material({ color }), {
    castShadow,
    receiveShadow: castShadow,
  });
}
