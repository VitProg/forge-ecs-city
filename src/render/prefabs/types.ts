import type { Container3D, Mesh3D } from '@pixi/3d';

/** A renderer-owned instance with typed mesh handles for pose and color updates. */
export interface CityPrefab<TParts extends object> {
  readonly root: Container3D;
  readonly parts: TParts;
  dispose(): void;
}

/** City vehicle mesh handles used by presentation systems. */
export interface VehiclePrefabParts {
  readonly bodyPanels: readonly Mesh3D[];
  readonly windows: readonly Mesh3D[];
  readonly wheels: readonly Mesh3D[];
  readonly headlights: readonly Mesh3D[];
  readonly trim: readonly Mesh3D[];
}

/** City resident mesh handles used by presentation systems. */
export interface ResidentPrefabParts {
  readonly body: Mesh3D;
  readonly head: Mesh3D;
  readonly legs: readonly [Mesh3D, Mesh3D];
}

/** Render kind accepted by the local vehicle prefab factories. */
export type VehiclePrefabKind = 'car' | 'bus';

/** Color and scale options for one vehicle prefab instance. */
export interface VehiclePrefabOptions {
  readonly seed?: number;
  readonly scale?: number;
  readonly bodyColor?: number;
  readonly glassColor?: number;
  readonly trimColor?: number;
  readonly headlightColor?: number;
}

/** Color and body-width options for one resident prefab instance. */
export interface ResidentPrefabOptions {
  readonly seed?: number;
  readonly entityId?: number;
  readonly bodyScale?: number;
  readonly bodyColor?: number;
  readonly headColor?: number;
  readonly legColor?: number;
}
