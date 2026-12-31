import {
  Container3D,
  CubeGeometry,
  CylinderGeometry,
  Material3D,
  Mesh3D,
  SphereGeometry,
} from '@pixi/3d';
import type { Geometry3D } from '@pixi/3d';
import type { CityPrefab } from './types';

/** PBR values included in a renderer-owned shared material cache key. */
export interface CityMaterialOptions {
  readonly color: number;
  readonly roughness?: number;
  readonly metallic?: number;
}

/** Shared geometry/material cache and instance ownership for one City renderer. */
export interface CityModelResources {
  cube(): Geometry3D;
  sphere(): Geometry3D;
  wheel(): Geometry3D;
  material(options: CityMaterialOptions): Material3D;
  createRoot(): Container3D;
  discardRoot(root: Container3D): void;
  createMesh(
    root: Container3D,
    geometry: Geometry3D,
    material: Material3D,
    options?: { readonly castShadow?: boolean; readonly receiveShadow?: boolean },
  ): Mesh3D;
  createPrefab<TParts extends object>(root: Container3D, parts: TParts): CityPrefab<TParts>;
  dispose(): void;
}

/** Creates application-owned caches whose geometry and materials are shared by instances. */
export function createCityModelResources(): CityModelResources {
  let cubeGeometry: Geometry3D | undefined;
  let wheelGeometry: Geometry3D | undefined;
  let sphereGeometry: Geometry3D | undefined;
  const materials = new Map<string, Material3D>();
  const roots = new Set<Container3D>();
  let disposed = false;

  const assertUsable = (): void => {
    if (disposed) {
      throw new Error('City model resources have been disposed.');
    }
  };

  const destroyRoot = (root: Container3D): void => {
    if (!roots.delete(root)) {
      return;
    }
    root.destroy({ children: true, geometry: false, material: false });
  };

  return {
    cube(): Geometry3D {
      assertUsable();
      cubeGeometry ??= new CubeGeometry();
      return cubeGeometry;
    },

    sphere(): Geometry3D {
      assertUsable();
      sphereGeometry ??= new SphereGeometry({ radius: 1, widthSegments: 8, heightSegments: 6 });
      return sphereGeometry;
    },

    wheel(): Geometry3D {
      assertUsable();
      wheelGeometry ??= new CylinderGeometry({
        radiusTop: 0.5,
        radiusBottom: 0.5,
        height: 1,
        radialSegments: 10,
      });
      return wheelGeometry;
    },

    material(options): Material3D {
      assertUsable();
      validateColor(options.color, 'material color');
      const roughness = options.roughness ?? 0.82;
      const metallic = options.metallic ?? 0;
      validateUnitInterval(roughness, 'roughness');
      validateUnitInterval(metallic, 'metallic');
      const key = `${options.color >>> 0}|${roughness}|${metallic}`;
      let material = materials.get(key);
      if (!material) {
        material = new Material3D({ baseColor: options.color, roughness, metallic });
        materials.set(key, material);
      }
      return material;
    },

    createRoot(): Container3D {
      assertUsable();
      const root = new Container3D();
      roots.add(root);
      root.once('destroyed', () => roots.delete(root));
      return root;
    },

    discardRoot(root): void {
      assertUsable();
      destroyRoot(root);
    },

    createMesh(root, geometry, material, options = {}): Mesh3D {
      assertUsable();
      if (!roots.has(root)) {
        throw new Error('Prefab root is not owned by these City model resources.');
      }
      const mesh = new Mesh3D({
        geometry,
        material,
        castShadow: options.castShadow ?? true,
        receiveShadow: options.receiveShadow ?? true,
      });
      root.addChild(mesh);
      return mesh;
    },

    createPrefab<TParts extends object>(root: Container3D, parts: TParts): CityPrefab<TParts> {
      assertUsable();
      if (!roots.has(root)) {
        throw new Error('Prefab root is not owned by these City model resources.');
      }
      let instanceDisposed = false;
      return {
        root,
        parts,
        dispose(): void {
          if (instanceDisposed) {
            return;
          }
          instanceDisposed = true;
          destroyRoot(root);
        },
      };
    },

    dispose(): void {
      if (disposed) {
        return;
      }
      for (const root of [...roots]) {
        destroyRoot(root);
      }
      for (const material of materials.values()) {
        material.destroy();
      }
      wheelGeometry?.destroy();
      sphereGeometry?.destroy();
      cubeGeometry?.destroy();
      materials.clear();
      wheelGeometry = undefined;
      sphereGeometry = undefined;
      cubeGeometry = undefined;
      disposed = true;
    },
  };
}

function validateColor(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffff) {
    throw new RangeError(`${name} must be a 24-bit RGB integer.`);
  }
}

function validateUnitInterval(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${name} must be in [0, 1].`);
  }
}
