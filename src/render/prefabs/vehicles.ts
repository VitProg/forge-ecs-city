import type { Mesh3D } from '@pixi/3d';
import {
  carPaintColor,
  vehicleBoxParts,
  vehicleHeadlightAnchors,
  vehicleScale,
  vehicleWheelAnchors,
  vehicleWheelScale,
} from '../vehicle-layout';
import type { CityModelResources } from './resources';
import type {
  CityPrefab,
  VehiclePrefabKind,
  VehiclePrefabOptions,
  VehiclePrefabParts,
} from './types';

const BUS_COLOR = 0xe6b95e;
const GLASS_COLOR = 0x9ec5c8;
const TRIM_COLOR = 0x17211f;
const HEADLIGHT_COLOR = 0xfff0c1;

/** Creates the current City car shape with renderer-shared geometry and materials. */
export function createCarPrefab(
  resources: CityModelResources,
  options: VehiclePrefabOptions = {},
): CityPrefab<VehiclePrefabParts> {
  return createVehiclePrefab(resources, 'car', options);
}

/** Creates the current City bus shape with renderer-shared geometry and materials. */
export function createBusPrefab(
  resources: CityModelResources,
  options: VehiclePrefabOptions = {},
): CityPrefab<VehiclePrefabParts> {
  return createVehiclePrefab(resources, 'bus', options);
}

function createVehiclePrefab(
  resources: CityModelResources,
  kind: VehiclePrefabKind,
  options: VehiclePrefabOptions,
): CityPrefab<VehiclePrefabParts> {
  const seed = options.seed ?? 0;
  assertSeed(seed);
  const scale = options.scale ?? vehicleScale(kind);
  assertPositive(scale, 'vehicle scale');
  const bodyColor = options.bodyColor ?? (kind === 'bus' ? BUS_COLOR : carPaintColor(seed));
  const glassColor = options.glassColor ?? GLASS_COLOR;
  const trimColor = options.trimColor ?? TRIM_COLOR;
  const headlightColor = options.headlightColor ?? HEADLIGHT_COLOR;
  const root = resources.createRoot();
  root.scale.set(scale, scale, scale);

  try {
    const bodyPanels: Mesh3D[] = [];
    const windows: Mesh3D[] = [];
    const trim: Mesh3D[] = [];
    for (const part of vehicleBoxParts(kind)) {
      const color =
        part.material === 'body' ? bodyColor : part.material === 'glass' ? glassColor : trimColor;
      const mesh = resources.createMesh(root, resources.cube(), resources.material({ color }), {
        castShadow: part.material !== 'glass',
        receiveShadow: part.material !== 'glass',
      });
      mesh.position.set(part.position.x, part.position.y, part.position.z);
      mesh.scale.set(part.scale.x, part.scale.y, part.scale.z);
      mesh.rotation.z = part.rotationZ ?? 0;
      if (part.material === 'body') {
        bodyPanels.push(mesh);
      } else if (part.material === 'glass') {
        windows.push(mesh);
      } else {
        trim.push(mesh);
      }
    }

    const wheels = vehicleWheelAnchors(kind).map((position) => {
      const wheel = resources.createMesh(
        root,
        resources.wheel(),
        resources.material({ color: trimColor }),
        { castShadow: true },
      );
      const scale = vehicleWheelScale(kind);
      wheel.position.set(position.x, position.y, position.z);
      wheel.scale.set(scale.x, scale.y, scale.z);
      wheel.rotation.x = Math.PI / 2;
      return wheel;
    });
    const headlights = vehicleHeadlightAnchors(kind).map((position) => {
      const lamp = resources.createMesh(
        root,
        resources.cube(),
        resources.material({ color: headlightColor, roughness: 0.4 }),
        { castShadow: false, receiveShadow: false },
      );
      lamp.position.set(position.x, position.y, position.z);
      lamp.scale.set(kind === 'car' ? 0.09 : 0.12, 0.1, kind === 'car' ? 0.14 : 0.17);
      return lamp;
    });

    return resources.createPrefab(root, { bodyPanels, windows, wheels, headlights, trim });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number.`);
  }
}

function assertSeed(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError('vehicle seed must be a safe integer.');
  }
}
