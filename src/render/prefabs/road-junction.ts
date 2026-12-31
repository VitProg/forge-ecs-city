import type { Mesh3D } from '@pixi/3d';
import type { CityRoadJunctionVisualData } from '../../features/city-map/components/road-junction-visual';
import {
  outerSidewalkCornerArcSegments,
  OUTER_SIDEWALK_CORNER_SEGMENT_COUNT,
  OUTER_SIDEWALK_OFFSET,
  OUTER_SIDEWALK_WIDTH,
} from '../road-layout';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const JUNCTION_COLOR = 0x303a39;
const JUNCTION_SIZE = 2.6;
const JUNCTION_THICKNESS = 0.12;
const JUNCTION_ELEVATION = -0.06;
const SIDEWALK_COLOR = 0x9b9e8e;

/** Asphalt fill mesh owned by one existing road-node entity. */
export interface RoadJunctionPrefabParts {
  readonly surface: Mesh3D;
  readonly outerCorners: readonly Mesh3D[];
}

/** City-owned model for one road node's junction fill. */
export type RoadJunctionPrefab = CityPrefab<RoadJunctionPrefabParts>;

/** Creates the same square asphalt junction fill previously owned by the renderer. */
export function createRoadJunctionPrefab(
  resources: CityModelResources,
  visual: CityRoadJunctionVisualData,
): RoadJunctionPrefab {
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
    const outerCorners =
      visual.cornerOutwardX !== 0 && visual.cornerOutwardZ !== 0
        ? outerSidewalkCornerArcSegments(
            visual.cornerOutwardX,
            visual.cornerOutwardZ,
            OUTER_SIDEWALK_OFFSET,
            OUTER_SIDEWALK_WIDTH,
            OUTER_SIDEWALK_CORNER_SEGMENT_COUNT,
          ).map((segment) => {
            const mesh = resources.createMesh(
              root,
              resources.cube(),
              resources.material({ color: SIDEWALK_COLOR }),
              { castShadow: true, receiveShadow: true },
            );
            mesh.position.set(segment.x, 0.02, segment.z);
            mesh.scale.set(segment.length, 0.12, OUTER_SIDEWALK_WIDTH);
            mesh.rotation.y = segment.rotationY;
            return mesh;
          })
        : [];
    return resources.createPrefab(root, { surface, outerCorners });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
