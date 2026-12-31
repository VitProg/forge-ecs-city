import type { Mesh3D } from '@pixi/3d';
import type { CityParkVisualData } from '../../features/city-map/components/park-visual';
import { createParkLayout } from '../park-layout';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const SOIL_COLOR = 0x7d9168;
const PATH_COLOR = 0x9b9e8e;
const BENCH_SEAT_COLOR = 0xe9dfc8;
const BENCH_BACK_COLOR = 0xe27d61;

/** Mesh parts owned together by one park block prefab. */
export interface ParkPrefabParts {
  readonly lawn: Mesh3D;
  readonly paths: readonly Mesh3D[];
  readonly benches: readonly { readonly seat: Mesh3D; readonly back: Mesh3D }[];
}

/** City-owned model for one complete park block. */
export type ParkPrefab = CityPrefab<ParkPrefabParts>;

/** Creates the lawn, internal paths, and benches as one park-owned model root. */
export function createParkPrefab(
  resources: CityModelResources,
  visual: CityParkVisualData,
): ParkPrefab {
  const root = resources.createRoot();
  try {
    const layout = createParkLayout(visual.width, visual.depth);
    const lawn = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: SOIL_COLOR }),
      { castShadow: false, receiveShadow: false },
    );
    lawn.position.y = 0.08;
    lawn.scale.set(visual.width - layout.lawnInset * 2, 0.12, visual.depth - layout.lawnInset * 2);

    const paths = layout.paths.map((path) => {
      const mesh = resources.createMesh(
        root,
        resources.cube(),
        resources.material({ color: PATH_COLOR }),
        { castShadow: false, receiveShadow: false },
      );
      mesh.position.set(path.centerX, 0.17, path.centerZ);
      mesh.scale.set(path.width, 0.08, path.depth);
      return mesh;
    });
    const benches = layout.benches.map((bench) => {
      const seat = resources.createMesh(
        root,
        resources.cube(),
        resources.material({ color: BENCH_SEAT_COLOR }),
      );
      seat.position.set(bench.x, 0.58, bench.z);
      seat.scale.set(1.05, 0.14, 0.32);
      seat.rotation.y = bench.rotationY;

      const back = resources.createMesh(
        root,
        resources.cube(),
        resources.material({ color: BENCH_BACK_COLOR }),
      );
      const backX = bench.x + Math.sin(bench.rotationY) * -0.17;
      const backZ = bench.z + Math.cos(bench.rotationY) * -0.17;
      back.position.set(backX, 0.83, backZ);
      back.scale.set(1.05, 0.42, 0.12);
      back.rotation.y = bench.rotationY;
      return { seat, back };
    });
    return resources.createPrefab(root, { lawn, paths, benches });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
