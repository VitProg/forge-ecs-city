import type { Mesh3D } from '@pixi/3d';
import { STOP_SHELTER_LAYOUT } from '../stop-layout';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const COLORS = {
  sidewalk: 0x9b9e8e,
  yellow: 0xe6b95e,
  ink: 0x17211f,
  coral: 0xe27d61,
  glass: 0x9ec5c8,
  frame: 0xdad7c8,
  selection: 0x7bc7ad,
} as const;

/** Mesh handles owned by one shelter prefab. */
export interface ShelterPrefabParts {
  readonly meshes: readonly Mesh3D[];
  readonly selectionOutline: readonly [Mesh3D, Mesh3D, Mesh3D, Mesh3D];
}

/** Creates the platform, shelter, bench, and stop sign using shared City resources. */
export function createShelterPrefab(resources: CityModelResources): CityPrefab<ShelterPrefabParts> {
  const root = resources.createRoot();
  const meshes: Mesh3D[] = [];
  const addBox = (
    color: number,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    castShadow = false,
  ): void => {
    const mesh = resources.createMesh(root, resources.cube(), resources.material({ color }), {
      castShadow,
      receiveShadow: castShadow,
    });
    mesh.position.set(x, y, z);
    mesh.scale.set(width, height, depth);
    meshes.push(mesh);
  };

  try {
    addBox(
      COLORS.sidewalk,
      0,
      0.095,
      STOP_SHELTER_LAYOUT.platformOutwardOffset,
      STOP_SHELTER_LAYOUT.platformLength,
      0.14,
      STOP_SHELTER_LAYOUT.platformDepth,
    );
    addBox(
      COLORS.frame,
      0,
      STOP_SHELTER_LAYOUT.roofHeight,
      STOP_SHELTER_LAYOUT.shelterOutwardOffset,
      STOP_SHELTER_LAYOUT.shelterLength,
      0.14,
      STOP_SHELTER_LAYOUT.shelterDepth,
      true,
    );
    for (const localX of [-0.68, 0.68]) {
      for (const localZ of [-0.22, 0.22]) {
        addBox(
          COLORS.ink,
          localX,
          1.04,
          STOP_SHELTER_LAYOUT.shelterOutwardOffset + localZ,
          0.07,
          2.08,
          0.07,
          true,
        );
      }
    }
    addBox(
      COLORS.glass,
      0,
      1.16,
      STOP_SHELTER_LAYOUT.shelterOutwardOffset + 0.23,
      1.34,
      1.72,
      0.06,
      true,
    );
    addBox(
      COLORS.frame,
      -0.65,
      1.04,
      STOP_SHELTER_LAYOUT.shelterOutwardOffset,
      0.08,
      1.42,
      0.46,
      true,
    );
    addBox(
      COLORS.coral,
      0,
      0.62,
      STOP_SHELTER_LAYOUT.shelterOutwardOffset + 0.12,
      0.92,
      0.12,
      0.18,
      true,
    );
    addBox(COLORS.ink, 0, 0.88, STOP_SHELTER_LAYOUT.shelterOutwardOffset + 0.2, 0.92, 0.42, 0.08);
    addBox(COLORS.yellow, 0, 0.55, 0.32, 0.09, 1.9, 0.09);
    addBox(COLORS.ink, 0, 1.85, 0.32, 0.72, 0.42, 0.11);
    addBox(COLORS.yellow, 0, 1.86, 0.4, 0.48, 0.1, 0.05);

    const margin = 0.12;
    const halfLength = STOP_SHELTER_LAYOUT.platformLength / 2 + margin;
    const halfDepth = STOP_SHELTER_LAYOUT.platformDepth / 2 + margin;
    const borderWidth = 0.055;
    const outlineParts = [
      { x: 0, z: -halfDepth, scaleX: halfLength * 2, scaleZ: borderWidth },
      { x: 0, z: halfDepth, scaleX: halfLength * 2, scaleZ: borderWidth },
      { x: -halfLength, z: 0, scaleX: borderWidth, scaleZ: halfDepth * 2 },
      { x: halfLength, z: 0, scaleX: borderWidth, scaleZ: halfDepth * 2 },
    ] as const;
    const createOutlineMesh = (part: (typeof outlineParts)[number]): Mesh3D => {
      const mesh = resources.createMesh(
        root,
        resources.cube(),
        resources.material({ color: COLORS.selection }),
        { castShadow: false, receiveShadow: false },
      );
      mesh.position.set(part.x, 0.185, STOP_SHELTER_LAYOUT.platformOutwardOffset + part.z);
      mesh.scale.set(part.scaleX, 0.025, part.scaleZ);
      mesh.visible = false;
      meshes.push(mesh);
      return mesh;
    };
    const selectionOutline = [
      createOutlineMesh(outlineParts[0]),
      createOutlineMesh(outlineParts[1]),
      createOutlineMesh(outlineParts[2]),
      createOutlineMesh(outlineParts[3]),
    ] as const;

    return resources.createPrefab(root, { meshes, selectionOutline });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
