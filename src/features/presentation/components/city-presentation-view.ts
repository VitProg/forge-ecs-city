import { component } from '@forge-ecs/core';
import type { BaseMaterial3D, Mesh3D } from '@pixi/3d';
import { restoreStaticSelectionTint } from '../static-selection-visuals';
import type { StaticSelectionTintState } from '../static-selection-visuals';
import type {
  CityPrefab,
  CrosswalkPrefabParts,
  EntrancePrefabParts,
  GroundPrefabParts,
  HousePrefabParts,
  OfficePrefabParts,
  ParkPrefabParts,
  ResidentPrefabParts,
  RoadSurfacePrefab,
  RoadJunctionPrefabParts,
  ShelterPrefabParts,
  StreetlightPrefabParts,
  TreePrefabParts,
  VehiclePrefabParts,
} from '../../../render/prefabs';

/** Dynamic and static City visual kinds stored in direct ECS-owned views. */
export type CityPresentationKind =
  | 'resident'
  | 'car'
  | 'bus'
  | 'house'
  | 'office'
  | 'tree'
  | 'park'
  | 'crosswalk'
  | 'road-junction'
  | 'ground'
  | 'entrance'
  | 'stop'
  | 'streetlight'
  | 'road-surface';
export type CityActorPresentationKind = 'resident' | 'car' | 'bus';

/** Typed model instance owned by one City actor entity. */
export type CityPresentationModel =
  | { readonly kind: 'resident'; readonly prefab: CityPrefab<ResidentPrefabParts> }
  | { readonly kind: 'car' | 'bus'; readonly prefab: CityPrefab<VehiclePrefabParts> }
  | { readonly kind: 'house'; readonly prefab: CityPrefab<HousePrefabParts> }
  | { readonly kind: 'office'; readonly prefab: CityPrefab<OfficePrefabParts> }
  | { readonly kind: 'tree'; readonly prefab: CityPrefab<TreePrefabParts> }
  | { readonly kind: 'park'; readonly prefab: CityPrefab<ParkPrefabParts> }
  | { readonly kind: 'crosswalk'; readonly prefab: CityPrefab<CrosswalkPrefabParts> }
  | { readonly kind: 'road-junction'; readonly prefab: CityPrefab<RoadJunctionPrefabParts> }
  | { readonly kind: 'ground'; readonly prefab: CityPrefab<GroundPrefabParts> }
  | { readonly kind: 'entrance'; readonly prefab: CityPrefab<EntrancePrefabParts> }
  | { readonly kind: 'stop'; readonly prefab: CityPrefab<ShelterPrefabParts> }
  | { readonly kind: 'streetlight'; readonly prefab: CityPrefab<StreetlightPrefabParts> }
  | { readonly kind: 'road-surface'; readonly prefab: RoadSurfacePrefab };

/** Runtime model and owner-local selection overlay for one City view entity. */
export interface CityPresentationViewData {
  model: CityPresentationModel | undefined;
  selectionMeshes?: readonly Mesh3D[];
  selectionTintMaterials?: StaticSelectionTintState;
  appliedBodyColor: number | undefined;
  bridgeOwned: boolean;
  bridgeReady: boolean;
  residentFadeMaterials?: {
    readonly meshes: readonly Mesh3D[];
    readonly originals: readonly BaseMaterial3D[];
    readonly copies: readonly BaseMaterial3D[];
  };
}

/** Releases an entity-owned model without touching renderer-shared geometry or materials. */
export const CityPresentationView = component<CityPresentationViewData>(
  () => ({
    model: undefined,
    selectionMeshes: undefined,
    selectionTintMaterials: undefined,
    appliedBodyColor: undefined,
    bridgeOwned: false,
    bridgeReady: false,
  }),
  {
    name: 'CityPresentationView',
    clone: () => ({
      model: undefined,
      selectionMeshes: undefined,
      selectionTintMaterials: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
      bridgeReady: false,
    }),
    onDelete(view) {
      if (view.selectionTintMaterials) {
        restoreStaticSelectionTint(view.selectionTintMaterials);
        view.selectionTintMaterials = undefined;
      }
      if (!view.bridgeOwned) {
        view.model?.prefab.dispose();
      }
      view.model = undefined;
      view.selectionMeshes = undefined;
      view.residentFadeMaterials?.copies.forEach((material) => material.destroy());
      view.residentFadeMaterials = undefined;
      view.bridgeOwned = false;
      view.bridgeReady = false;
    },
  },
);
