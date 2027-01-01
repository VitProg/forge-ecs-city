import { pedestrianClothingColor } from '../../render/pedestrian-layout';
import { carPaintColor } from '../../render/vehicle-layout';
import type { CityPresentationViewData } from './components/city-presentation-view';
import type {
  CityActorPresentationKind,
  CityPresentationModel,
} from './components/city-presentation-view';

const SELECTION_COLOR = 0x7bc7ad;
const BUS_COLOR = 0xe6b95e;

/** Resolves the actor body color from its selection and stable City identity. */
export function getActorBodyColor(
  kind: CityActorPresentationKind,
  entityId: number,
  seed: number,
  selected: boolean,
): number {
  return selected
    ? SELECTION_COLOR
    : kind === 'resident'
      ? pedestrianClothingColor(seed, entityId)
      : kind === 'bus'
        ? BUS_COLOR
        : carPaintColor(entityId);
}

/** Applies recovery opacity using owner-local blended materials. */
export function syncResidentFadeAlpha(
  view: CityPresentationViewData,
  model: Extract<CityPresentationModel, { readonly kind: 'resident' }>,
  alpha: number,
): void {
  const fadeMaterials = view.residentFadeMaterials;
  if (alpha >= 1) {
    if (fadeMaterials) {
      fadeMaterials.meshes.forEach((mesh, index) => {
        const material = fadeMaterials.originals[index];
        if (material) mesh.material = material;
      });
      fadeMaterials.copies.forEach((material) => material.destroy());
      view.residentFadeMaterials = undefined;
    }
    return;
  }

  if (!fadeMaterials) {
    const meshes = [model.prefab.parts.body, model.prefab.parts.head, ...model.prefab.parts.legs];
    const originals = meshes.map((mesh) => mesh.material);
    const copies = originals.map((material) => material.clone({ alphaMode: 'blend' }));
    meshes.forEach((mesh, index) => {
      const material = copies[index];
      if (material) mesh.material = material;
    });
    view.residentFadeMaterials = { meshes, originals, copies };
    for (const material of copies) material.alpha = alpha;
    return;
  }

  fadeMaterials.copies.forEach((material) => {
    material.alpha = alpha;
  });
}
