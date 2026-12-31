import type { Mesh3D } from '@pixi/3d';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';
import { createBuildingWindows } from './building-windows';
import type { BuildingWindows } from './building-windows';

const FRAME_COLOR = 0xdad7c8;
const INK_COLOR = 0x17211f;

export interface OfficePrefabOptions {
  readonly role: 'volume' | 'entry';
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly wallColor: number;
}

export type OfficePrefabParts =
  | {
      readonly role: 'volume';
      readonly plinth: Mesh3D;
      readonly body: Mesh3D;
      readonly roof: Mesh3D;
      readonly windows: BuildingWindows;
    }
  | { readonly role: 'entry'; readonly body: Mesh3D };

/** Creates an office volume or entry from renderer-shared geometry and materials. */
export function createOfficePrefab(
  resources: CityModelResources,
  options: OfficePrefabOptions,
): CityPrefab<OfficePrefabParts> {
  validateDimension(options.width, 'office width');
  validateDimension(options.depth, 'office depth');
  validateDimension(options.height, 'office height');
  validateColor(options.wallColor, 'office wall color');
  const root = resources.createRoot();

  try {
    if (options.role === 'entry') {
      const body = resources.createMesh(
        root,
        resources.cube(),
        resources.material({ color: options.wallColor }),
        { castShadow: false, receiveShadow: false },
      );
      body.position.y = options.height / 2;
      body.scale.set(options.width, options.height, options.depth);

      return resources.createPrefab(root, { role: 'entry', body });
    }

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

    return resources.createPrefab(root, { role: 'volume', plinth, body, roof, windows });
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
