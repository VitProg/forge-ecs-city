import {
  all,
  createFeature,
  none,
  type Entity,
  type EventReceiver,
  type FeatureDef,
} from '@forge-ecs/core';
import type { Container3D, Material3D, View3D } from '@pixi/3d';
import type { Renderer } from 'pixi.js';
import {
  createPixi3DFeature,
  mapLogicalXYToWorldXZ,
  Pixi3DDynamic,
  Pixi3DView,
  Pixi3DVisible,
  Pixi3DVisual,
  Pixi3DSelectionClearRequest,
  Pixi3DSelectionRequest,
  setPixi3DVisible,
  setPixi3DVisual,
} from '@forge-ecs/pixi-3d';
import type {
  Pixi3DPose,
  Pixi3DSelectionClearRequestData,
  Pixi3DSelectionRequestData,
} from '@forge-ecs/pixi-3d';
import { BusData } from '../transit/components/bus-data';
import { ResidentData } from '../pedestrians/components/resident-data';
import { ResidentTag } from '../pedestrians/tags/resident-tag';
import { CarData } from '../traffic/components/car-data';
import { Position, PreviousPosition, PreviousRotation, Rotation } from '@forge-ecs/movement';
import { pedestrianBodyScale, pedestrianClothingColor } from '../../render/pedestrian-layout';
import { carPaintColor } from '../../render/vehicle-layout';
import { pedestrianRadius } from '../../simulation/pedestrian-crowd';
import { CityPresentationView } from './components/city-presentation-view';
import { createCityGroundVisualLayout } from '../city-map/ground-visual-layout';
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
import { createStaticSelectionOutline } from './static-selection-outline';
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
import type { CityMap } from '../../shared/contracts';

const SELECTION_COLOR = 0x7bc7ad;
const BUS_COLOR = 0xe6b95e;

/** Current presentation selection, kept outside the ECS actor-to-model ownership path. */
export interface CityPresentationSelection {
  readonly kind: CityPresentationKind;
  readonly id: number;
  readonly components?: readonly string[];
}

/** Per-renderer context used by the same-World actor presentation feature. */
export interface CityPresentationFeatureOptions {
  readonly generationId: number;
  readonly map: CityMap;
  readonly parent: Container3D;
  readonly renderer?: Renderer;
  readonly view?: View3D;
  readonly resources: CityModelResources;
  readonly getSeed: () => number;
  readonly getSelection: () => CityPresentationSelection | undefined;
  readonly onSelection: (selection: CityPresentationSelection | undefined) => void;
  readonly consumeSelectionGesturePermission: () => boolean;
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
  if (!Number.isSafeInteger(staticCreationBudget) || staticCreationBudget < 1) {
    throw new RangeError('City static creation budget must be a positive safe integer.');
  }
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
  const groundLayout = createCityGroundVisualLayout(options.map);
  const stagedGroundModel: CityPresentationModel = {
    kind: 'ground',
    prefab: createGroundPrefab(options.resources, groundLayout.visual),
  };
  let pendingGroundModel: CityPresentationModel | undefined = stagedGroundModel;

  const pixiFeature = createPixi3DFeature({
    parent: options.parent,
    ...(options.renderer ? { renderer: options.renderer } : {}),
    ...(options.view ? { view: options.view } : {}),
    picking: true,
    selection: {
      gesture: { mode: 'tap', movementThresholdPx: 5 },
      backgroundTarget: stagedGroundModel.prefab.root,
    },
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
      let selectionReceiver: EventReceiver<Pixi3DSelectionRequestData> | undefined;
      let clearReceiver: EventReceiver<Pixi3DSelectionClearRequestData> | undefined;
      world.systems.addCallOnce({
        init(ecs) {
          selectionReceiver = ecs.registerEventReceiver(Pixi3DSelectionRequest);
          clearReceiver = ecs.registerEventReceiver(Pixi3DSelectionClearRequest);
        },
        destroy(ecs) {
          if (selectionReceiver) {
            ecs.deleteEventReceiver(selectionReceiver);
            selectionReceiver = undefined;
          }
          if (clearReceiver) {
            ecs.deleteEventReceiver(clearReceiver);
            clearReceiver = undefined;
          }
        },
      });
      world.systems.addRender((_alpha, ecs) => {
        if (featureDisposed) {
          return;
        }
        selectionReceiver?.forEach((event) => {
          const entity = ecs.resolve(event.value.target);
          const model = entity?.tryGet(CityPresentationView)?.model;
          if (options.consumeSelectionGesturePermission()) {
            options.onSelection(
              entity && model
                ? {
                    kind: model.kind,
                    id: entity.id,
                    components: readPresentationComponentLabels(entity),
                  }
                : undefined,
            );
          }
        });
        clearReceiver?.forEach(() => {
          if (options.consumeSelectionGesturePermission()) {
            options.onSelection(undefined);
          }
        });
      });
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
              const view = entity.tryGet(CityPresentationView);
              if (view && entity.tryGet(Pixi3DView)?.root) {
                view.bridgeReady = true;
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
          });
        ecs.query(all(Position, CityRoadSurfaceVisual, CityPresentationView)).forEach((entity) => {
          syncRoadSurfacePose(entity);
          markStaticRootReady(entity);
        });

        ecs.query(all(Position, CityGroundVisual), none(CityPresentationView)).forEach((entity) => {
          if (remainingCreations <= 0) {
            return;
          }

          syncGroundEntity(entity, entity.read(CityGroundVisual), options, pendingGroundModel);
          pendingGroundModel = undefined;
          remainingCreations -= 1;
        });
        ecs.query(all(Position, CityGroundVisual, CityPresentationView)).forEach((entity) => {
          syncGroundPose(entity);
          markStaticRootReady(entity);
        });
        ecs
          .query(all(Position, NodeData, CityEntranceVisual), none(CityPresentationView))
          .forEach((entity) => {
            if (remainingCreations <= 0) {
              return;
            }

            syncEntranceEntity(entity, entity.read(CityEntranceVisual), options);
            remainingCreations -= 1;
          });
        ecs
          .query(all(Position, NodeData, CityEntranceVisual, CityPresentationView))
          .forEach((entity) => {
            syncEntrancePose(entity);
            markStaticRootReady(entity);
          });
        ecs
          .query(all(Position, NodeData, CityRoadJunctionVisual), none(CityPresentationView))
          .forEach((entity) => {
            if (remainingCreations <= 0) {
              return;
            }

            syncRoadJunctionEntity(entity, entity.read(CityRoadJunctionVisual), options);
            remainingCreations -= 1;
          });
        ecs
          .query(all(Position, NodeData, CityRoadJunctionVisual, CityPresentationView))
          .forEach((entity) => {
            syncRoadJunctionPose(entity);
            markStaticRootReady(entity);
          });
        ecs
          .query(all(Position, CityCrosswalkVisual), none(CityPresentationView))
          .forEach((entity) => {
            if (remainingCreations <= 0) {
              return;
            }

            syncCrosswalkEntity(entity, entity.read(CityCrosswalkVisual), options);
            remainingCreations -= 1;
          });
        ecs.query(all(Position, CityCrosswalkVisual, CityPresentationView)).forEach((entity) => {
          syncCrosswalkPose(entity);
          markStaticRootReady(entity);
        });
        ecs
          .query(all(Position, Rotation, CityParkVisual), none(CityPresentationView))
          .forEach((entity) => {
            if (remainingCreations <= 0) {
              return;
            }

            syncParkEntity(entity, entity.read(CityParkVisual), options);
            remainingCreations -= 1;
          });
        ecs
          .query(all(Position, Rotation, CityParkVisual, CityPresentationView))
          .forEach((entity) => {
            syncParkPose(entity);
            markStaticRootReady(entity);
          });
        ecs.query(all(Position, CityStaticVisual), none(CityPresentationView)).forEach((entity) => {
          if (remainingCreations <= 0) {
            return;
          }

          syncStaticEntity(entity, entity.read(CityStaticVisual), options);
          remainingCreations -= 1;
        });
        ecs.query(all(Position, CityStaticVisual, CityPresentationView)).forEach((entity) => {
          syncStaticPose(entity);
          markStaticRootReady(entity);
        });
        ecs.query(all(Position, CityStopVisual), none(CityPresentationView)).forEach((entity) => {
          if (remainingCreations <= 0) {
            return;
          }

          syncStopEntity(entity, entity.read(CityStopVisual), options);
          remainingCreations -= 1;
        });
        ecs.query(all(Position, CityStopVisual, CityPresentationView)).forEach((entity) => {
          syncStopPose(entity, options);
          markStaticRootReady(entity);
        });
        ecs.query(all(CityPresentationView)).forEach((entity) => {
          syncStaticSelectionOutline(entity, options);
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

      const markStaticRootReady = (entity: Entity): void => {
        const view = entity.tryGet(CityPresentationView);
        if (view && !view.bridgeReady && entity.tryGet(Pixi3DView)?.root) {
          view.bridgeReady = true;
          staticRootsReady += 1;
        }
      };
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
      pendingGroundModel?.prefab.dispose();
      pendingGroundModel = undefined;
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

/** Lists the concrete ECS data that gives the picked City model its current role. */
function readPresentationComponentLabels(entity: Entity): readonly string[] {
  const labels = ['Position', 'CityPresentationView', 'Pixi3DView'];
  if (entity.has(Rotation)) {
    labels.push('Rotation');
  }
  if (entity.has(PreviousRotation)) {
    labels.push('PreviousRotation');
  }
  if (entity.has(ResidentData)) {
    labels.push('ResidentData');
  }
  if (entity.has(ResidentTag)) {
    labels.push('ResidentTag');
  }
  if (entity.has(CarData)) {
    labels.push('CarData');
  }
  if (entity.has(BusData)) {
    labels.push('BusData');
  }
  if (entity.has(CityStaticVisual)) {
    labels.push('CityStaticVisual');
  }
  if (entity.has(CityStopVisual)) {
    labels.push('CityStopVisual');
  }
  if (entity.has(CityRoadSurfaceVisual)) {
    labels.push('CityRoadSurfaceVisual');
  }
  if (entity.has(CityParkVisual)) {
    labels.push('CityParkVisual');
  }
  if (entity.has(CityCrosswalkVisual)) {
    labels.push('CityCrosswalkVisual');
  }
  if (entity.has(CityRoadJunctionVisual)) {
    labels.push('CityRoadJunctionVisual');
  }
  if (entity.has(CityGroundVisual)) {
    labels.push('CityGroundVisual');
  }
  if (entity.has(CityEntranceVisual)) {
    labels.push('CityEntranceVisual');
  }
  if (entity.has(NodeData)) {
    labels.push('NodeData');
  }
  return labels;
}

function syncEntranceEntity(
  entity: Entity,
  visual: CityEntranceVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== 'entrance') {
    deletePresentationView(entity);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
      bridgeReady: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = {
      kind: 'entrance' as const,
      prefab: createEntrancePrefab(options.resources, visual),
    };

    try {
      registerStaticModel(entity, model);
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
  stagedModel: CityPresentationModel | undefined,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== 'ground') {
    deletePresentationView(entity);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
      bridgeReady: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = stagedModel ?? {
      kind: 'ground' as const,
      prefab: createGroundPrefab(options.resources, visual),
    };

    try {
      registerStaticModel(entity, model);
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
    deletePresentationView(entity);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
      bridgeReady: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = {
      kind: 'road-junction' as const,
      prefab: createRoadJunctionPrefab(options.resources, visual),
    };

    try {
      registerStaticModel(entity, model);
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
    deletePresentationView(entity);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
      bridgeReady: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = {
      kind: 'crosswalk' as const,
      prefab: createCrosswalkPrefab(options.resources, visual),
    };

    try {
      registerStaticModel(entity, model);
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
    deletePresentationView(entity);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
      bridgeReady: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = { kind: 'park' as const, prefab: createParkPrefab(options.resources, visual) };

    try {
      registerStaticModel(entity, model);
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
    deletePresentationView(entity);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
      bridgeReady: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = {
      kind: 'road-surface' as const,
      prefab: createRoadSurfacePrefab(options.resources, visual),
    };

    try {
      registerStaticModel(entity, model);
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
        bridgeReady: false,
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

/** Registers an existing City prefab as the direct view owned by its ECS entity. */
function registerStaticModel(entity: Entity, model: CityPresentationModel): void {
  const view = entity.ref(CityPresentationView);
  view.model = model;
  view.bridgeOwned = false;
  view.bridgeReady = false;
  setPixi3DVisual(
    entity,
    (target) => {
      target.ref(CityPresentationView).bridgeOwned = true;
      return model.prefab.root;
    },
    () => model.prefab.dispose(),
  );
}

function syncStaticEntity(
  entity: Entity,
  visual: CityStaticVisualData,
  options: CityPresentationFeatureOptions,
): void {
  let view = entity.tryGet(CityPresentationView);

  if (view?.model && view.model.kind !== visual.kind) {
    deletePresentationView(entity);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
      bridgeReady: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = createStaticModel(visual, options);

    try {
      registerStaticModel(entity, model);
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
    deletePresentationView(entity);
    view = undefined;
  }

  if (!view) {
    entity.set(CityPresentationView, {
      model: undefined,
      appliedBodyColor: undefined,
      bridgeOwned: false,
      bridgeReady: false,
    });
    view = entity.ref(CityPresentationView);
  }

  if (!view.model) {
    const model = { kind: 'stop' as const, prefab: createShelterPrefab(options.resources) };

    try {
      registerStaticModel(entity, model);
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

function syncStaticSelectionOutline(entity: Entity, options: CityPresentationFeatureOptions): void {
  const view = entity.ref(CityPresentationView);
  const model = view.model;
  if (
    !model ||
    model.kind === 'resident' ||
    model.kind === 'car' ||
    model.kind === 'bus' ||
    model.kind === 'stop'
  ) {
    return;
  }

  if (!view.selectionOutline) {
    const bounds = readStaticSelectionBounds(entity, model.kind);
    view.selectionOutline = createStaticSelectionOutline(
      options.resources,
      model.prefab.root,
      bounds,
    );
  }
  const selected = options.getSelection();
  const isSelected = selected?.kind === model.kind && selected.id === entity.id;
  for (const mesh of view.selectionOutline) {
    mesh.visible = isSelected;
  }
}

function readStaticSelectionBounds(
  entity: Entity,
  kind: Exclude<CityPresentationModel['kind'], CityActorPresentationKind | 'stop'>,
): { width: number; depth: number; elevation: number; centerX?: number; centerZ?: number } {
  if (kind === 'house' || kind === 'office') {
    const visual = entity.read(CityStaticVisual);
    return visual.kind === 'house' || visual.kind === 'office'
      ? { width: visual.width, depth: visual.depth, elevation: 0.075 }
      : { width: 0.72, depth: 0.72, elevation: 0.06 };
  }
  if (kind === 'tree') {
    return { width: 1.25, depth: 1.25, elevation: 0.06 };
  }
  if (kind === 'streetlight') {
    return { width: 0.72, depth: 0.72, elevation: 0.06 };
  }
  if (kind === 'park') {
    const visual = entity.read(CityParkVisual);
    return { width: visual.width, depth: visual.depth, elevation: 0.26 };
  }
  if (kind === 'road-surface') {
    const visual = entity.read(CityRoadSurfaceVisual);
    return {
      width: visual.length,
      depth: visual.width,
      elevation: visual.elevation + visual.thickness / 2 + 0.035,
    };
  }
  if (kind === 'road-junction') {
    return { width: 2.8, depth: 2.8, elevation: 0.055 };
  }
  if (kind === 'crosswalk') {
    const visual = entity.read(CityCrosswalkVisual);
    return visual.orientation === 'horizontal'
      ? { width: visual.crossingLength, depth: visual.width, elevation: 0.075 }
      : { width: visual.width, depth: visual.crossingLength, elevation: 0.075 };
  }
  if (kind === 'ground') {
    const visual = entity.read(CityGroundVisual);
    return { width: visual.width, depth: visual.depth, elevation: -0.075 };
  }

  const visual = entity.read(CityEntranceVisual);
  const segments = [
    {
      x: visual.accessPathOffsetX,
      z: visual.accessPathOffsetZ,
      length: visual.accessPathLength,
      rotationY: visual.accessPathRotationY,
      width: 0.48,
    },
    {
      x: visual.blockPathOffsetX,
      z: visual.blockPathOffsetZ,
      length: visual.blockPathLength,
      rotationY: visual.blockPathRotationY,
      width: 0.42,
    },
  ];
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const segment of segments) {
    const halfLength = segment.length / 2;
    const halfWidth = segment.width / 2;
    const extentX = Math.abs(Math.cos(segment.rotationY)) * halfLength + halfWidth;
    const extentZ = Math.abs(Math.sin(segment.rotationY)) * halfLength + halfWidth;
    minX = Math.min(minX, segment.x - extentX);
    maxX = Math.max(maxX, segment.x + extentX);
    minZ = Math.min(minZ, segment.z - extentZ);
    maxZ = Math.max(maxZ, segment.z + extentZ);
  }
  return {
    width: maxX - minX,
    depth: maxZ - minZ,
    elevation: 0.18,
    centerX: (minX + maxX) / 2,
    centerZ: (minZ + maxZ) / 2,
  };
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
