import {
  BatchedMesh3D,
  Container3D,
  CubeGeometry,
  CylinderGeometry,
  DirectionalLight,
  Matrix4,
  Material3D,
  Mesh3D,
  RenderPassBit,
  SphereGeometry,
  View3D,
} from '@pixi/3d';
import { Application } from 'pixi.js';

import { cameraPositionForTarget, screenPanOffset } from './camera-pan';
import { MAX_CAMERA_DISTANCE, pinchZoomDistance, wheelZoomDistance } from './camera-zoom';
import {
  crosswalkStripeCount,
  crosswalkStripeRotation,
  laneMarkLength,
  ROAD_MARKING_LAYOUT,
} from './road-markings';
import { STOP_SHELTER_LAYOUT } from './stop-layout';
import {
  outerSidewalkCornerSegments,
  roadJunctions,
  sidewalkEndpointTrims,
  uniqueRoadSegments,
} from './road-layout';
import { createParkLayout } from './park-layout';
import { pedestrianBodyScale, pedestrianClothingColor } from './pedestrian-layout';
import { segmentWorldTransform } from './segment-transform';
import { streetlightArmWorldPoint, streetlightLayout } from './streetlight-layout';
import {
  isTapWithinThreshold,
  pickEntityAtScreen,
  type PickableEntityKind,
} from './entity-picking';
import {
  carPaintColor,
  vehicleBoxParts,
  vehicleHeadlightAnchors,
  vehicleWheelAnchors,
  vehicleWheelScale,
  vehicleScale,
  vehicleLocalToWorld,
  type VehicleKind,
} from './vehicle-layout';
import type {
  CityMap,
  CityRenderFrame,
  RenderEntityKind,
  RenderEntityRecord,
} from '../shared/contracts';

const PALETTE = {
  asphalt: 0x303a39,
  sidewalk: 0x9b9e8e,
  grass: 0x69836d,
  cream: 0xe9dfc8,
  coral: 0xe27d61,
  blue: 0x6da6b6,
  yellow: 0xe6b95e,
  ink: 0x17211f,
  white: 0xf3efe4,
  line: 0x7bc7ad,
  glass: 0x9ec5c8,
  frame: 0xdad7c8,
  plant: 0x647f5b,
  plantLight: 0x84976a,
  soil: 0x7d9168,
  lamp: 0xf3d798,
  headlight: 0xfff0c1,
};

const BOX = new CubeGeometry();
const WHEEL = new CylinderGeometry({
  radiusTop: 0.5,
  radiusBottom: 0.5,
  height: 1,
  radialSegments: 10,
});
const TREE_CROWN = new SphereGeometry({ radius: 1, widthSegments: 8, heightSegments: 6 });

interface VehicleModelNodes {
  readonly root: Container3D;
  readonly paintedParts: readonly Mesh3D[];
  readonly wheels: readonly Mesh3D[];
  readonly headlights: readonly Mesh3D[];
}

export interface SceneSelection {
  readonly kind: RenderEntityKind;
  readonly id: number;
}

export interface SceneMeshStats {
  readonly sceneMeshes: number;
  readonly visibleMeshes: number;
}

export interface CityRenderer {
  render(frame: CityRenderFrame, selection?: SceneSelection): void;
  getSceneMeshStats(): SceneMeshStats;
  setEntityPickHandler(handler: (selection: SceneSelection | undefined) => void): void;
  fitCity(): void;
  streetView(): void;
  destroy(): void;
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
  const meshes = new Map<string, Mesh3D>();
  const crownMeshes = new Map<string, Mesh3D>();
  const entityMeshes = new Map<number, Mesh3D>();
  const entityDetails = new Map<number, Mesh3D[]>();
  const vehicleModels = new Map<number, VehicleModelNodes>();
  const selectionMeshes: Mesh3D[] = [];
  const selectedPathMeshes: Mesh3D[] = [];
  const selectedPathJoinMeshes: Mesh3D[] = [];
  const windowTransforms: Array<{
    position: { x: number; y: number; z: number };
    scale: { x: number; y: number; z: number };
    rotationY: number;
  }> = [];
  let windowBatch: BatchedMesh3D | undefined;
  let yaw = 0;
  let pitch = 0.38;
  let distance = 22;
  let targetX = 0;
  let targetZ = 0;
  let targetY = 1.6;
  let currentView: 'street' | 'overview' = 'street';
  let cityMap: CityMap | undefined;
  let activeMapMeshKeys: Set<string> | undefined;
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
    const mesh = new Mesh3D({ geometry: BOX, material: material(PALETTE.line), castShadow: false });
    mesh.visible = false;
    view.root.addChild(mesh);
    selectionMeshes.push(mesh);
  }

  const ensureSelectedPathCapacity = (pointCount: number): void => {
    while (selectedPathMeshes.length < pointCount - 1) {
      const mesh = new Mesh3D({
        geometry: BOX,
        material: material(PALETTE.line),
        castShadow: false,
      });
      mesh.visible = false;
      view.root.addChild(mesh);
      selectedPathMeshes.push(mesh);
    }
    while (selectedPathJoinMeshes.length < pointCount) {
      const mesh = new Mesh3D({
        geometry: TREE_CROWN,
        material: material(PALETTE.line),
        castShadow: false,
      });
      mesh.visible = false;
      view.root.addChild(mesh);
      selectedPathJoinMeshes.push(mesh);
    }
  };

  const addBox = (
    key: string,
    color: number,
    position: { x: number; y: number; z: number },
    scale: { x: number; y: number; z: number },
    rotationY = 0,
    castsShadow = false,
  ): Mesh3D => {
    activeMapMeshKeys?.add(key);
    let mesh = meshes.get(key);
    if (!mesh) {
      mesh = new Mesh3D({
        geometry: BOX,
        material: material(color),
        castShadow: castsShadow,
        receiveShadow: castsShadow,
      });
      meshes.set(key, mesh);
      view.root.addChild(mesh);
    }
    mesh.position.set(position.x, position.y, position.z);
    mesh.scale.set(scale.x, scale.y, scale.z);
    mesh.rotation.y = rotationY;
    return mesh;
  };

  const addCrown = (
    key: string,
    color: number,
    position: { x: number; y: number; z: number },
    scale: { x: number; y: number; z: number },
  ): Mesh3D => {
    activeMapMeshKeys?.add(key);
    let mesh = crownMeshes.get(key);
    if (!mesh) {
      mesh = new Mesh3D({
        geometry: TREE_CROWN,
        material: material(color),
        castShadow: true,
        receiveShadow: true,
      });
      crownMeshes.set(key, mesh);
      view.root.addChild(mesh);
    }
    mesh.position.set(position.x, position.y, position.z);
    mesh.scale.set(scale.x, scale.y, scale.z);
    return mesh;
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

  const addLocalBox = (
    key: string,
    color: number,
    centerX: number,
    centerZ: number,
    localX: number,
    y: number,
    localZ: number,
    scale: { x: number; y: number; z: number },
    rotationY: number,
    castsShadow = false,
  ): Mesh3D => {
    const position = localToWorld(centerX, centerZ, localX, localZ, rotationY);
    return addBox(key, color, { x: position.x, y, z: position.z }, scale, rotationY, castsShadow);
  };

  const queueWindow = (
    centerX: number,
    centerZ: number,
    localX: number,
    y: number,
    localZ: number,
    scale: { x: number; y: number; z: number },
    rotationY: number,
  ): void => {
    const position = localToWorld(centerX, centerZ, localX, localZ, rotationY);
    windowTransforms.push({ position: { x: position.x, y, z: position.z }, scale, rotationY });
  };

  const addBuildingVolume = (
    key: string,
    centerX: number,
    centerZ: number,
    width: number,
    depth: number,
    height: number,
    rotationY: number,
    wallColor: number,
  ): void => {
    addLocalBox(
      `${key}-plinth`,
      PALETTE.frame,
      centerX,
      centerZ,
      0,
      0.19,
      0,
      { x: width + 0.14, y: 0.3, z: depth + 0.14 },
      rotationY,
      true,
    );
    addLocalBox(
      `${key}-body`,
      wallColor,
      centerX,
      centerZ,
      0,
      0.32 + height / 2,
      0,
      { x: width, y: height, z: depth },
      rotationY,
      true,
    );
    addLocalBox(
      `${key}-roof`,
      PALETTE.ink,
      centerX,
      centerZ,
      0,
      height + 0.36,
      0,
      { x: width + 0.08, y: 0.08, z: depth + 0.08 },
      rotationY,
      true,
    );

    const floorCount = Math.max(1, Math.floor((height - 0.35) / 0.78));
    const columns = Math.max(1, Math.min(3, Math.floor(width / 0.78)));
    for (let floor = 0; floor < floorCount; floor += 1) {
      const y = 0.58 + floor * 0.78;
      for (let column = 0; column < columns; column += 1) {
        const x = -width / 2 + ((column + 1) * width) / (columns + 1);
        const z = -depth / 2 + ((column + 1) * depth) / (columns + 1);
        queueWindow(
          centerX,
          centerZ,
          x,
          y,
          depth / 2 + 0.035,
          { x: 0.3, y: 0.4, z: 0.07 },
          rotationY,
        );
        queueWindow(
          centerX,
          centerZ,
          x,
          y,
          -depth / 2 - 0.035,
          { x: 0.3, y: 0.4, z: 0.07 },
          rotationY,
        );
        queueWindow(
          centerX,
          centerZ,
          width / 2 + 0.035,
          y,
          z,
          { x: 0.07, y: 0.4, z: 0.3 },
          rotationY,
        );
        queueWindow(
          centerX,
          centerZ,
          -width / 2 - 0.035,
          y,
          z,
          { x: 0.07, y: 0.4, z: 0.3 },
          rotationY,
        );
      }
    }
  };

  const addTree = (key: string, x: number, z: number, size = 1): void => {
    addBox(
      `${key}-trunk`,
      PALETTE.coral,
      { x, y: 0.68 * size, z },
      { x: 0.22 * size, y: 1.36 * size, z: 0.22 * size },
      0,
      true,
    );
    addCrown(
      `${key}-crown`,
      PALETTE.plant,
      { x, y: 1.72 * size, z },
      { x: 0.78 * size, y: 0.92 * size, z: 0.78 * size },
    );
    addCrown(
      `${key}-crown-light`,
      PALETTE.plantLight,
      { x: x + 0.2 * size, y: 1.94 * size, z: z - 0.08 * size },
      { x: 0.43 * size, y: 0.55 * size, z: 0.43 * size },
    );
  };

  const addStreetLamp = (key: string, x: number, z: number, rotationY = 0): void => {
    addBox(
      `${key}-pole`,
      PALETTE.ink,
      { x, y: 1.22, z },
      { x: 0.08, y: 2.44, z: 0.08 },
      rotationY,
      true,
    );
    const top = streetlightArmWorldPoint({ x, y: z }, rotationY);
    addBox(
      `${key}-arm`,
      PALETTE.ink,
      { x: top.x, y: 2.34, z: top.y },
      { x: 0.64, y: 0.07, z: 0.07 },
      rotationY,
      true,
    );
    addBox(
      `${key}-globe`,
      PALETTE.lamp,
      { x: top.x, y: 2.22, z: top.y },
      { x: 0.22, y: 0.15, z: 0.2 },
      rotationY,
    );
  };

  const renderMap = (map: CityMap): void => {
    if (cityMap === map) {
      return;
    }
    windowBatch?.parent?.removeChild(windowBatch);
    windowBatch?.destroy();
    windowBatch = undefined;
    windowTransforms.length = 0;
    cityMap = map;
    const activeKeys = new Set<string>();
    activeMapMeshKeys = activeKeys;
    const cityCenterX = (map.bounds.minX + map.bounds.maxX) / 2;
    const cityCenterZ = (map.bounds.minY + map.bounds.maxY) / 2;
    addBox(
      'ground',
      PALETTE.grass,
      { x: cityCenterX, y: -0.3, z: cityCenterZ },
      {
        x: map.bounds.maxX - map.bounds.minX + 8,
        y: 0.35,
        z: map.bounds.maxY - map.bounds.minY + 8,
      },
      0,
      true,
    );
    const nodeById = new Map(map.nodes.map((node) => [node.id, node]));
    const streetSegments = uniqueRoadSegments(map);

    for (const edge of streetSegments) {
      const start = nodeById.get(edge.from);
      const end = nodeById.get(edge.to);
      if (!start || !end) {
        continue;
      }

      const segment = segmentWorldTransform(
        { x: start.position.x, z: start.position.y },
        { x: end.position.x, z: end.position.y },
      );
      if (segment.length === 0) {
        continue;
      }
      const midX = segment.centerX;
      const midZ = segment.centerZ;
      const angle = segment.rotationY;
      const normalX = (end.position.y - start.position.y) / segment.length;
      const normalZ = -(end.position.x - start.position.x) / segment.length;
      const roadWidth = 2.6;
      const sidewalkOffset = 1.6;
      const sidewalkWidth = 0.5;
      const directionX = (end.position.x - start.position.x) / segment.length;
      const directionZ = (end.position.y - start.position.y) / segment.length;
      const leftTrims = sidewalkEndpointTrims(map, edge, sidewalkOffset, 1);
      const rightTrims = sidewalkEndpointTrims(map, edge, sidewalkOffset, -1);
      const sidewalkGeometry = (trims: { readonly from: number; readonly to: number }) => {
        const startX = start.position.x + directionX * trims.from;
        const startZ = start.position.y + directionZ * trims.from;
        const endX = end.position.x - directionX * trims.to;
        const endZ = end.position.y - directionZ * trims.to;
        return {
          x: (startX + endX) / 2,
          z: (startZ + endZ) / 2,
          length: Math.max(0.5, segment.length - trims.from - trims.to),
        };
      };
      const leftWalkway = sidewalkGeometry(leftTrims);
      const rightWalkway = sidewalkGeometry(rightTrims);

      addBox(
        `road-${edge.id}`,
        PALETTE.asphalt,
        { x: midX, y: -0.06, z: midZ },
        { x: segment.length, y: 0.12, z: roadWidth },
        angle,
        true,
      );
      addBox(
        `centerline-${edge.id}`,
        PALETTE.yellow,
        { x: midX, y: 0.025, z: midZ },
        { x: laneMarkLength(segment.length), y: 0.025, z: 0.08 },
        angle,
      );
      addBox(
        `walkway-left-${edge.id}`,
        PALETTE.sidewalk,
        {
          x: leftWalkway.x + normalX * sidewalkOffset,
          y: 0.02,
          z: leftWalkway.z + normalZ * sidewalkOffset,
        },
        { x: leftWalkway.length, y: 0.12, z: sidewalkWidth },
        angle,
        true,
      );
      addBox(
        `walkway-right-${edge.id}`,
        PALETTE.sidewalk,
        {
          x: rightWalkway.x - normalX * sidewalkOffset,
          y: 0.02,
          z: rightWalkway.z - normalZ * sidewalkOffset,
        },
        { x: rightWalkway.length, y: 0.12, z: sidewalkWidth },
        angle,
        true,
      );
    }

    for (const corner of outerSidewalkCornerSegments(map, 1.6, 0.5)) {
      addBox(
        `walkway-outer-corner-${corner.id}`,
        PALETTE.sidewalk,
        { x: corner.x, y: 0.02, z: corner.z },
        { x: corner.length, y: 0.12, z: 0.5 },
        corner.rotationY,
        true,
      );
    }

    for (const lamp of streetlightLayout(map)) {
      addStreetLamp(
        `street-lamp-${lamp.roadEdgeId}-${lamp.endpoint}`,
        lamp.position.x,
        lamp.position.y,
        lamp.rotationY,
      );
    }

    for (const junction of roadJunctions(map)) {
      addBox(
        `road-junction-${junction.node.id}`,
        PALETTE.asphalt,
        { x: junction.node.position.x, y: -0.06, z: junction.node.position.y },
        { x: 2.6, y: 0.12, z: 2.6 },
        0,
        true,
      );
    }
    const facadeColors = [PALETTE.cream, PALETTE.coral, PALETTE.blue, PALETTE.yellow];
    const mergedSourceIds = new Set(map.blocks.flatMap((block) => block.mergedFrom ?? []));
    for (const [index, block] of map.blocks.entries()) {
      if (!block.mergedFrom?.length && mergedSourceIds.has(block.id)) {
        continue;
      }
      const entranceIds = block.entranceNodeIds?.length
        ? block.entranceNodeIds
        : [block.entranceNodeId];
      const entrances = entranceIds
        .map((entranceId) => nodeById.get(entranceId))
        .filter((node) => node !== undefined);
      const entrance = entrances[0];
      const facadeColor = facadeColors[index % facadeColors.length] ?? PALETTE.cream;
      if (block.kind === 'park') {
        const park = createParkLayout(block.footprint.width, block.footprint.depth);
        addLocalBox(
          `park-lawn-${block.id}`,
          PALETTE.soil,
          block.center.x,
          block.center.y,
          0,
          0.08,
          0,
          {
            x: block.footprint.width - park.lawnInset * 2,
            y: 0.12,
            z: block.footprint.depth - park.lawnInset * 2,
          },
          block.rotationY,
        );
        for (const [pathIndex, path] of park.paths.entries()) {
          addLocalBox(
            `park-path-${block.id}-${pathIndex}`,
            PALETTE.sidewalk,
            block.center.x,
            block.center.y,
            path.centerX,
            0.17,
            path.centerZ,
            { x: path.width, y: 0.08, z: path.depth },
            block.rotationY,
          );
        }
        for (const [treeIndex, point] of park.trees.entries()) {
          const position = localToWorld(
            block.center.x,
            block.center.y,
            point.x,
            point.z,
            block.rotationY,
          );
          addTree(`park-tree-${block.id}-${treeIndex}`, position.x, position.z, 0.78);
        }
        for (const [benchIndex, bench] of park.benches.entries()) {
          const position = localToWorld(
            block.center.x,
            block.center.y,
            bench.x,
            bench.z,
            block.rotationY,
          );
          const rotationY = block.rotationY + bench.rotationY;
          const backPosition = localToWorld(position.x, position.z, 0, -0.17, rotationY);
          addBox(
            `park-bench-seat-${block.id}-${benchIndex}`,
            PALETTE.cream,
            { x: position.x, y: 0.58, z: position.z },
            { x: 1.05, y: 0.14, z: 0.32 },
            rotationY,
            true,
          );
          addBox(
            `park-bench-back-${block.id}-${benchIndex}`,
            PALETTE.coral,
            { x: backPosition.x, y: 0.83, z: backPosition.z },
            { x: 1.05, y: 0.42, z: 0.12 },
            rotationY,
            true,
          );
        }
      } else if (block.kind === 'work') {
        const towerHeight = 5.2 + ((index * 7) % 5) * 1.35;
        const towerPosition = localToWorld(
          block.center.x,
          block.center.y,
          index % 2 === 0 ? -0.45 : 0.4,
          index % 3 === 0 ? 0.35 : -0.25,
          block.rotationY,
        );
        addBuildingVolume(
          `office-tower-${block.id}`,
          towerPosition.x,
          towerPosition.z,
          1.95 + (index % 2) * 0.28,
          2.05,
          towerHeight,
          block.rotationY,
          facadeColor,
        );
        const annex = localToWorld(block.center.x, block.center.y, 1.12, 1.12, block.rotationY);
        addBuildingVolume(
          `office-annex-${block.id}`,
          annex.x,
          annex.z,
          1.25,
          1.25,
          2.1 + (index % 3) * 0.35,
          block.rotationY,
          PALETTE.blue,
        );
        addLocalBox(
          `office-entry-${block.id}`,
          PALETTE.ink,
          block.center.x,
          block.center.y,
          0,
          0.52,
          block.footprint.depth / 2 - 0.28,
          { x: 0.46, y: 1.04, z: 0.11 },
          block.rotationY,
        );
      } else {
        const houseALocal = { x: -0.78, z: -0.65 };
        const houseA = localToWorld(
          block.center.x,
          block.center.y,
          houseALocal.x,
          houseALocal.z,
          block.rotationY,
        );
        addBuildingVolume(
          `house-a-${block.id}`,
          houseA.x,
          houseA.z,
          1.72,
          1.72,
          2.3 + (index % 4) * 0.38,
          block.rotationY,
          facadeColor,
        );
        const houseB = localToWorld(block.center.x, block.center.y, 0.78, 0.65, block.rotationY);
        addBuildingVolume(
          `house-b-${block.id}`,
          houseB.x,
          houseB.z,
          1.42,
          1.42,
          1.8 + (index % 3) * 0.32,
          block.rotationY,
          PALETTE.cream,
        );
        if (index % 3 === 0) {
          const houseC = localToWorld(block.center.x, block.center.y, -0.72, 1.3, block.rotationY);
          addBuildingVolume(
            `house-c-${block.id}`,
            houseC.x,
            houseC.z,
            1.12,
            1.05,
            1.65 + (index % 2) * 0.28,
            block.rotationY,
            PALETTE.coral,
          );
        }
        if (entrance) {
          const cosine = Math.cos(block.rotationY);
          const sine = Math.sin(block.rotationY);
          const entranceDx = entrance.position.x - houseA.x;
          const entranceDz = entrance.position.y - houseA.z;
          const localEntranceX = entranceDx * cosine - entranceDz * sine;
          const localEntranceZ = entranceDx * sine + entranceDz * cosine;
          const localDoorX =
            Math.abs(localEntranceX) > Math.abs(localEntranceZ)
              ? houseALocal.x + Math.sign(localEntranceX) * 0.86
              : houseALocal.x + Math.max(-0.54, Math.min(0.54, localEntranceX));
          const localDoorZ =
            Math.abs(localEntranceX) > Math.abs(localEntranceZ)
              ? houseALocal.z + Math.max(-0.54, Math.min(0.54, localEntranceZ))
              : houseALocal.z + Math.sign(localEntranceZ) * 0.86;
          const doorPosition = localToWorld(
            block.center.x,
            block.center.y,
            localDoorX,
            localDoorZ,
            block.rotationY,
          );
          const doorRotation =
            block.rotationY +
            (Math.abs(localEntranceX) > Math.abs(localEntranceZ) ? Math.PI / 2 : 0);
          addBox(
            `door-${entrance.id}`,
            PALETTE.ink,
            { x: doorPosition.x, y: 0.42, z: doorPosition.z },
            { x: 0.32, y: 0.8, z: 0.12 },
            doorRotation,
          );
        }
      }
      for (const entrance of entrances) {
        const accessEdge = map.edges.find(
          (edge) => edge.mode === 'walk' && (edge.from === entrance.id || edge.to === entrance.id),
        );
        const neighborId = accessEdge?.from === entrance.id ? accessEdge.to : accessEdge?.from;
        const neighbor = neighborId ? nodeById.get(neighborId) : undefined;
        if (neighbor) {
          const accessSegment = segmentWorldTransform(
            { x: neighbor.position.x, z: neighbor.position.y },
            { x: entrance.position.x, z: entrance.position.y },
          );
          addBox(
            `entrance-path-${entrance.id}`,
            PALETTE.sidewalk,
            {
              x: accessSegment.centerX,
              y: 0.09,
              z: accessSegment.centerZ,
            },
            { x: accessSegment.length, y: 0.1, z: 0.48 },
            accessSegment.rotationY,
          );
          const interiorSegment = segmentWorldTransform(
            { x: entrance.position.x, z: entrance.position.y },
            { x: block.center.x, z: block.center.y },
          );
          addBox(
            `block-path-${block.id}-${entrance.id}`,
            PALETTE.sidewalk,
            {
              x: interiorSegment.centerX,
              y: 0.12,
              z: interiorSegment.centerZ,
            },
            { x: interiorSegment.length, y: 0.08, z: 0.42 },
            interiorSegment.rotationY,
          );
          if (block.kind === 'park') {
            addCrown(
              `park-entrance-marker-${entrance.id}`,
              PALETTE.lamp,
              { x: entrance.position.x, y: 0.145, z: entrance.position.y },
              { x: 0.16, y: 0.025, z: 0.16 },
            );
          }
        }
      }
    }

    for (const crosswalk of map.crosswalks) {
      const dx = crosswalk.to.x - crosswalk.from.x;
      const dz = crosswalk.to.y - crosswalk.from.y;
      const crossingLength = Math.hypot(dx, dz);
      if (crossingLength === 0) {
        continue;
      }
      const crossingX = dx / crossingLength;
      const crossingZ = dz / crossingLength;
      const stripeCount = crosswalkStripeCount(crossingLength);
      const stripeAngle = crosswalkStripeRotation(crosswalk.orientation);
      for (let stripe = 0; stripe < stripeCount; stripe += 1) {
        const distanceAlongCrossing = ((stripe + 1) * crossingLength) / (stripeCount + 1);
        addBox(
          `crossing-${crosswalk.id}-${stripe}`,
          PALETTE.white,
          {
            x: crosswalk.from.x + crossingX * distanceAlongCrossing,
            y: 0.04,
            z: crosswalk.from.y + crossingZ * distanceAlongCrossing,
          },
          {
            x: Math.min(ROAD_MARKING_LAYOUT.crosswalkStripeLength, crosswalk.width),
            y: 0.035,
            z: ROAD_MARKING_LAYOUT.crosswalkStripeThickness,
          },
          stripeAngle,
        );
      }
    }

    for (const stop of map.stops) {
      const sideX = stop.platformPosition.x - stop.position.x;
      const sideZ = stop.platformPosition.y - stop.position.y;
      const sideLength = Math.max(0.001, Math.hypot(sideX, sideZ));
      const platformNormalX = sideX / sideLength;
      const platformNormalZ = sideZ / sideLength;
      const platformRotation = Math.atan2(platformNormalX, platformNormalZ);
      const platformApron = localToWorld(
        stop.platformPosition.x,
        stop.platformPosition.y,
        0,
        STOP_SHELTER_LAYOUT.platformOutwardOffset,
        platformRotation,
      );
      addBox(
        `stop-platform-${stop.id}`,
        PALETTE.sidewalk,
        { x: platformApron.x, y: 0.095, z: platformApron.z },
        { x: STOP_SHELTER_LAYOUT.platformLength, y: 0.14, z: STOP_SHELTER_LAYOUT.platformDepth },
        platformRotation,
      );

      const shelterCenter = localToWorld(
        stop.platformPosition.x,
        stop.platformPosition.y,
        0,
        STOP_SHELTER_LAYOUT.shelterOutwardOffset,
        platformRotation,
      );
      addBox(
        `stop-shelter-roof-${stop.id}`,
        PALETTE.frame,
        { x: shelterCenter.x, y: STOP_SHELTER_LAYOUT.roofHeight, z: shelterCenter.z },
        {
          x: STOP_SHELTER_LAYOUT.shelterLength,
          y: 0.14,
          z: STOP_SHELTER_LAYOUT.shelterDepth,
        },
        platformRotation,
        true,
      );
      for (const localX of [-0.68, 0.68]) {
        for (const localZ of [-0.22, 0.22]) {
          const support = localToWorld(
            shelterCenter.x,
            shelterCenter.z,
            localX,
            localZ,
            platformRotation,
          );
          addBox(
            `stop-shelter-post-${stop.id}-${localX}-${localZ}`,
            PALETTE.ink,
            { x: support.x, y: 1.04, z: support.z },
            { x: 0.07, y: 2.08, z: 0.07 },
            platformRotation,
            true,
          );
        }
      }
      addLocalBox(
        `stop-shelter-back-${stop.id}`,
        PALETTE.glass,
        shelterCenter.x,
        shelterCenter.z,
        0,
        1.16,
        0.23,
        { x: 1.34, y: 1.72, z: 0.06 },
        platformRotation,
        true,
      );
      addLocalBox(
        `stop-shelter-side-${stop.id}`,
        PALETTE.frame,
        shelterCenter.x,
        shelterCenter.z,
        -0.65,
        1.04,
        0,
        { x: 0.08, y: 1.42, z: 0.46 },
        platformRotation,
        true,
      );
      addLocalBox(
        `stop-bench-seat-${stop.id}`,
        PALETTE.coral,
        shelterCenter.x,
        shelterCenter.z,
        0,
        0.62,
        0.12,
        { x: 0.92, y: 0.12, z: 0.18 },
        platformRotation,
        true,
      );
      addLocalBox(
        `stop-bench-back-${stop.id}`,
        PALETTE.ink,
        shelterCenter.x,
        shelterCenter.z,
        0,
        0.88,
        0.2,
        { x: 0.92, y: 0.42, z: 0.08 },
        platformRotation,
      );

      addBox(
        `stop-${stop.id}`,
        PALETTE.yellow,
        {
          x: stop.platformPosition.x + platformNormalX * 0.32,
          y: 0.55,
          z: stop.platformPosition.y + platformNormalZ * 0.32,
        },
        { x: 0.09, y: 1.9, z: 0.09 },
        platformRotation,
      );
      addBox(
        `stop-sign-${stop.id}`,
        PALETTE.ink,
        {
          x: stop.platformPosition.x + platformNormalX * 0.32,
          y: 1.85,
          z: stop.platformPosition.y + platformNormalZ * 0.32,
        },
        { x: 0.72, y: 0.42, z: 0.11 },
        platformRotation,
      );
      addBox(
        `stop-sign-route-${stop.id}`,
        PALETTE.yellow,
        {
          x: stop.platformPosition.x + platformNormalX * 0.4,
          y: 1.86,
          z: stop.platformPosition.y + platformNormalZ * 0.4,
        },
        { x: 0.48, y: 0.1, z: 0.05 },
        platformRotation,
      );
    }

    if (windowTransforms.length > 0) {
      windowBatch = new BatchedMesh3D({
        size: windowTransforms.length,
        label: 'City facade windows',
      });
      const glassMaterial = material(PALETTE.glass);
      for (const [index, window] of windowTransforms.entries()) {
        const transform = new Matrix4()
          .makeRotationY(window.rotationY)
          .scale(window.scale)
          .setPosition(window.position);
        windowBatch.setGeometryAt(index, BOX);
        windowBatch.setMaterialAt(index, glassMaterial);
        windowBatch.setMatrixAt(index, transform);
        windowBatch.items[index]!.receiveShadow = false;
        windowBatch.setPassesAt(index, RenderPassBit.OPAQUE);
        windowBatch.invalidate(index);
      }
      view.root.addChild(windowBatch);
      windowTransforms.length = 0;
    }
    for (const [key, mesh] of meshes) {
      mesh.visible = activeKeys.has(key);
    }
    for (const [key, mesh] of crownMeshes) {
      mesh.visible = activeKeys.has(key);
    }
    activeMapMeshKeys = undefined;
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

  const updateSelectedStopMarker = (frame: CityRenderFrame, selection?: SceneSelection): void => {
    if (selection?.kind !== 'stop') {
      return;
    }
    const stop = frame.stops.find((candidate) => candidate.id === selection.id);
    if (!stop) {
      return;
    }
    const sideX = stop.platformPosition.x - stop.position.x;
    const sideZ = stop.platformPosition.z - stop.position.z;
    const sideLength = Math.max(0.001, Math.hypot(sideX, sideZ));
    const normalX = sideX / sideLength;
    const normalZ = sideZ / sideLength;
    const rotationY = Math.atan2(normalX, normalZ);
    const center = localToWorld(
      stop.platformPosition.x,
      stop.platformPosition.z,
      0,
      STOP_SHELTER_LAYOUT.platformOutwardOffset,
      rotationY,
    );
    const margin = 0.12;
    const halfLength = STOP_SHELTER_LAYOUT.platformLength / 2 + margin;
    const halfDepth = STOP_SHELTER_LAYOUT.platformDepth / 2 + margin;
    const borderWidth = 0.055;
    const parts = [
      { x: 0, z: -halfDepth, scaleX: halfLength * 2, scaleZ: borderWidth },
      { x: 0, z: halfDepth, scaleX: halfLength * 2, scaleZ: borderWidth },
      { x: -halfLength, z: 0, scaleX: borderWidth, scaleZ: halfDepth * 2 },
      { x: halfLength, z: 0, scaleX: borderWidth, scaleZ: halfDepth * 2 },
    ];
    for (let index = 0; index < selectionMeshes.length; index += 1) {
      const mesh = selectionMeshes[index];
      const part = parts[index];
      if (!mesh || !part) {
        continue;
      }
      const position = localToWorld(center.x, center.z, part.x, part.z, rotationY);
      mesh.position.set(position.x, 0.185, position.z);
      mesh.scale.set(part.scaleX, 0.025, part.scaleZ);
      mesh.rotation.y = rotationY;
      mesh.visible = true;
    }
  };

  const updateEntities = (
    frame: CityRenderFrame,
    selection?: { readonly kind: RenderEntityKind; readonly id: number },
  ): void => {
    const liveIds = new Set<number>();
    for (const mesh of selectionMeshes) {
      mesh.visible = false;
    }
    for (const parts of entityDetails.values()) {
      for (const part of parts) {
        part.visible = false;
      }
    }
    for (const model of vehicleModels.values()) {
      model.root.visible = false;
    }
    for (const entity of frame.entities) {
      liveIds.add(entity.id);
      if (entity.visible === false) {
        continue;
      }
      const pose = interpolate(entity, frame.alpha);
      const isSelected =
        entity.selected || (selection?.kind === entity.kind && selection.id === entity.id);
      if (isSelected) {
        updateSelectionMarker(entity, pose);
      }
      if (entity.kind === 'car' || entity.kind === 'bus') {
        const model = getVehicleModel(entity);
        model.root.position.set(pose.x, 0, pose.z);
        model.root.rotation.y = pose.rotationY;
        model.root.visible = true;
        for (const part of model.paintedParts) {
          part.material = material(isSelected ? PALETTE.line : entityColor(entity));
        }
        continue;
      }

      const mesh = getEntityMesh(entity);
      mesh.position.set(pose.x, 0.42, pose.z);
      mesh.rotation.y = pose.rotationY;
      const bodyScale = pedestrianBodyScale(entity.crowdRadius);
      mesh.scale.set(bodyScale, 0.46, bodyScale);
      mesh.material = material(isSelected ? PALETTE.line : entityColor(entity, cityMap?.seed ?? 0));
      mesh.visible = true;
      if (entity.kind === 'resident') {
        const parts = getResidentParts(entity.id);
        const head = parts[0];
        const leftLeg = parts[1];
        const rightLeg = parts[2];
        if (head && leftLeg && rightLeg) {
          head.position.set(pose.x, 0.78, pose.z);
          head.scale.set(0.13, 0.13, 0.13);
          head.material = material(isSelected ? PALETTE.line : PALETTE.cream);
          head.visible = true;
          leftLeg.position.set(pose.x - bodyScale * 0.28, 0.27, pose.z);
          rightLeg.position.set(pose.x + bodyScale * 0.28, 0.27, pose.z);
          leftLeg.scale.set(bodyScale * 0.24, 0.34, bodyScale * 0.24);
          rightLeg.scale.set(bodyScale * 0.24, 0.34, bodyScale * 0.24);
          leftLeg.rotation.y = pose.rotationY;
          rightLeg.rotation.y = pose.rotationY;
          leftLeg.material = material(PALETTE.ink);
          rightLeg.material = material(PALETTE.ink);
          leftLeg.visible = true;
          rightLeg.visible = true;
        }
      }
    }

    for (const [id, mesh] of entityMeshes) {
      if (!liveIds.has(id)) {
        mesh.visible = false;
      }
    }
    for (const [id, model] of vehicleModels) {
      if (!liveIds.has(id)) {
        model.root.visible = false;
      }
    }
  };

  const getResidentParts = (id: number): Mesh3D[] => {
    let parts = entityDetails.get(id);
    if (!parts) {
      parts = [0, 1, 2].map(() => {
        const mesh = new Mesh3D({ geometry: BOX, material: material(PALETTE.cream) });
        view.root.addChild(mesh);
        return mesh;
      });
      entityDetails.set(id, parts);
    }
    return parts;
  };

  const getVehicleModel = (entity: RenderEntityRecord): VehicleModelNodes => {
    let model = vehicleModels.get(entity.id);
    if (model) {
      return model;
    }

    const kind = entity.kind as VehicleKind;
    const root = new Container3D();
    const modelScale = vehicleScale(kind);
    root.scale.set(modelScale, modelScale, modelScale);
    const paintedParts: Mesh3D[] = [];
    const wheels: Mesh3D[] = [];
    const headlightParts: Mesh3D[] = [];
    view.root.addChild(root);

    for (const part of vehicleBoxParts(kind)) {
      const color =
        part.material === 'glass'
          ? PALETTE.glass
          : part.material === 'trim'
            ? PALETTE.ink
            : entityColor(entity);
      const mesh = new Mesh3D({
        geometry: BOX,
        material: material(color),
        castShadow: part.material !== 'glass',
        receiveShadow: part.material !== 'glass',
      });
      mesh.position.set(part.position.x, part.position.y, part.position.z);
      mesh.scale.set(part.scale.x, part.scale.y, part.scale.z);
      mesh.rotation.z = part.rotationZ ?? 0;
      root.addChild(mesh);
      if (part.material === 'body') {
        paintedParts.push(mesh);
      }
    }

    for (const wheelPosition of vehicleWheelAnchors(kind)) {
      const wheel = new Mesh3D({
        geometry: WHEEL,
        material: material(PALETTE.ink),
        castShadow: true,
        receiveShadow: true,
      });
      wheel.position.set(wheelPosition.x, wheelPosition.y, wheelPosition.z);
      const wheelScale = vehicleWheelScale(kind);
      wheel.scale.set(wheelScale.x, wheelScale.y, wheelScale.z);
      wheel.rotation.x = Math.PI / 2;
      root.addChild(wheel);
      wheels.push(wheel);
    }

    for (const lampPosition of vehicleHeadlightAnchors(kind)) {
      const lamp = new Mesh3D({
        geometry: BOX,
        material: material(PALETTE.headlight),
        castShadow: false,
      });
      lamp.position.set(lampPosition.x, lampPosition.y, lampPosition.z);
      lamp.scale.set(kind === 'car' ? 0.09 : 0.12, 0.1, kind === 'car' ? 0.14 : 0.17);
      root.addChild(lamp);
      headlightParts.push(lamp);
    }

    model = { root, paintedParts, wheels, headlights: headlightParts };
    vehicleModels.set(entity.id, model);
    return model;
  };

  const getEntityMesh = (entity: RenderEntityRecord): Mesh3D => {
    let mesh = entityMeshes.get(entity.id);
    if (!mesh) {
      mesh = new Mesh3D({
        geometry: BOX,
        material: material(entityColor(entity)),
        castShadow: false,
      });
      entityMeshes.set(entity.id, mesh);
      view.root.addChild(mesh);
    }
    return mesh;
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
    render(frame, selection) {
      latestFrame = frame;
      const mapChanged = cityMap !== frame.map;
      renderMap(frame.map);
      if (currentView === 'overview' && mapChanged) {
        fitCity();
      }
      updateEntities(frame, selection);
      updateSelectedStopMarker(frame, selection);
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
      BOX.destroy();
      WHEEL.destroy();
      TREE_CROWN.destroy();
      windowBatch?.destroy();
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

/** Chooses a clear color for each entity kind and trip stage. */
function entityColor(entity: RenderEntityRecord, seed = 0): number {
  if (entity.kind === 'bus') {
    return PALETTE.yellow;
  }
  if (entity.kind === 'car') {
    return carPaintColor(entity.id);
  }
  if (entity.kind === 'resident') {
    return pedestrianClothingColor(seed, entity.id);
  }
  return entity.stage === 'waiting' ? PALETTE.coral : PALETTE.ink;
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
