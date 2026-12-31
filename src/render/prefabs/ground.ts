import type { Mesh3D } from '@pixi/3d';
import type { CityGroundVisualData } from '../../features/city-map/components/ground-visual';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const GRASS_COLOR = 0x69836d;
const GROUND_ELEVATION = -0.3;
const GROUND_THICKNESS = 0.35;

/** Ground plane mesh owned by the map-level visual entity. */
export interface GroundPrefabParts {
  readonly surface: Mesh3D;
}

/** City-owned ground plane model for one map. */
export type GroundPrefab = CityPrefab<GroundPrefabParts>;

/** Creates the renderer's padded grass ground plane as one ECS-owned root. */
export function createGroundPrefab(
  resources: CityModelResources,
  visual: CityGroundVisualData,
): GroundPrefab {
  const root = resources.createRoot();
  try {
    const surface = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: GRASS_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    surface.position.y = GROUND_ELEVATION;
    surface.scale.set(visual.width, GROUND_THICKNESS, visual.depth);
    return resources.createPrefab(root, { surface });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
