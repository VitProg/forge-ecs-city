import type { Mesh3D } from '@pixi/3d';
import type { CityEntranceVisualData } from '../../features/city-map/components/entrance-visual';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const SIDEWALK_COLOR = 0x9b9e8e;
const PARK_MARKER_COLOR = 0xf3d798;

/** Grouped path meshes and optional marker owned by one existing entrance entity. */
export interface EntrancePrefabParts {
  readonly accessPath: Mesh3D;
  readonly blockPath: Mesh3D;
  readonly parkMarker: Mesh3D | undefined;
}

/** City-owned local path model for one block entrance. */
export type EntrancePrefab = CityPrefab<EntrancePrefabParts>;

/** Creates both access paths and the optional park entrance marker in one root. */
export function createEntrancePrefab(
  resources: CityModelResources,
  visual: CityEntranceVisualData,
): EntrancePrefab {
  const root = resources.createRoot();
  try {
    const accessPath = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: SIDEWALK_COLOR }),
      { castShadow: false, receiveShadow: false },
    );
    accessPath.position.set(visual.accessPathOffsetX, 0.09, visual.accessPathOffsetZ);
    accessPath.scale.set(visual.accessPathLength, 0.1, 0.48);
    accessPath.rotation.y = visual.accessPathRotationY;

    const blockPath = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: SIDEWALK_COLOR }),
      { castShadow: false, receiveShadow: false },
    );
    blockPath.position.set(visual.blockPathOffsetX, 0.12, visual.blockPathOffsetZ);
    blockPath.scale.set(visual.blockPathLength, 0.08, 0.42);
    blockPath.rotation.y = visual.blockPathRotationY;

    const parkMarker =
      visual.blockKind === 'park'
        ? resources.createMesh(
            root,
            resources.sphere(),
            resources.material({ color: PARK_MARKER_COLOR }),
            { castShadow: true, receiveShadow: true },
          )
        : undefined;
    parkMarker?.position.set(0, 0.145, 0);
    parkMarker?.scale.set(0.16, 0.025, 0.16);
    return resources.createPrefab(root, { accessPath, blockPath, parkMarker });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
