import type { Mesh3D } from '@pixi/3d';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const TRUNK_COLOR = 0xe27d61;
const CROWN_COLOR = 0x647f5b;
const CROWN_LIGHT_COLOR = 0x84976a;

/** Typed mesh handles for the three parts of one park tree. */
export interface TreePrefabParts {
  readonly trunk: Mesh3D;
  readonly crown: Mesh3D;
  readonly crownLight: Mesh3D;
}

/** Creates the current three-part park tree from renderer-shared resources. */
export function createTreePrefab(
  resources: CityModelResources,
  size = 0.78,
): CityPrefab<TreePrefabParts> {
  if (!Number.isFinite(size) || size <= 0) {
    throw new RangeError('Tree size must be a positive finite number.');
  }

  const root = resources.createRoot();

  try {
    root.scale.set(size);
    const trunk = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: TRUNK_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    trunk.position.y = 0.68;
    trunk.scale.set(0.22, 1.36, 0.22);

    const crown = resources.createMesh(
      root,
      resources.sphere(),
      resources.material({ color: CROWN_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    crown.position.y = 1.72;
    crown.scale.set(0.78, 0.92, 0.78);

    const crownLight = resources.createMesh(
      root,
      resources.sphere(),
      resources.material({ color: CROWN_LIGHT_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    crownLight.position.set(0.2, 1.94, -0.08);
    crownLight.scale.set(0.43, 0.55, 0.43);

    return resources.createPrefab(root, { trunk, crown, crownLight });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
