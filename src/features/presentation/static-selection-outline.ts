import type { Container3D, Mesh3D } from '@pixi/3d';

import type { CityModelResources } from '../../render/prefabs';

const OUTLINE_COLOR = 0x7bc7ad;
const OUTLINE_THICKNESS = 0.055;
const OUTLINE_HEIGHT = 0.045;

export interface StaticSelectionBounds {
  readonly width: number;
  readonly depth: number;
  readonly elevation: number;
  readonly centerX?: number;
  readonly centerZ?: number;
}

/** Adds a thin owner-local selection frame without changing shared model materials. */
export function createStaticSelectionOutline(
  resources: CityModelResources,
  root: Container3D,
  bounds: StaticSelectionBounds,
): readonly [Mesh3D, Mesh3D, Mesh3D, Mesh3D] {
  const width = Math.max(OUTLINE_THICKNESS * 2, bounds.width);
  const depth = Math.max(OUTLINE_THICKNESS * 2, bounds.depth);
  const centerX = bounds.centerX ?? 0;
  const centerZ = bounds.centerZ ?? 0;
  const material = resources.material({ color: OUTLINE_COLOR });
  const frontBack = [
    { z: centerZ - depth / 2, scaleX: width, scaleZ: OUTLINE_THICKNESS },
    { z: centerZ + depth / 2, scaleX: width, scaleZ: OUTLINE_THICKNESS },
  ] as const;
  const sides = [
    { x: centerX - width / 2, scaleX: OUTLINE_THICKNESS, scaleZ: depth },
    { x: centerX + width / 2, scaleX: OUTLINE_THICKNESS, scaleZ: depth },
  ] as const;
  const horizontal = frontBack.map(({ z, scaleX, scaleZ }) => {
    const mesh = resources.createMesh(root, resources.cube(), material, {
      castShadow: false,
      receiveShadow: false,
    });
    mesh.position.set(centerX, bounds.elevation, z);
    mesh.scale.set(scaleX, OUTLINE_HEIGHT, scaleZ);
    mesh.visible = false;
    return mesh;
  });
  const vertical = sides.map(({ x, scaleX, scaleZ }) => {
    const mesh = resources.createMesh(root, resources.cube(), material, {
      castShadow: false,
      receiveShadow: false,
    });
    mesh.position.set(x, bounds.elevation, centerZ);
    mesh.scale.set(scaleX, OUTLINE_HEIGHT, scaleZ);
    mesh.visible = false;
    return mesh;
  });
  return [horizontal[0]!, horizontal[1]!, vertical[0]!, vertical[1]!];
}
