import { BatchedMesh3D, Container3D, Mesh3D } from '@pixi/3d';
import type { BaseMaterial3D } from '@pixi/3d';
import { CITY_SELECTION_MASK_BIT } from '../../render/static-selection-silhouette';

const SELECTED_TINT_COLOR = 0x00dce8;
const SELECTED_TINT_AMOUNT = 0.28;

export interface StaticSelectionBatchTintTarget {
  readonly batch: BatchedMesh3D;
  readonly material: BaseMaterial3D;
}

export interface StaticSelectionTintState {
  readonly meshBindings: readonly {
    readonly mesh: Mesh3D;
    readonly original: BaseMaterial3D;
    readonly tinted: BaseMaterial3D;
  }[];
  readonly batchBindings: readonly {
    readonly batch: BatchedMesh3D;
    readonly original: BaseMaterial3D;
    readonly tinted: BaseMaterial3D;
  }[];
}

/** Returns the real prefab meshes used for a selected static model's tint. */
export function getStaticSelectionMeshes(root: Container3D): readonly Mesh3D[] {
  const meshes: Mesh3D[] = [];
  const visit = (container: Container3D): void => {
    for (const child of container.children) {
      if (child instanceof Mesh3D) {
        meshes.push(child);
      }
      if (child instanceof Container3D) {
        visit(child);
      }
    }
  };

  visit(root);
  return meshes;
}

/** Applies an opaque cyan tint through owner-local material copies and returns their restoration data. */
export function applyStaticSelectionTint(
  meshes: readonly Mesh3D[],
  batches: readonly StaticSelectionBatchTintTarget[],
): StaticSelectionTintState {
  const meshBindings = meshes.map((mesh) => {
    const original = mesh.material;
    const tinted = original.clone({ extraBits: [CITY_SELECTION_MASK_BIT] });
    tinted.baseColor = blendColor(original.baseColor, SELECTED_TINT_COLOR, SELECTED_TINT_AMOUNT);
    mesh.material = tinted;
    return { mesh, original, tinted };
  });
  const batchBindings = batches.map(({ batch, material }) => {
    const tinted = material.clone({ extraBits: [CITY_SELECTION_MASK_BIT] });
    tinted.baseColor = blendColor(material.baseColor, SELECTED_TINT_COLOR, SELECTED_TINT_AMOUNT);
    for (let index = 0; index < batch.size; index += 1) {
      batch.setMaterialAt(index, tinted);
    }
    return { batch, original: material, tinted };
  });

  return { meshBindings, batchBindings };
}

/** Restores original owner materials and releases the selection-only copies. */
export function restoreStaticSelectionTint(state: StaticSelectionTintState): void {
  for (const binding of state.meshBindings) {
    binding.mesh.material = binding.original;
    binding.tinted.destroy();
  }
  for (const binding of state.batchBindings) {
    for (let index = 0; index < binding.batch.size; index += 1) {
      binding.batch.setMaterialAt(index, binding.original);
    }
    binding.tinted.destroy();
  }
}

function blendColor(base: number, tint: number, amount: number): number {
  const blendChannel = (shift: number): number =>
    Math.round(((base >>> shift) & 0xff) * (1 - amount) + ((tint >>> shift) & 0xff) * amount);
  return (blendChannel(16) << 16) | (blendChannel(8) << 8) | blendChannel(0);
}
