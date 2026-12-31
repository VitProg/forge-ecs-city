import { all, createFeature, none, type Entity, type FeatureDef } from '@forge-ecs/core';
import type { Container3D, Material3D } from '@pixi/3d';
import {
  createPixi3DFeature,
  mapLogicalXYToWorldXZ,
  Pixi3DDynamic,
  Pixi3DView,
  Pixi3DVisible,
  Pixi3DVisual,
  setPixi3DVisible,
  setPixi3DVisual,
} from '@forge-ecs/pixi-3d';
import type { Pixi3DPose } from '@forge-ecs/pixi-3d';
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
import { CityParkVisual } from '../city-map/components/park-visual';
import type { CityParkVisualData } from '../city-map/components/park-visual';
import { CityCrosswalkVisual } from '../city-map/components/crosswalk-visual';
import type { CityCrosswalkVisualData } from '../city-map/components/crosswalk-visual';
import { CityRoadJunctionVisual } from '../city-map/components/road-junction-visual';
import type { CityRoadJunctionVisualData } from '../city-map/components/road-junction-visual';
import { CityGroundVisual } from '../city-map/components/ground-visual';
import type { CityGroundVisualData } from '../city-map/components/ground-visual';
import { CityEntranceVisual } from '../city-map/components/entrance-visual';
import type { CityEntranceVisualData } from '../city-map/components/entrance-visual';
import { NodeData } from '../city-map/components/node-data';
import {
  createBusPrefab,
  createCarPrefab,
  createCrosswalkPrefab,
  createGroundPrefab,
  createEntrancePrefab,
  createHousePrefab,
  createOfficePrefab,
  createParkPrefab,
  createRoadJunctionPrefab,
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
  readonly generationId: number;
  readonly parent: Container3D;
  readonly resources: CityModelResources;
  readonly getSeed: () => number;
  readonly getSelection: () => CityPresentationSelection | undefined;
  /** Maximum number of missing static, ground, corner, entrance, park, crosswalk, and stop roots per pass. */
  readonly staticCreationBudget?: number;
}

/** Actual ECS-owned static presentation work for one staged map generation. */
export interface CityStaticPresentationReadiness {
  readonly generationId: number;
  readonly status: 'pending' | 'ready' | 'disposed';
  readonly totalRoots: number;
  readonly readyRoots: number;
  readonly pendingRoots: number;
}

/** Presentation feature plus generation-scoped static readiness. */
export interface CityPresentationFeatureHandle {
  readonly feature: FeatureDef;
  getStaticReadiness(): CityStaticPresentationReadiness;
  dispose(): void;
}

/** Registers City model references directly on their simulation entities. */
export function createCityPresentationFeature(
  options: CityPresentationFeatureOptions,
): CityPresentationFeatureHandle {
  const staticCreationBudget = options.staticCreationBudget ?? 32;
  let bridgeAlpha = 1;
  let staticReadiness: CityStaticPresentationReadiness = {
    generationId: options.generationId,
    status: 'pending',
    totalRoots: 0,
    readyRoots: 0,
    pendingRoots: 0,
  };
  let staticRootTotal = 0;
  let staticRootsReady = 0;
  let staticRootCountInitialized = false;
  let featureDisposed = false;

  if (!Number.isSafeInteger(staticCreationBudget) || staticCreationBudget < 1) {
    throw new RangeError('City static creation budget must be a positive safe integer.');
  }

  const pixiFeature = createPixi3DFeature({
    parent: options.parent,
    picking: false,
    phase: 'render',
    order: 1001,
    readPose(entity) {
      return readActorPose(entity);
    },
    readPreviousPose(entity) {
      return readActorPose(entity, true);
    },
    getAlpha() {
      return bridgeAlpha;
    },
    mapPose: mapLogicalXYToWorldXZ,
  });

  const feature = createFeature({
    registerTypes(world) {
      pixiFeature.registerTypes?.(world);
      world.types.component(CityPresentationView);
    },
    registerSystems(world) {
      staticReadiness = {
        generationId: options.generationId,
        status: 'pending',
        totalRoots: 0,
        readyRoots: 0,
        pendingRoots: 0,
      };
      staticRootTotal = 0;
      staticRootsReady = 0;
      staticRootCountInitialized = false;
      pixiFeature.registerSystems?.(world);
      world.systems.addRender((alpha, ecs) => {
        if (featureDisposed) {
          return;
        }
        bridgeAlpha = alpha;
        ecs.query(all(Position, ResidentTag, ResidentData)).forEach((entity) => {
          syncEntity(entity, 'resident', options);
        });
        ecs.query(all(Position, Rotation, PreviousRotation, CarData)).forEach((entity) => {
          syncEntity(entity, 'car', options);
        });
        ecs.query(all(Position, Rotation, PreviousRotation, BusData)).forEach((entity) => {
          syncEntity(entity, 'bus', options);
        });

        if (!staticRootCountInitialized) {
          const countRoots = (query: {
            forEach(callback: (entity: Entity) => void): void;
          }): void => {
            query.forEach((entity) => {
              staticRootTotal += 1;
              if (entity.has(CityPresentationView)) {
                staticRootsReady += 1;
              }
            });
          };
          countRoots(ecs.query(all(Position, CityRoadSurfaceVisual)));
          countRoots(ecs.query(all(Position, CityGroundVisual)));
          countRoots(ecs.query(all(Position, NodeData, CityEntranceVisual)));
          countRoots(ecs.query(all(Position, NodeData, CityRoadJunctionVisual)));
          countRoots(ecs.query(all(Position, CityCrosswalkVisual)));
          countRoots(ecs.query(all(Position, Rotation, CityParkVisual)));
          countRoots(ecs.query(all(Position, CityStaticVisual)));
          countRoots(ecs.query(all(Position, CityStopVisual)));
          staticRootCountInitialized = true;
        }

        let remainingCreations = staticCreationBudget;
        ecs
          .query(all(Position, CityRoadSurfaceVisual), none(CityPresentationView))
          .forEach((entity) => {
            if (remainingCreations <= 0) {
              return;
            }

            syncRoadSurfaceEntity(entity, entity.read(CityRoadSurfaceVisual), options);
            remainingCreations -= 1;
            staticRootsReady += 1;
          });
        ecs.query(all(Position, CityRoadSurfaceVisual, CityPresentationView)).forEach((entity) => {
          syncRoadSurfacePose(entity);
        });

        ecs.query(all(Position, CityGroundVisual), none(CityPresentationView)).forEach((entity) => {
          if (remainingCreations <= 0) {
            return;
          }

          syncGroundEntity(entity, entity.read(CityGroundVisual), options);
          remainingCreations -= 1;
          staticRootsReady += 1;
        });
        ecs.query(all(Position, CityGroundVisual, CityPresentationView)).forEach((entity) => {
          syncGroundPose(entity);
        });
        ecs
          .query(all(Position, NodeData, CityEntranceVisual), none(CityPresentationView))
          .forEach((entity) => {
            if (remainingCreations <= 0) {
              return;
            }

            syncEntranceEntity(entity, entity.read(CityEntranceVisual), options);
            remainingCreations -= 1;
            staticRootsReady += 1;
          });
        ecs
          .query(all(Position, NodeData, CityEntranceVisual, CityPresentationView))
          .forEach((entity) => {
            syncEntrancePose(entity);
          });
        ecs
          .query(all(Position, NodeData, CityRoadJunctionVisual), none(CityPresentationView))
          .forEach((entity) => {
            if (remainingCreations <= 0) {
              return;
            }

            syncRoadJunctionEntity(entity, entity.read(CityRoadJunctionVisual), options);
            remainingCreations -= 1;
            staticRootsReady += 1;
          });
        ecs
          .query(all(Position, NodeData, CityRoadJunctionVisual, CityPresentationView))
          .forEach((entity) => {
            syncRoadJunctionPose(entity);
          });
        ecs
          .query(all(Position, CityCrosswalkVisual), none(CityPresentationView))
          .forEach((entity) => {
            if (remainingCreations <= 0) {
              return;
            }

            syncCrosswalkEntity(entity, entity.read(CityCrosswalkVisual), options);
            remainingCreations -= 1;
            staticRootsReady += 1;
          });
        ecs.query(all(Position, CityCrosswalkVisual, CityPresentationView)).forEach((entity) => {
          syncCrosswalkPose(entity);
        });
        ecs
          .query(all(Position, Rotation, CityParkVisual), none(CityPresentationView))
          .forEach((entity) => {
            if (remainingCreations <= 0) {
              return;
            }

            syncParkEntity(entity, entity.read(CityParkVisual), options);
            remainingCreations -= 1;
            staticRootsReady += 1;
          });
        ecs
          .query(all(Position, Rotation, CityParkVisual, CityPresentationView))
          .forEach((entity) => {
            syncParkPose(entity);
          });
        ecs.query(all(Position, CityStaticVisual), none(CityPresentationView)).forEach((entity) => {
          if (remainingCreations <= 0) {
            return;
          }

          syncStaticEntity(entity, entity.read(CityStaticVisual), options);
          remainingCreations -= 1;
          staticRootsReady += 1;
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
          staticRootsReady += 1;
        });
        ecs.query(all(Position, CityStopVisual, CityPresentationView)).forEach((entity) => {
          syncStopPose(entity, options);
        });

        const pendingRoots = Math.max(0, staticRootTotal - staticRootsReady);
        staticReadiness = {
          generationId: options.generationId,
          status: pendingRoots === 0 ? 'ready' : 'pending',
          totalRoots: staticRootTotal,
          readyRoots: staticRootsReady,
          pendingRoots,
        };
      }, 1000);
    },
  });

  return {
    feature,
    getStaticReadiness() {
      return staticReadiness;
    },
    dispose() {
      if (featureDisposed) {
        return;
      }
      featureDisposed = true;
      staticReadiness = {
        generationId: options.generationId,
        status: 'disposed',
        totalRoots: staticRootTotal,
        readyRoots: staticRootsReady,
        pendingRoots: Math.max(0, staticRootTotal - staticRootsReady),
      };
    },
  };
}

function syncEntranceEntity(
  entity: Entity,
  visual: CityEntranceVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== 'entrance') {
    entity.delete(CityPresentationView);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = {
      kind: 'entrance' as const,
      prefab: createEntrancePrefab(options.resources, visual),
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

  syncEntrancePose(entity);
}

function syncEntrancePose(entity: Entity): void {
  const model = entity.tryGet(CityPresentationView)?.model;

  if (!model || model.kind !== 'entrance') {
    return;
  }

  const position = entity.read(Position);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y = 0;
  model.prefab.root.visible = true;
}

function syncGroundEntity(
  entity: Entity,
  visual: CityGroundVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== 'ground') {
    entity.delete(CityPresentationView);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = {
      kind: 'ground' as const,
      prefab: createGroundPrefab(options.resources, visual),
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

  syncGroundPose(entity);
}

function syncGroundPose(entity: Entity): void {
  const model = entity.tryGet(CityPresentationView)?.model;

  if (!model || model.kind !== 'ground') {
    return;
  }

  const position = entity.read(Position);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y = 0;
  model.prefab.root.visible = true;
}

function syncRoadJunctionEntity(
  entity: Entity,
  visual: CityRoadJunctionVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== 'road-junction') {
    entity.delete(CityPresentationView);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = {
      kind: 'road-junction' as const,
      prefab: createRoadJunctionPrefab(options.resources, visual),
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

  syncRoadJunctionPose(entity);
}

function syncRoadJunctionPose(entity: Entity): void {
  const model = entity.tryGet(CityPresentationView)?.model;

  if (!model || model.kind !== 'road-junction') {
    return;
  }

  const position = entity.read(Position);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y = 0;
  model.prefab.root.visible = true;
}

function syncCrosswalkEntity(
  entity: Entity,
  visual: CityCrosswalkVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== 'crosswalk') {
    entity.delete(CityPresentationView);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = {
      kind: 'crosswalk' as const,
      prefab: createCrosswalkPrefab(options.resources, visual),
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

  syncCrosswalkPose(entity);
}

function syncCrosswalkPose(entity: Entity): void {
  const model = entity.tryGet(CityPresentationView)?.model;

  if (!model || model.kind !== 'crosswalk') {
    return;
  }

  const position = entity.read(Position);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y = 0;
  model.prefab.root.visible = true;
}

function syncParkEntity(
  entity: Entity,
  visual: CityParkVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== 'park') {
    entity.delete(CityPresentationView);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = { kind: 'park' as const, prefab: createParkPrefab(options.resources, visual) };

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

  syncParkPose(entity);
}

function syncParkPose(entity: Entity): void {
  const model = entity.tryGet(CityPresentationView)?.model;

  if (!model || model.kind !== 'park') {
    return;
  }

  const position = entity.read(Position);
  const rotation = entity.read(Rotation);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y = -rotation.angle;
  model.prefab.root.visible = true;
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
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
    });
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
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== kind) {
    deletePresentationView(entity);
    view = undefined;
  }

  if (!view?.model) {
    if (!view) {
      entity.set(CityPresentationView, {
        model: undefined,
        appliedBodyColor: undefined,
        bridgeOwned: false,
      });
    }

    if (!entity.has(Pixi3DDynamic)) {
      entity.setTag(Pixi3DDynamic);
    }
    const shouldBeVisible =
      kind !== 'resident' || entity.read(ResidentData).stage !== 'inside-building';
    const visibility = entity.tryGet(Pixi3DVisible);
    if (visibility ? visibility.visible !== shouldBeVisible : !shouldBeVisible) {
      setPixi3DVisible(entity, shouldBeVisible);
    }
    if (!entity.has(Pixi3DVisual)) {
      setPixi3DVisual(entity, (target, scope) => {
        const model = createModel(target, kind, options);
        const targetView = target.ref(CityPresentationView);
        targetView.model = model;
        targetView.bridgeOwned = true;
        model.prefab.root.eventMode = 'passive';
        scope.track(model.prefab.root, () => model.prefab.dispose());
        syncAppearance(target, kind, model, options);
        return model.prefab.root;
      });
    }
    return;
  }

  const model = view.model;

  if (!model) {
    return;
  }

  syncAppearance(entity, kind, model, options);
}

function deletePresentationView(entity: Entity): void {
  if (entity.has(Pixi3DVisual)) {
    entity.delete(Pixi3DVisual);
  }
  if (entity.has(Pixi3DView)) {
    entity.delete(Pixi3DView);
  }
  if (entity.has(Pixi3DDynamic)) {
    entity.delete(Pixi3DDynamic);
  }
  entity.delete(CityPresentationView);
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
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
    });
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
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
    });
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

  syncStopPose(entity, options, visual);
}

function syncStopPose(
  entity: Entity,
  options: CityPresentationFeatureOptions,
  visual = entity.read(CityStopVisual),
): void {
  const model = entity.tryGet(CityPresentationView)?.model;

  if (!model || model.kind !== 'stop') {
    return;
  }

  const position = entity.read(Position);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y = visual.rotationY;
  model.prefab.root.visible = true;
  const selection = options.getSelection();
  const isSelected = selection?.kind === 'stop' && selection.id === entity.id;
  for (const outline of model.prefab.parts.selectionOutline) {
    outline.visible = isSelected;
  }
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

function readActorPose(entity: Entity, previous = false): Pixi3DPose | undefined {
  const position = entity.tryGet(previous ? PreviousPosition : Position);
  if (!position) {
    return undefined;
  }

  if (entity.has(ResidentTag)) {
    const resident = entity.tryGet(ResidentData);
    if (!resident) {
      return undefined;
    }
    return {
      x: position.x,
      y: position.y,
      height: 0,
      yaw: previous ? resident.previousRotationY : resident.rotationY,
    };
  }

  const rotation = entity.tryGet(previous ? PreviousRotation : Rotation);
  if (!rotation) {
    return undefined;
  }
  return { x: position.x, y: position.y, height: 0, yaw: -rotation.angle };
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
