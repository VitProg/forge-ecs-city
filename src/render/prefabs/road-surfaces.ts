import type { Mesh3D } from '@pixi/3d';
import type { CityRoadSurfaceVisualData } from '../../features/city-map/components/road-surface-visual';
import { laneMarkLength } from '../road-markings';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const ASPHALT_COLOR = 0x303a39;
const SIDEWALK_COLOR = 0x9b9e8e;
const CENTERLINE_COLOR = 0xe6b95e;

/** Mesh parts owned by one City road surface prefab. */
export interface RoadSurfacePrefabParts {
  readonly surface: Mesh3D;
  readonly centerline: Mesh3D | undefined;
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
    const centerline =
      visual.kind === 'asphalt' && visual.side === 'center'
        ? resources.createMesh(
            root,
            resources.cube(),
            resources.material({ color: CENTERLINE_COLOR }),
            { castShadow: false, receiveShadow: false },
          )
        : undefined;
    if (centerline) {
      centerline.position.y = 0.025;
      centerline.scale.set(laneMarkLength(visual.length), 0.025, 0.08);
    }
    return resources.createPrefab(root, { surface, centerline });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
