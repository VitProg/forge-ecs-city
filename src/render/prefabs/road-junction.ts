import type { Mesh3D } from '@pixi/3d';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const JUNCTION_COLOR = 0x303a39;
const JUNCTION_SIZE = 2.6;
const JUNCTION_THICKNESS = 0.12;
const JUNCTION_ELEVATION = -0.06;

/** Asphalt fill mesh owned by one existing road-node entity. */
export interface RoadJunctionPrefabParts {
  readonly surface: Mesh3D;
}

/** City-owned model for one road node's junction fill. */
export type RoadJunctionPrefab = CityPrefab<RoadJunctionPrefabParts>;

/** Creates the same square asphalt junction fill previously owned by the renderer. */
export function createRoadJunctionPrefab(resources: CityModelResources): RoadJunctionPrefab {
  const root = resources.createRoot();
  try {
    const surface = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: JUNCTION_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    surface.position.y = JUNCTION_ELEVATION;
    surface.scale.set(JUNCTION_SIZE, JUNCTION_THICKNESS, JUNCTION_SIZE);
    return resources.createPrefab(root, { surface });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
