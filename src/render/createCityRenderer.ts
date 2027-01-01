import {
  Container3D,
  CubeGeometry,
  DirectionalLight,
  Material3D,
  Mesh3D,
  SphereGeometry,
  View3D,
} from '@pixi/3d';
import type { Pointer3DEvent } from '@pixi/3d';
import { Application } from 'pixi.js';
import type { FeatureDef } from '@forge-ecs/core';
import { cameraPositionForTarget, screenPanOffset } from './camera-pan';
import { MAX_CAMERA_DISTANCE, pinchZoomDistance, wheelZoomDistance } from './camera-zoom';
import { segmentWorldTransform } from './segment-transform';
import { createCityModelResources } from './prefabs';
import { createCityPresentationFeature } from '../features/presentation/city-presentation-feature';
import type {
  CityPresentationSelection,
  CityStaticPresentationReadiness,
} from '../features/presentation/city-presentation-feature';
import { vehicleLocalToWorld, vehicleScale } from './vehicle-layout';
import { CityStaticSelectionSilhouettePass } from './static-selection-silhouette';
import type { CityMap, CityRenderFrame, RenderEntityKind, RenderPose } from '../shared/contracts';
import type { CityPresentationKind } from '../features/presentation/components/city-presentation-view';
import type { FrameProfileSnapshot } from './frame-profile';

const SELECTION_COLOR = 0x7bc7ad;

export interface SceneSelection {
  readonly kind: CityPresentationKind;
  readonly id: number;
  readonly components?: readonly string[];
}

export interface SceneMeshStats {
  readonly sceneMeshes: number;
  readonly visibleMeshes: number;
}

export interface CityRenderer {
  beginMapStage(map: CityMap, generationId: number): CityPresentationStage;
  render(frame: CityRenderFrame, selection?: SceneSelection): void;
  updateProfile(snapshot: FrameProfileSnapshot): void;
  getSceneMeshStats(): SceneMeshStats;
  setEntityPickHandler(handler: (selection: SceneSelection | undefined) => void): void;
  fitCity(): void;
  streetView(): void;
  destroy(): void;
}

/** Hidden map root that can be built incrementally before activation. */
export interface CityPresentationStage {
  readonly generationId: number;
  readonly presentationFeature: FeatureDef;
  getReadiness(): CityStaticPresentationReadiness;
  activate(): void;
  dispose(): void;
}

interface RendererPresentationStage extends CityPresentationStage {
  readonly root: Container3D;
}

/** Creates the 3D city scene and its touch-friendly orbit camera. */
export async function createCityRenderer(
  host: HTMLElement,
  options: { readonly profile?: boolean } = {},
): Promise<CityRenderer> {
  const profileEnabled = options.profile === true;
  const app = new Application();
  await app.init({
    preference: 'webgpu',
    background: '#aabac2',
    antialias: true,
    resolution: Math.min(globalThis.devicePixelRatio || 1, 2),
    autoDensity: true,
    resizeTo: host,
    autoStart: false,
  });
  const BOX = new CubeGeometry();
  const TREE_CROWN = new SphereGeometry({ radius: 1, widthSegments: 8, heightSegments: 6 });
  const rendererName = app.renderer.name.toLowerCase();
  let shadowsEnabled = rendererName.includes('webgpu');
  host.appendChild(app.canvas);
  const fpsBadge = document.createElement('div');
  fpsBadge.className = 'render-fps';
  fpsBadge.classList.toggle('render-profile', profileEnabled);
  fpsBadge.textContent = 'Render FPS —';
  host.appendChild(fpsBadge);

  const selectionSilhouettePass = new CityStaticSelectionSilhouettePass(app.renderer.resolution);
  const view = new View3D({
    autoResize: true,
    passes: [selectionSilhouettePass],
    shadowQuality: window.matchMedia('(max-width: 720px)').matches ? 'low' : 'medium',
    shadowFilter: 'pcf',
    environment: {
      skyColor: 0xd7e3d8,
      groundColor: 0x728173,
    },
  });
  app.stage.addChild(view);

  const light = new DirectionalLight({
    intensity: 2.5,
    castShadow: shadowsEnabled,
    shadow: { cascades: 2, maxDistance: 72 },
  });
  light.position.set(-7, 12, 8);
  light.lookAt({ x: 0, y: 0, z: 0 });
  view.root.addChild(light);

  const materials = new Map<number, Material3D>();
  const presentationResources = createCityModelResources();
  const selectionMeshes: Mesh3D[] = [];
  const selectedPathMeshes: Mesh3D[] = [];
  const selectedPathJoinMeshes: Mesh3D[] = [];
  let yaw = 0;
  let pitch = 0.38;
  let distance = 22;
  let targetX = 0;
  let targetZ = 0;
  let targetY = 1.6;
  let currentView: 'street' | 'overview' = 'street';
  let cityMap: CityMap | undefined;
  let activeStage: RendererPresentationStage | undefined;
  const stages = new Set<RendererPresentationStage>();
  const selectionPermissionQueues = new Map<number, boolean[]>();
  let presentationSelection: SceneSelection | undefined;
  let destroyed = false;
  let entityPickHandler: (selection: SceneSelection | undefined) => void = () => undefined;
  let fpsWindowStartedAt = performance.now();
  let fpsWindowFrames = 0;
  let latestRenderFps = 0;

  const material = (color: number): Material3D => {
    let value = materials.get(color);
    if (!value) {
      value = new Material3D({ baseColor: color, roughness: 0.82 });
      materials.set(color, value);
    }
    return value;
  };

  for (let index = 0; index < 4; index += 1) {
    const mesh = new Mesh3D({
      geometry: BOX,
      material: material(SELECTION_COLOR),
      castShadow: false,
    });
    mesh.visible = false;
    view.root.addChild(mesh);
    selectionMeshes.push(mesh);
  }

  const ensureSelectedPathCapacity = (pointCount: number): void => {
    while (selectedPathMeshes.length < pointCount - 1) {
      const mesh = new Mesh3D({
        geometry: BOX,
        material: material(SELECTION_COLOR),
        castShadow: false,
      });
      mesh.visible = false;
      view.root.addChild(mesh);
      selectedPathMeshes.push(mesh);
    }
    while (selectedPathJoinMeshes.length < pointCount) {
      const mesh = new Mesh3D({
        geometry: TREE_CROWN,
        material: material(SELECTION_COLOR),
        castShadow: false,
      });
      mesh.visible = false;
      view.root.addChild(mesh);
      selectedPathJoinMeshes.push(mesh);
    }
  };

  const updateSelectionMarker = (
    kind: Exclude<RenderEntityKind, 'stop'>,
    pose: RenderPose,
  ): void => {
    const length = kind === 'bus' ? 2.2 : kind === 'car' ? 1.65 * vehicleScale('car') : 0.55;
    const width = kind === 'bus' ? 0.98 : kind === 'car' ? 0.82 * vehicleScale('car') : 0.45;
    const halfLength = length / 2;
    const halfWidth = width / 2;
    const localParts = [
      { x: 0, y: 0.05, z: -halfWidth, scale: { x: length, y: 0.035, z: 0.045 } },
      { x: 0, y: 0.05, z: halfWidth, scale: { x: length, y: 0.035, z: 0.045 } },
      { x: -halfLength, y: 0.05, z: 0, scale: { x: 0.045, y: 0.035, z: width } },
      { x: halfLength, y: 0.05, z: 0, scale: { x: 0.045, y: 0.035, z: width } },
    ];
    for (let index = 0; index < selectionMeshes.length; index += 1) {
      const mesh = selectionMeshes[index];
      const local = localParts[index];
      if (!mesh || !local) {
        continue;
      }
      const world = vehicleLocalToWorld(pose, local);
      mesh.position.set(world.x, world.y, world.z);
      mesh.scale.set(local.scale.x, local.scale.y, local.scale.z);
      mesh.rotation.y = pose.rotationY;
      mesh.visible = true;
    }
  };

  const updateSelection = (frame: CityRenderFrame): void => {
    for (const mesh of selectionMeshes) {
      mesh.visible = false;
    }
    const debug = frame.selectedDebug;
    if (!debug || !debug.visible) {
      return;
    }
    updateSelectionMarker(debug.kind, interpolate(debug, frame.alpha));
  };

  const updateCamera = (): void => {
    const position = cameraPositionForTarget(
      { x: targetX, y: targetY, z: targetZ },
      { yaw, pitch, distance },
    );
    view.camera.position.set(position.x, position.y, position.z);
    view.camera.lookAt({ x: targetX, y: targetY, z: targetZ });
  };

  const pointers = new Map<number, { x: number; y: number }>();
  // The shared tracker handles movement and cancellation. City keeps its primary-button and Shift-pan rule here.
  const selectionPointerStarts = new Map<
    number,
    {
      readonly x: number;
      readonly y: number;
      readonly target: Container3D | null;
      readonly selectable: boolean;
      moved: boolean;
      multiple: boolean;
      apiSuppressed: boolean;
      readonly generationId: number | undefined;
    }
  >();
  let pinchDistance: number | undefined;
  let gestureMidpoint: { x: number; y: number } | undefined;
  let pointerGesture: 'pan' | 'orbit' | 'pinch' | undefined;
  const pointerMidpoint = (): { x: number; y: number } => {
    const positions = [...pointers.values()];
    const first = positions[0] ?? { x: 0, y: 0 };
    const second = positions[1] ?? first;
    return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
  };
  const panByPixels = (deltaX: number, deltaY: number): void => {
    const rect = app.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const offset = screenPanOffset(
      {
        yaw,
        pitch,
        distance,
        fovDegrees: view.camera.fov ?? 48,
      },
      deltaX,
      deltaY,
      rect.width,
      rect.height,
    );
    if (offset) {
      targetX += offset.x;
      targetY += offset.y;
      targetZ += offset.z;
      updateCamera();
    }
  };
  const pointerDown = (event: PointerEvent): void => {
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    app.canvas.setPointerCapture(event.pointerId);
    if (pointers.size === 2) {
      pointerGesture = 'pinch';
      pinchDistance = pointerGap(pointers);
      gestureMidpoint = pointerMidpoint();
    } else {
      pointerGesture = event.button === 2 || event.shiftKey ? 'pan' : 'orbit';
      if (pointerGesture === 'pan') {
        gestureMidpoint = { x: event.clientX, y: event.clientY };
      }
    }
  };
  const pointerMove = (event: PointerEvent): void => {
    const previous = pointers.get(event.pointerId);
    if (!previous) {
      return;
    }
    const current = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, current);
    if (pointers.size >= 2) {
      pointerGesture = 'pinch';
      const nextGap = pointerGap(pointers);
      if (pinchDistance !== undefined) {
        distance = pinchZoomDistance(distance, pinchDistance, nextGap);
      }
      const nextMidpoint = pointerMidpoint();
      if (gestureMidpoint) {
        panByPixels(nextMidpoint.x - gestureMidpoint.x, nextMidpoint.y - gestureMidpoint.y);
      }
      gestureMidpoint = nextMidpoint;
      pinchDistance = nextGap;
      return;
    }
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;
    if (pointerGesture === 'pan') {
      panByPixels(dx, dy);
    } else if (pointerGesture === 'orbit') {
      yaw -= dx * 0.008;
      pitch = clamp(pitch - dy * 0.006, 0.28, 1.35);
    }
  };
  const pointerUp = (event: PointerEvent): void => {
    pointers.delete(event.pointerId);
    selectionPointerStarts.delete(event.pointerId);
    pinchDistance = undefined;
    gestureMidpoint = undefined;
    pointerGesture = undefined;
  };
  const viewPointerDown = (event: Pointer3DEvent): void => {
    const multiple = selectionPointerStarts.size > 0;
    const sameTarget =
      event.target3D !== null &&
      [...selectionPointerStarts.values()].some((gesture) => gesture.target === event.target3D);
    if (multiple) {
      for (const gesture of selectionPointerStarts.values()) {
        gesture.multiple = true;
        if (sameTarget && gesture.target === event.target3D) {
          gesture.apiSuppressed = true;
        }
      }
    }
    selectionPointerStarts.set(event.pointerId, {
      x: event.global.x,
      y: event.global.y,
      target: event.target3D,
      selectable: event.button === 0 && !event.shiftKey && !multiple,
      moved: false,
      multiple,
      apiSuppressed: sameTarget,
      generationId: activeStage?.generationId,
    });
  };
  const viewPointerMove = (event: Pointer3DEvent): void => {
    const gesture = selectionPointerStarts.get(event.pointerId);
    if (gesture && Math.hypot(event.global.x - gesture.x, event.global.y - gesture.y) > 5) {
      gesture.moved = true;
    }
  };
  const viewPointerUp = (event: Pointer3DEvent): void => {
    const gesture = selectionPointerStarts.get(event.pointerId);
    if (!gesture) {
      return;
    }
    if (
      (!gesture.selectable || gesture.multiple) &&
      !gesture.apiSuppressed &&
      !gesture.moved &&
      gesture.target !== null &&
      event.target3D === gesture.target &&
      Math.hypot(event.global.x - gesture.x, event.global.y - gesture.y) <= 5 &&
      gesture.generationId !== undefined
    ) {
      selectionPermissionQueues.get(gesture.generationId)?.push(false);
    }
    selectionPointerStarts.delete(event.pointerId);
  };
  const viewPointerCancel = (event: Pointer3DEvent): void => {
    selectionPointerStarts.delete(event.pointerId);
  };
  view.on('pointerdown', viewPointerDown);
  view.on('pointermove', viewPointerMove);
  view.on('pointerup', viewPointerUp);
  view.on('pointerupoutside', viewPointerCancel);
  view.on('pointercancel', viewPointerCancel);
  const wheel = (event: WheelEvent): void => {
    distance = wheelZoomDistance(distance, event.deltaY);
    event.preventDefault();
  };
  const contextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };
  app.canvas.style.touchAction = 'none';
  app.canvas.addEventListener('pointerdown', pointerDown);
  app.canvas.addEventListener('pointermove', pointerMove);
  app.canvas.addEventListener('pointerup', pointerUp);
  app.canvas.addEventListener('pointercancel', pointerUp);
  app.canvas.addEventListener('wheel', wheel, { passive: false });
  app.canvas.addEventListener('contextmenu', contextMenu);

  const fitCity = (): void => {
    currentView = 'overview';
    yaw = Math.PI / 4;
    pitch = 0.82;
    targetY = 0;
    const bounds = cityMap?.bounds;
    const halfWidth = bounds ? (bounds.maxX - bounds.minX) / 2 + 2 : 20;
    const halfDepth = bounds ? (bounds.maxY - bounds.minY) / 2 + 2 : 20;
    targetX = bounds ? (bounds.minX + bounds.maxX) / 2 : 0;
    targetZ = bounds ? (bounds.minY + bounds.maxY) / 2 : 0;
    const aspectRatio = Math.max(0.35, host.clientWidth / Math.max(1, host.clientHeight));
    const halfFov = ((view.camera.fov ?? 48) * Math.PI) / 360;
    const horizontalExtent =
      halfWidth * Math.abs(Math.cos(yaw)) + halfDepth * Math.abs(Math.sin(yaw));
    const depthExtent = halfWidth * Math.abs(Math.sin(yaw)) + halfDepth * Math.abs(Math.cos(yaw));
    const verticalExtent = depthExtent * Math.sin(pitch) + 10 * Math.cos(pitch);
    distance = clamp(
      Math.max(
        horizontalExtent / (Math.tan(halfFov) * aspectRatio),
        verticalExtent / Math.tan(halfFov),
      ) * 1.18,
      24,
      MAX_CAMERA_DISTANCE,
    );
  };

  const streetView = (): void => {
    currentView = 'street';
    yaw = 0;
    pitch = 0.22;
    distance = 24;
    targetX = 0;
    targetZ = 0;
    targetY = 1.4;
  };

  streetView();

  return {
    beginMapStage(map, generationId) {
      const root = new Container3D();
      root.visible = false;
      view.root.addChild(root);
      selectionPermissionQueues.set(generationId, []);
      const presentation = createCityPresentationFeature({
        generationId,
        map,
        parent: root,
        renderer: app.renderer,
        view,
        resources: presentationResources,
        consumeSelectionGesturePermission() {
          return selectionPermissionQueues.get(generationId)?.shift() ?? true;
        },
        onSelection(selection) {
          entityPickHandler(
            selection
              ? {
                  kind: selection.kind,
                  id: selection.id,
                  ...(selection.components ? { components: selection.components } : {}),
                }
              : undefined,
          );
        },
        getSeed: () => map.seed ?? 0,
        getSelection: (): CityPresentationSelection | undefined => {
          const current = presentationSelection;
          return current ? { kind: current.kind, id: current.id } : undefined;
        },
      });
      let disposed = false;
      const stage: RendererPresentationStage = {
        root,
        generationId,
        presentationFeature: presentation.feature,
        getReadiness: () =>
          disposed
            ? {
                generationId,
                status: 'disposed',
                totalRoots: 0,
                readyRoots: 0,
                pendingRoots: 0,
              }
            : presentation.getStaticReadiness(),
        activate() {
          if (disposed) {
            throw new Error('Cannot activate a disposed City presentation stage.');
          }
          if (presentation.getStaticReadiness().status !== 'ready') {
            throw new Error(
              'Cannot activate a City presentation stage before static roots are ready.',
            );
          }
          if (activeStage && activeStage !== stage) {
            activeStage.root.visible = false;
          }
          activeStage = stage;
          cityMap = map;
          root.visible = true;
        },
        dispose() {
          if (disposed) {
            return;
          }
          disposed = true;
          if (activeStage === stage) {
            activeStage = undefined;
            cityMap = undefined;
          }
          stages.delete(stage);
          selectionPermissionQueues.delete(generationId);
          presentation.dispose();
          root.destroy({ children: true, geometry: false, material: false });
        },
      };
      stages.add(stage);
      return stage;
    },
    render(frame, selection) {
      presentationSelection = selection;
      const staticSelection =
        selection !== undefined &&
        selection.kind !== 'resident' &&
        selection.kind !== 'car' &&
        selection.kind !== 'bus' &&
        selection.kind !== 'stop';
      if (selectionSilhouettePass.enabled !== staticSelection) {
        selectionSilhouettePass.enabled = staticSelection;
      }
      const mapChanged = cityMap !== frame.map;
      cityMap = frame.map;
      if (currentView === 'overview' && mapChanged) {
        fitCity();
      }
      updateSelection(frame);
      updateSelectedPath(frame);
      updateCamera();
      try {
        app.render();
        updateFrameRate();
      } catch {
        if (!shadowsEnabled) {
          throw new Error('Pixi 3D rendering failed with shadows disabled.');
        }
        shadowsEnabled = false;
        light.castShadow = false;
        app.render();
        updateFrameRate();
      }
    },
    updateProfile(snapshot) {
      if (!profileEnabled) {
        return;
      }
      const shortMetric = (metric: FrameProfileSnapshot['rafDeltaMs']): string =>
        `${metric.averageMs.toFixed(1)}/${metric.p95Ms.toFixed(1)}/${metric.maxMs.toFixed(1)}`;
      const shortStages = (stat: 'averageMs' | 'p95Ms'): string =>
        [
          snapshot.updateMs[stat],
          snapshot.simulationMs[stat],
          snapshot.readFrameMs[stat],
          snapshot.renderMs[stat],
          snapshot.uiMs[stat],
        ]
          .map((value) => value.toFixed(1))
          .join('/');
      fpsBadge.textContent = [
        `Render ${latestRenderFps} FPS · ${rendererName} · GPU time unavailable`,
        `RAF avg/p95/max ${shortMetric(snapshot.rafDeltaMs)} ms · ${snapshot.visibility} · ${snapshot.simulationRunning ? 'sim on' : 'sim paused'}`,
        `CPU avg U/S/Read/Render/UI ${shortStages('averageMs')} ms`,
        `CPU p95 U/S/Read/Render/UI ${shortStages('p95Ms')} ms`,
      ].join('\n');
    },
    getSceneMeshStats() {
      let sceneMeshes = 0;
      let visibleMeshes = 0;
      const visit = (node: unknown, parentVisible: boolean): void => {
        if (!(node instanceof Container3D)) {
          return;
        }
        const effectiveVisible = parentVisible && node.visible;
        if (node instanceof Mesh3D) {
          sceneMeshes += 1;
          if (effectiveVisible) {
            visibleMeshes += 1;
          }
        }
        for (const child of node.children) {
          visit(child, effectiveVisible);
        }
      };
      visit(view.root, true);
      return { sceneMeshes, visibleMeshes };
    },
    setEntityPickHandler(handler) {
      entityPickHandler = handler;
    },
    fitCity,
    streetView,
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      fpsBadge.remove();
      app.canvas.removeEventListener('pointerdown', pointerDown);
      app.canvas.removeEventListener('pointermove', pointerMove);
      app.canvas.removeEventListener('pointerup', pointerUp);
      app.canvas.removeEventListener('pointercancel', pointerUp);
      app.canvas.removeEventListener('wheel', wheel);
      app.canvas.removeEventListener('contextmenu', contextMenu);
      view.off('pointerdown', viewPointerDown);
      view.off('pointermove', viewPointerMove);
      view.off('pointerup', viewPointerUp);
      view.off('pointerupoutside', viewPointerCancel);
      view.off('pointercancel', viewPointerCancel);
      for (const value of materials.values()) {
        value.destroy();
      }
      for (const stage of [...stages]) {
        stage.dispose();
      }
      selectionSilhouettePass.destroy();
      presentationResources.dispose();
      BOX.destroy();
      TREE_CROWN.destroy();
      app.destroy(true, { children: true });
    },
  };

  function updateFrameRate(): void {
    fpsWindowFrames += 1;
    const now = performance.now();
    const elapsed = now - fpsWindowStartedAt;
    if (elapsed < 300) {
      return;
    }
    const framesPerSecond = Math.round((fpsWindowFrames * 1000) / elapsed);
    if (profileEnabled) {
      latestRenderFps = framesPerSecond;
    } else {
      fpsBadge.textContent = `Render ${framesPerSecond} FPS`;
    }
    fpsWindowStartedAt = now;
    fpsWindowFrames = 0;
  }

  function updateSelectedPath(frame: CityRenderFrame): void {
    const debug = frame.selectedDebug;
    const points = debug?.visible === false ? [] : (debug?.remainingPoints ?? []);
    ensureSelectedPathCapacity(points.length);
    const ribbonWidth = 0.09;
    const joinDiameter = ribbonWidth * 1.15;
    for (let index = 0; index < selectedPathMeshes.length; index += 1) {
      const mesh = selectedPathMeshes[index];
      const start = points[index];
      const end = points[index + 1];
      if (!mesh || !start || !end) {
        if (mesh) {
          mesh.visible = false;
        }
        continue;
      }
      const segment = segmentWorldTransform({ x: start.x, z: start.y }, { x: end.x, z: end.y });
      mesh.position.set(segment.centerX, 0.205, segment.centerZ);
      mesh.scale.set(segment.length + ribbonWidth, 0.035, ribbonWidth);
      mesh.rotation.y = segment.rotationY;
      mesh.visible = segment.length > 0.01;
    }
    for (let index = 0; index < selectedPathJoinMeshes.length; index += 1) {
      const mesh = selectedPathJoinMeshes[index];
      const point = points[index];
      if (!mesh || !point || points.length < 2) {
        if (mesh) {
          mesh.visible = false;
        }
        continue;
      }
      mesh.position.set(point.x, 0.205, point.y);
      mesh.scale.set(joinDiameter, 0.035, joinDiameter);
      mesh.visible = true;
    }
  }
}

/** Interpolates an entity pose between simulation ticks. */
function interpolate(
  entity: { readonly previous: RenderPose; readonly current: RenderPose },
  alpha: number,
): RenderPose {
  return {
    x: entity.previous.x + (entity.current.x - entity.previous.x) * alpha,
    z: entity.previous.z + (entity.current.z - entity.previous.z) * alpha,
    rotationY: interpolateAngle(entity.previous.rotationY, entity.current.rotationY, alpha),
  };
}

/** Interpolates an angle along the shortest arc. */
function interpolateAngle(from: number, to: number, alpha: number): number {
  const fullTurn = Math.PI * 2;
  const difference = ((((to - from + Math.PI) % fullTurn) + fullTurn) % fullTurn) - Math.PI;
  return from + difference * alpha;
}

/** Measures the distance between the first two active touch pointers. */
function pointerGap(pointers: Map<number, { x: number; y: number }>): number {
  const [first, second] = [...pointers.values()];
  return first && second ? Math.hypot(second.x - first.x, second.y - first.y) : 1;
}

/** Keeps a scalar inside the supplied bounds. */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
