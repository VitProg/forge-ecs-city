import type { Mesh3D } from '@pixi/3d';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';
import { createBuildingWindows } from './building-windows';
import type { BuildingWindows } from './building-windows';

const FRAME_COLOR = 0xdad7c8;
const INK_COLOR = 0x17211f;

/** Local door position and quarter-turn relative to the house root. */
export interface HouseDoorPrefabOptions {
  readonly x: number;
  readonly z: number;
  readonly rotationY: number;
}

/** Dimensions and palette for one current City residential volume. */
export interface HousePrefabOptions {
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly wallColor: number;
  readonly door?: HouseDoorPrefabOptions;
}

/** Typed mesh handles for one residential volume. */
export interface HousePrefabParts {
  readonly plinth: Mesh3D;
  readonly body: Mesh3D;
  readonly roof: Mesh3D;
  readonly windows: BuildingWindows;
  readonly door?: Mesh3D;
}

/** Creates the current house volume from renderer-shared geometry and materials. */
export function createHousePrefab(
  resources: CityModelResources,
  options: HousePrefabOptions,
): CityPrefab<HousePrefabParts> {
  validateDimension(options.width, 'house width');
  validateDimension(options.depth, 'house depth');
  validateDimension(options.height, 'house height');
  validateColor(options.wallColor, 'house wall color');
  const root = resources.createRoot();

  try {
    const plinth = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: FRAME_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    plinth.position.y = 0.19;
    plinth.scale.set(options.width + 0.14, 0.3, options.depth + 0.14);

    const body = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: options.wallColor }),
      { castShadow: true, receiveShadow: true },
    );
    body.position.y = 0.32 + options.height / 2;
    body.scale.set(options.width, options.height, options.depth);

    const roof = resources.createMesh(
      root,
      resources.cube(),
      resources.material({ color: INK_COLOR }),
      { castShadow: true, receiveShadow: true },
    );
    roof.position.y = options.height + 0.36;
    roof.scale.set(options.width + 0.08, 0.08, options.depth + 0.08);

    const windows = createBuildingWindows(root, resources, options);

    let door: Mesh3D | undefined;
    if (options.door) {
      door = resources.createMesh(
        root,
        resources.cube(),
        resources.material({ color: INK_COLOR }),
        { castShadow: false, receiveShadow: false },
      );
      door.position.set(options.door.x, 0.42, options.door.z);
      door.rotation.y = options.door.rotationY;
      door.scale.set(0.32, 0.8, 0.12);
    }

    return resources.createPrefab(root, {
      plinth,
      body,
      roof,
      windows,
      ...(door ? { door } : {}),
    });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}

function validateDimension(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number.`);
  }
}

function validateColor(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffff) {
    throw new RangeError(`${name} must be a 24-bit RGB integer.`);
  }
}
