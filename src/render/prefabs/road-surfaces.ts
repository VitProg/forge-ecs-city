import type { Mesh3D } from '@pixi/3d';
import type { CityRoadSurfaceVisualData } from '../../features/city-map/components/road-surface-visual';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const ASPHALT_COLOR = 0x303a39;
const SIDEWALK_COLOR = 0x9b9e8e;

/** Mesh parts owned by one City road surface prefab. */
export interface RoadSurfacePrefabParts {
  readonly surface: Mesh3D;
}

/** City-owned instance of one asphalt or sidewalk surface. */
export type RoadSurfacePrefab = CityPrefab<RoadSurfacePrefabParts>;

/** Creates one ECS-owned road or sidewalk surface using shared renderer resources. */
export function createRoadSurfacePrefab(
  resources: CityModelResources,
  visual: CityRoadSurfaceVisualData,
): RoadSurfacePrefab {
  const root = resources.createRoot();
  try {
    const surface = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: visual.kind === 'asphalt' ? ASPHALT_COLOR : SIDEWALK_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    surface.position.y = visual.elevation;
    surface.scale.set(visual.length, visual.thickness, visual.width);
    return resources.createPrefab(root, { surface });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
