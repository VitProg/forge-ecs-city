import type { Entity } from '@forge-ecs/core';
import type { Material3D } from '@pixi/3d';
import type { Pixi3DPose } from '@forge-ecs/pixi-3d';
import { Position, PreviousPosition, PreviousRotation, Rotation } from '@forge-ecs/movement';
import { pedestrianBodyScale } from '../../render/pedestrian-layout';
import { pedestrianRadius } from '../pedestrians/utils/pedestrian-crowd';
import { PEDESTRIAN_RECOVERY_FADE_SECONDS } from '../pedestrians/recovery/pedestrian-recovery';
import { ResidentData } from '../pedestrians/components/resident-data';
import { ResidentTag } from '../pedestrians/tags/resident-tag';
import { CityPresentationView } from './components/city-presentation-view';
import type {
  CityActorPresentationKind,
  CityPresentationModel,
} from './components/city-presentation-view';
import type { CityModelResources } from '../../render/prefabs';
import { createBusPrefab, createCarPrefab, createResidentPrefab } from '../../render/prefabs';
import { getActorBodyColor, syncResidentFadeAlpha } from './actor-visual-state';

export interface ActorPresentationModelOptions {
  readonly resources: CityModelResources;
  readonly getSeed: () => number;
  readonly getSelection: () => { readonly kind: string; readonly id: number } | undefined;
}

/** Creates the renderer model for a dynamic City actor. */
export function createActorPresentationModel(
  entity: Entity,
  kind: CityActorPresentationKind,
  options: ActorPresentationModelOptions,
): CityPresentationModel {
  const seed = options.getSeed();
  if (kind === 'resident') {
    const radius = pedestrianRadius(seed, entity.id);
    return {
      kind,
      prefab: createResidentPrefab(options.resources, {
        seed,
        entityId: entity.id,
        bodyScale: pedestrianBodyScale(radius),
      }),
    };
  }
  return {
    kind,
    prefab:
      kind === 'bus'
        ? createBusPrefab(options.resources)
        : createCarPrefab(options.resources, { seed: entity.id }),
  };
}

/** Reads the current or previous renderer pose from an actor entity. */
export function readActorPose(entity: Entity, previous = false): Pixi3DPose | undefined {
  const position = entity.tryGet(previous ? PreviousPosition : Position);
  if (!position) return undefined;
  if (entity.has(ResidentTag)) {
    const resident = entity.tryGet(ResidentData);
    if (!resident) return undefined;
    return {
      x: position.x,
      y: position.y,
      height: 0,
      yaw: previous ? resident.previousRotationY : resident.rotationY,
    };
  }
  const rotation = entity.tryGet(previous ? PreviousRotation : Rotation);
  if (!rotation) return undefined;
  return { x: position.x, y: position.y, height: 0, yaw: -rotation.angle };
}

/** Synchronizes actor body color and resident recovery fade materials. */
export function syncActorAppearance(
  entity: Entity,
  kind: CityActorPresentationKind,
  model: CityPresentationModel,
  options: ActorPresentationModelOptions,
): void {
  const view = entity.ref(CityPresentationView);
  if (kind === 'resident' && model.kind === 'resident') {
    syncResidentFadeAlpha(
      view,
      model,
      Math.max(
        0,
        Math.min(
          1,
          entity.read(ResidentData).recoveryFadeRemaining / PEDESTRIAN_RECOVERY_FADE_SECONDS,
        ),
      ),
    );
  }
  const selection = options.getSelection();
  const selected = selection?.kind === kind && selection.id === entity.id;
  const seed = options.getSeed();
  const bodyColor = getActorBodyColor(kind, entity.id, seed, selected);
  if (view.appliedBodyColor === bodyColor) return;
  const bodyMaterial: Material3D = options.resources.material({ color: bodyColor });
  if (kind === 'resident' && model.kind === 'resident') {
    model.prefab.parts.body.material = bodyMaterial;
  } else if ((kind === 'car' || kind === 'bus') && (model.kind === 'car' || model.kind === 'bus')) {
    for (const panel of model.prefab.parts.bodyPanels) panel.material = bodyMaterial;
  }
  view.appliedBodyColor = bodyColor;
}
