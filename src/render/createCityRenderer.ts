import {
  Container3D,
  CubeGeometry,
  DirectionalLight,
  Material3D,
  Mesh3D,
  SphereGeometry,
  View3D,
} from '@pixi/3d';
import { Application } from 'pixi.js';
import type { FeatureDef } from '@forge-ecs/core';
import { cameraPositionForTarget, screenPanOffset } from './camera-pan';
import { MAX_CAMERA_DISTANCE, pinchZoomDistance, wheelZoomDistance } from './camera-zoom';
import { STOP_SHELTER_LAYOUT } from './stop-layout';
import { segmentWorldTransform } from './segment-transform';
import { createCityModelResources } from './prefabs';
import { createCityPresentationFeature } from '../features/presentation/city-presentation-feature';
import type {
  CityPresentationSelection,
  CityStaticPresentationReadiness,
} from '../features/presentation/city-presentation-feature';
import {
  isTapWithinThreshold,
  pickEntityAtScreen,
  type PickableEntityKind,
} from './entity-picking';
import { vehicleLocalToWorld, vehicleScale } from './vehicle-layout';
import type {
  CityMap,
  CityRenderFrame,
  RenderEntityKind,
  RenderEntityRecord,
} from '../shared/contracts';

const SELECTION_COLOR = 0x7bc7ad;

const BOX = new CubeGeometry();
const TREE_CROWN = new SphereGeometry({ radius: 1, widthSegments: 8, heightSegments: 6 });

export interface SceneSelection {
  readonly kind: RenderEntityKind;
  readonly id: number;
}

export interface SceneMeshStats {
  readonly sceneMeshes: number;
  readonly visibleMeshes: number;
}

export interface CityRenderer {
  beginMapStage(map: CityMap, generationId: number): CityPresentationStage;
  render(frame: CityRenderFrame, selection?: SceneSelection): void;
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
export async function createCityRenderer(host: HTMLElement): Promise<CityRenderer> {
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
  const rendererName = app.renderer.name.toLowerCase();
  let shadowsEnabled = rendererName.includes('webgpu');
  host.appendChild(app.canvas);
  const fpsBadge = document.createElement('div');
  fpsBadge.className = 'render-fps';
  fpsBadge.textContent = 'Render FPS —';
  host.appendChild(fpsBadge);

  const view = new View3D({
    autoResize: true,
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
  let presentationSelection: SceneSelection | undefined;
  let destroyed = false;
  let latestFrame: CityRenderFrame | undefined;
  let entityPickHandler: (selection: SceneSelection | undefined) => void = () => undefined;
  let fpsWindowStartedAt = performance.now();
  let fpsWindowFrames = 0;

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

  const localToWorld = (
    centerX: number,
    centerZ: number,
    localX: number,
    localZ: number,
    rotationY: number,
  ): { x: number; z: number } => {
    const cosine = Math.cos(rotationY);
    const sine = Math.sin(rotationY);
    return {
      x: centerX + localX * cosine + localZ * sine,
      z: centerZ - localX * sine + localZ * cosine,
    };
  };

  const updateSelectionMarker = (
    entity: RenderEntityRecord,
    pose: RenderEntityRecord['current'],
  ): void => {
    const length =
      entity.kind === 'bus' ? 2.2 : entity.kind === 'car' ? 1.65 * vehicleScale('car') : 0.55;
    const width =
      entity.kind === 'bus' ? 0.98 : entity.kind === 'car' ? 0.82 * vehicleScale('car') : 0.45;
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

  const updateEntities = (
    frame: CityRenderFrame,
    selection?: { readonly kind: RenderEntityKind; readonly id: number },
  ): void => {
    for (const mesh of selectionMeshes) {
      mesh.visible = false;
    }
    for (const entity of frame.entities) {
      if (entity.visible === false) {
        continue;
      }
      const pose = interpolate(entity, frame.alpha);
      const isSelected =
        entity.selected || (selection?.kind === entity.kind && selection.id === entity.id);
      if (isSelected) {
        updateSelectionMarker(entity, pose);
      }
    }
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
  let pinchDistance: number | undefined;
  let gestureMidpoint: { x: number; y: number } | undefined;
  let pointerGesture: 'pan' | 'orbit' | 'pinch' | undefined;
  let clickStart: { pointerId: number; x: number; y: number } | undefined;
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
  const pickAtScreen = (clientX: number, clientY: number): SceneSelection | undefined => {
    const frame = latestFrame;
    if (!frame) {
      return undefined;
    }
    const rect = app.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return undefined;
    }
    const pickables = frame.entities
      .filter((entity) => entity.visible !== false)
      .map((entity) => {
        const pose = interpolate(entity, frame.alpha);
        const height = entity.kind === 'resident' ? 0.56 : entity.kind === 'bus' ? 0.72 : 0.42;
        return {
          id: entity.id,
          kind: entity.kind as PickableEntityKind,
          position: { x: pose.x, y: height, z: pose.z },
        };
      });
    for (const stop of frame.stops) {
      const sideX = stop.platformPosition.x - stop.position.x;
      const sideZ = stop.platformPosition.z - stop.position.z;
      const sideLength = Math.max(0.001, Math.hypot(sideX, sideZ));
      const rotationY = Math.atan2(sideX / sideLength, sideZ / sideLength);
      const shelter = localToWorld(
        stop.platformPosition.x,
        stop.platformPosition.z,
        0,
        STOP_SHELTER_LAYOUT.shelterOutwardOffset,
        rotationY,
      );
      pickables.push({
        id: stop.id,
        kind: 'stop',
        position: { x: shelter.x, y: STOP_SHELTER_LAYOUT.roofHeight / 2, z: shelter.z },
      });
    }
    const picked = pickEntityAtScreen(
      pickables,
      {
        yaw,
        pitch,
        distance,
        targetX,
        targetY,
        targetZ,
        fovDegrees: view.camera.fov ?? 48,
        viewportWidth: rect.width,
        viewportHeight: rect.height,
      },
      clientX - rect.left,
      clientY - rect.top,
    );
    return picked ? { kind: picked.kind, id: picked.id } : undefined;
  };
  const pointerDown = (event: PointerEvent): void => {
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    app.canvas.setPointerCapture(event.pointerId);
    if (pointers.size === 2) {
      clickStart = undefined;
      pointerGesture = 'pinch';
      pinchDistance = pointerGap(pointers);
      gestureMidpoint = pointerMidpoint();
    } else {
      pointerGesture = event.button === 2 || event.shiftKey ? 'pan' : 'orbit';
      clickStart =
        event.button === 0 && !event.shiftKey
          ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
          : undefined;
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
    if (clickStart && !isTapWithinThreshold(clickStart.x, clickStart.y, current.x, current.y)) {
      clickStart = undefined;
    }
    if (pointers.size >= 2) {
      clickStart = undefined;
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
    if (
      event.type === 'pointerup' &&
      clickStart?.pointerId === event.pointerId &&
      pointers.size === 1 &&
      isTapWithinThreshold(clickStart.x, clickStart.y, event.clientX, event.clientY)
    ) {
      entityPickHandler(pickAtScreen(event.clientX, event.clientY));
    }
    pointers.delete(event.pointerId);
    pinchDistance = undefined;
    gestureMidpoint = undefined;
    pointerGesture = undefined;
    clickStart = undefined;
  };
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
      const presentation = createCityPresentationFeature({
        generationId,
        parent: root,
        resources: presentationResources,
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
          presentation.dispose();
          root.destroy({ children: true, geometry: false, material: false });
        },
      };
      stages.add(stage);
      return stage;
    },
    render(frame, selection) {
      latestFrame = frame;
      presentationSelection = selection;
      const mapChanged = cityMap !== frame.map;
      cityMap = frame.map;
      if (currentView === 'overview' && mapChanged) {
        fitCity();
      }
      updateEntities(frame, selection);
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
      for (const value of materials.values()) {
        value.destroy();
      }
      for (const stage of [...stages]) {
        stage.dispose();
      }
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
    fpsBadge.textContent = `Render ${framesPerSecond} FPS`;
    fpsWindowStartedAt = now;
    fpsWindowFrames = 0;
  }

  function updateSelectedPath(frame: CityRenderFrame): void {
    const debug = frame.selectedDebug;
    const selected = debug
      ? frame.entities.find((entity) => entity.kind === debug.kind && entity.id === debug.id)
      : undefined;
    const points = selected?.visible === false ? [] : (debug?.remainingPoints ?? []);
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
function interpolate(entity: RenderEntityRecord, alpha: number): RenderEntityRecord['current'] {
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
