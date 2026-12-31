import { BatchedMesh3D, Matrix4, RenderPassBit } from '@pixi/3d';
import type { Container3D } from '@pixi/3d';
import type { CityModelResources } from './resources';

const GLASS_COLOR = 0x9ec5c8;

/** Dimensions for the facade window layout shared by homes and offices. */
export interface BuildingWindowOptions {
  readonly width: number;
  readonly depth: number;
  readonly height: number;
}

/** Local pose and dimensions for one batched facade window. */
export interface BuildingWindowPlacement {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly scale: { readonly x: number; readonly y: number; readonly z: number };
}

/** Batch and shared source material for one building's owner-local window slots. */
export interface BuildingWindows {
  readonly batch: BatchedMesh3D;
  readonly material: ReturnType<CityModelResources['material']>;
}

/** Computes the same facade window placements previously collected by the renderer. */
export function createBuildingWindowLayout(
  options: BuildingWindowOptions,
): BuildingWindowPlacement[] {
  const floorCount = Math.max(1, Math.floor((options.height - 0.35) / 0.78));
  const columns = Math.max(1, Math.min(3, Math.floor(options.width / 0.78)));
  const placements: BuildingWindowPlacement[] = [];

  for (let floor = 0; floor < floorCount; floor += 1) {
    const y = 0.58 + floor * 0.78;
    for (let column = 0; column < columns; column += 1) {
      const x = -options.width / 2 + ((column + 1) * options.width) / (columns + 1);
      const z = -options.depth / 2 + ((column + 1) * options.depth) / (columns + 1);
      placements.push(
        { position: { x, y, z: options.depth / 2 + 0.035 }, scale: { x: 0.3, y: 0.4, z: 0.07 } },
        { position: { x, y, z: -options.depth / 2 - 0.035 }, scale: { x: 0.3, y: 0.4, z: 0.07 } },
        {
          position: { x: options.width / 2 + 0.035, y, z },
          scale: { x: 0.07, y: 0.4, z: 0.3 },
        },
        {
          position: { x: -options.width / 2 - 0.035, y, z },
          scale: { x: 0.07, y: 0.4, z: 0.3 },
        },
      );
    }
  }

  return placements;
}

/** Creates one building-owned instance batch with the existing facade window layout. */
export function createBuildingWindows(
  root: Container3D,
  resources: CityModelResources,
  options: BuildingWindowOptions,
): BuildingWindows {
  const placements = createBuildingWindowLayout(options);
  const batch = new BatchedMesh3D({
    size: placements.length,
    label: 'City building facade windows',
  });

  try {
    const material = resources.material({ color: GLASS_COLOR });
    for (const [index, placement] of placements.entries()) {
      addWindow(batch, resources, material, index, placement.position, placement.scale);
    }
    root.addChild(batch);
    return { batch, material };
  } catch (error) {
    batch.destroy();
    throw error;
  }
}

function addWindow(
  batch: BatchedMesh3D,
  resources: CityModelResources,
  material: ReturnType<CityModelResources['material']>,
  index: number,
  position: { readonly x: number; readonly y: number; readonly z: number },
  scale: { readonly x: number; readonly y: number; readonly z: number },
): void {
  const transform = new Matrix4().scale(scale).setPosition(position);
  batch.setGeometryAt(index, resources.cube());
  batch.setMaterialAt(index, material);
  batch.setMatrixAt(index, transform);
  batch.items[index]!.receiveShadow = false;
  batch.setPassesAt(index, RenderPassBit.OPAQUE);
  batch.invalidate(index);
}
