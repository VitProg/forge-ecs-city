import { all, createFeature, none, type Entity } from '@forge-ecs/core';
import type { Container3D, Material3D } from '@pixi/3d';
import { BusData } from '../transit/components/bus-data';
import { ResidentData } from '../pedestrians/components/resident-data';
import { ResidentTag } from '../pedestrians/tags/resident-tag';
import { CarData } from '../traffic/components/car-data';
import { Position, PreviousPosition, PreviousRotation, Rotation } from '@forge-ecs/movement';
import { pedestrianBodyScale, pedestrianClothingColor } from '../../render/pedestrian-layout';
import { carPaintColor } from '../../render/vehicle-layout';
import { pedestrianRadius } from '../../simulation/pedestrian-crowd';
import { CityPresentationView } from './components/city-presentation-view';
import { CityStaticVisual } from '../city-map/components/static-visual-data';
import { CityStopVisual } from '../city-map/components/city-stop-visual';
import type { CityStopVisualData } from '../city-map/components/city-stop-visual';
import { CityRoadSurfaceVisual } from '../city-map/components/road-surface-visual';
import type { CityRoadSurfaceVisualData } from '../city-map/components/road-surface-visual';
import {
  createBusPrefab,
  createCarPrefab,
  createHousePrefab,
  createOfficePrefab,
  createRoadSurfacePrefab,
  createResidentPrefab,
  createShelterPrefab,
  createStreetlightPrefab,
  createTreePrefab,
} from '../../render/prefabs';
import type {
  CityActorPresentationKind,
  CityPresentationKind,
  CityPresentationModel,
} from './components/city-presentation-view';
import type { CityStaticVisualData } from '../city-map/components/static-visual-data';
import type { CityModelResources } from '../../render/prefabs';

const SELECTION_COLOR = 0x7bc7ad;
const BUS_COLOR = 0xe6b95e;

/** Current presentation selection, kept outside the ECS actor-to-model ownership path. */
export interface CityPresentationSelection {
  readonly kind: CityPresentationKind;
  readonly id: number;
}

/** Per-renderer context used by the same-World actor presentation feature. */
export interface CityPresentationFeatureOptions {
  readonly parent: Container3D;
  readonly resources: CityModelResources;
  readonly getSeed: () => number;
  readonly getSelection: () => CityPresentationSelection | undefined;
  /** Maximum number of missing static and stop roots created per render pass. */
  readonly staticCreationBudget?: number;
}

/** Registers City model references directly on their simulation entities. */
export function createCityPresentationFeature(options: CityPresentationFeatureOptions) {
  const staticCreationBudget = options.staticCreationBudget ?? 32;

  if (!Number.isSafeInteger(staticCreationBudget) || staticCreationBudget < 1) {
    throw new RangeError('City static creation budget must be a positive safe integer.');
  }

  return createFeature({
    registerTypes(world) {
      world.types.component(CityPresentationView);
    },
    registerSystems(world) {
      world.systems.addRender((alpha, ecs) => {
        ecs.query(all(Position, ResidentTag, ResidentData)).forEach((entity) => {
          syncEntity(entity, 'resident', alpha, options);
        });
        ecs.query(all(Position, Rotation, PreviousRotation, CarData)).forEach((entity) => {
          syncEntity(entity, 'car', alpha, options);
        });
        ecs.query(all(Position, Rotation, PreviousRotation, BusData)).forEach((entity) => {
          syncEntity(entity, 'bus', alpha, options);
        });

        ecs
          .query(all(Position, CityRoadSurfaceVisual), none(CityPresentationView))
          .forEach((entity) => {
            syncRoadSurfaceEntity(entity, entity.read(CityRoadSurfaceVisual), options);
          });
        ecs.query(all(Position, CityRoadSurfaceVisual, CityPresentationView)).forEach((entity) => {
          syncRoadSurfacePose(entity);
        });

        let remainingCreations = staticCreationBudget;
        ecs.query(all(Position, CityStaticVisual), none(CityPresentationView)).forEach((entity) => {
          if (remainingCreations <= 0) {
            return;
          }

          syncStaticEntity(entity, entity.read(CityStaticVisual), options);
          remainingCreations -= 1;
        });
        ecs.query(all(Position, CityStaticVisual, CityPresentationView)).forEach((entity) => {
          syncStaticPose(entity);
        });
        ecs.query(all(Position, CityStopVisual), none(CityPresentationView)).forEach((entity) => {
          if (remainingCreations <= 0) {
            return;
          }

          syncStopEntity(entity, entity.read(CityStopVisual), options);
          remainingCreations -= 1;
        });
        ecs.query(all(Position, CityStopVisual, CityPresentationView)).forEach((entity) => {
          syncStopPose(entity);
        });
      }, 1000);
    },
  });
}

function syncRoadSurfaceEntity(
  entity: Entity,
  visual: CityRoadSurfaceVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== 'road-surface') {
    entity.delete(CityPresentationView);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, { model: undefined, appliedBodyColor: undefined });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = {
      kind: 'road-surface' as const,
      prefab: createRoadSurfacePrefab(options.resources, visual),
    };

    try {
      view.model = model;
      model.prefab.root.eventMode = 'passive';
      options.parent.addChild(model.prefab.root);
    } catch (error) {
      view.model = undefined;
      model.prefab.dispose();
      throw error;
    }
  }

  syncRoadSurfacePose(entity, visual);
}

function syncRoadSurfacePose(entity: Entity, visual = entity.read(CityRoadSurfaceVisual)): void {
  const model = entity.tryGet(CityPresentationView)?.model;

  if (!model || model.kind !== 'road-surface') {
    return;
  }

  const position = entity.read(Position);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y = visual.rotationY;
  model.prefab.root.visible = true;
}

function syncEntity(
  entity: Entity,
  kind: CityActorPresentationKind,
  alpha: number,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== kind) {
    entity.delete(CityPresentationView);
    view = undefined;
  }

  if (!view?.model) {
    if (!view) {
      entity.set(CityPresentationView, { model: undefined, appliedBodyColor: undefined });
      view = entity.ref(CityPresentationView);
    }

    const model = createModel(entity, kind, options);

    try {
      view.model = model;
      model.prefab.root.eventMode = 'passive';
      options.parent.addChild(model.prefab.root);
    } catch (error) {
      view.model = undefined;
      model.prefab.dispose();
      throw error;
    }
  }

  const model = view.model;

  if (!model) {
    return;
  }

  syncPose(entity, kind, model, alpha);
  syncAppearance(entity, kind, model, options);
}

function syncStaticEntity(
  entity: Entity,
  visual: CityStaticVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== visual.kind) {
    entity.delete(CityPresentationView);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, { model: undefined, appliedBodyColor: undefined });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = createStaticModel(visual, options);

    try {
      view.model = model;
      model.prefab.root.eventMode = 'passive';
      options.parent.addChild(model.prefab.root);
    } catch (error) {
      view.model = undefined;
      model.prefab.dispose();
      throw error;
    }
  }

  syncStaticPose(entity);
}

function syncStopEntity(
  entity: Entity,
  visual: CityStopVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== 'stop') {
    entity.delete(CityPresentationView);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, { model: undefined, appliedBodyColor: undefined });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = { kind: 'stop' as const, prefab: createShelterPrefab(options.resources) };

    try {
      view.model = model;
      model.prefab.root.eventMode = 'passive';
      options.parent.addChild(model.prefab.root);
    } catch (error) {
      view.model = undefined;
      model.prefab.dispose();
      throw error;
    }
  }

  syncStopPose(entity, visual);
}

function syncStopPose(entity: Entity, visual = entity.read(CityStopVisual)): void {
  const model = entity.tryGet(CityPresentationView)?.model;

  if (!model || model.kind !== 'stop') {
    return;
  }

  const position = entity.read(Position);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y = visual.rotationY;
  model.prefab.root.visible = true;
}

function createStaticModel(
  visual: CityStaticVisualData,
  options: CityPresentationFeatureOptions,
): CityPresentationModel {
  if (visual.kind === 'tree') {
    return { kind: 'tree', prefab: createTreePrefab(options.resources, visual.scale) };
  }

  if (visual.kind === 'office') {
    return {
      kind: 'office',
      prefab: createOfficePrefab(options.resources, {
        role: visual.role,
        width: visual.width,
        depth: visual.depth,
        height: visual.height,
        wallColor: visual.wallColor,
      }),
    };
  }

  if (visual.kind === 'streetlight') {
    return { kind: 'streetlight', prefab: createStreetlightPrefab(options.resources) };
  }

  const door =
    visual.doorX !== undefined && visual.doorZ !== undefined
      ? {
          x: visual.doorX,
          z: visual.doorZ,
          rotationY: visual.doorRotationY ?? 0,
        }
      : undefined;

  return {
    kind: 'house',
    prefab: createHousePrefab(options.resources, {
      width: visual.width,
      depth: visual.depth,
      height: visual.height,
      wallColor: visual.wallColor,
      ...(door ? { door } : {}),
    }),
  };
}

function syncStaticPose(entity: Entity): void {
  const model = entity.tryGet(CityPresentationView)?.model;

  if (
    !model ||
    (model.kind !== 'house' &&
      model.kind !== 'office' &&
      model.kind !== 'tree' &&
      model.kind !== 'streetlight')
  ) {
    return;
  }

  const position = entity.read(Position);
  const visual = entity.read(CityStaticVisual);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y =
    visual.kind === 'house' || visual.kind === 'office' || visual.kind === 'streetlight'
      ? visual.rotationY
      : 0;
  model.prefab.root.visible = true;
}

function createModel(
  entity: Entity,
  kind: CityActorPresentationKind,
  options: CityPresentationFeatureOptions,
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

function syncPose(
  entity: Entity,
  kind: CityActorPresentationKind,
  model: CityPresentationModel,
  alpha: number,
): void {
  const position = entity.read(Position);
  const previous = entity.tryGet(PreviousPosition);
  const t = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 0));
  const x = previous ? previous.x + (position.x - previous.x) * t : position.x;
  const z = previous ? previous.y + (position.y - previous.y) * t : position.y;
  let rotationY: number;

  if (kind === 'resident') {
    const resident = entity.read(ResidentData);

    rotationY = interpolateAngle(resident.previousRotationY, resident.rotationY, t);
    model.prefab.root.visible = resident.stage !== 'inside-building';
  } else if (kind === 'bus') {
    const rotation = entity.read(Rotation);
    const previousRotation = entity.read(PreviousRotation);

    rotationY = interpolateAngle(-previousRotation.angle, -rotation.angle, t);
    model.prefab.root.visible = true;
  } else {
    const rotation = entity.read(Rotation);
    const previousRotation = entity.read(PreviousRotation);

    rotationY = interpolateAngle(-previousRotation.angle, -rotation.angle, t);
    model.prefab.root.visible = true;
  }

  model.prefab.root.position.set(x, 0, z);
  model.prefab.root.rotation.y = rotationY;
}

function syncAppearance(
  entity: Entity,
  kind: CityActorPresentationKind,
  model: CityPresentationModel,
  options: CityPresentationFeatureOptions,
): void {
  const view = entity.ref(CityPresentationView);
  const selection = options.getSelection();
  const selected = selection?.kind === kind && selection.id === entity.id;
  const seed = options.getSeed();
  const bodyColor = selected
    ? SELECTION_COLOR
    : kind === 'resident'
      ? pedestrianClothingColor(seed, entity.id)
      : kind === 'bus'
        ? BUS_COLOR
        : carPaintColor(entity.id);
  if (view.appliedBodyColor === bodyColor) {
    return;
  }

  const bodyMaterial: Material3D = options.resources.material({ color: bodyColor });

  if (kind === 'resident' && model.kind === 'resident') {
    model.prefab.parts.body.material = bodyMaterial;
  } else if ((kind === 'car' || kind === 'bus') && (model.kind === 'car' || model.kind === 'bus')) {
    for (const panel of model.prefab.parts.bodyPanels) {
      panel.material = bodyMaterial;
    }
  }
  view.appliedBodyColor = bodyColor;
}

function interpolateAngle(from: number, to: number, alpha: number): number {
  const fullTurn = Math.PI * 2;
  const difference = ((((to - from + Math.PI) % fullTurn) + fullTurn) % fullTurn) - Math.PI;

  return from + difference * alpha;
}
