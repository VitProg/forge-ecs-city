import type { Mesh3D } from '@pixi/3d';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const INK_COLOR = 0x17211f;
const LAMP_COLOR = 0xf3d798;

/** Mesh handles owned by one streetlight prefab. */
export interface StreetlightPrefabParts {
  readonly pole: Mesh3D;
  readonly arm: Mesh3D;
  readonly globe: Mesh3D;
}

/** Creates the existing three-part streetlight from renderer-shared resources. */
export function createStreetlightPrefab(
  resources: CityModelResources,
): CityPrefab<StreetlightPrefabParts> {
  const root = resources.createRoot();

  try {
    const pole = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: INK_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    pole.position.y = 1.22;
    pole.scale.set(0.08, 2.44, 0.08);

    const arm = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: INK_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    arm.position.set(0.32, 2.34, 0);
    arm.scale.set(0.64, 0.07, 0.07);

    const globe = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: LAMP_COLOR }),
      { castShadow: false, receiveShadow: false },
    );
    globe.position.set(0.32, 2.22, 0);
    globe.scale.set(0.22, 0.15, 0.2);

    return resources.createPrefab(root, { pole, arm, globe });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
