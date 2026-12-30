import {
  BatchedMesh3D,
  CubeGeometry,
  DirectionalLight,
  Matrix4,
  Material3D,
  Mesh3D,
  RenderPassBit,
  SphereGeometry,
  View3D,
} from '@pixi/3d';
import { Application } from 'pixi.js';

import { groundPanOffset, groundPointAtScreen } from './camera-pan';
import {
  crosswalkStripeCount,
  crosswalkStripeRotation,
  laneMarkLength,
  ROAD_MARKING_LAYOUT,
} from './road-markings';
import { STOP_SHELTER_LAYOUT } from './stop-layout';
import type { CityMap, CityRenderFrame, RenderEntityRecord } from '../shared/contracts';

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
const TREE_CROWN = new SphereGeometry({ radius: 1, widthSegments: 8, heightSegments: 6 });
const MAX_CAMERA_DISTANCE = 180;

export interface CityRenderer {
  render(frame: CityRenderFrame): void;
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
    resizeTo: host,
    autoStart: false,
  });
  const rendererName = app.renderer.name.toLowerCase();
  let shadowsEnabled = rendererName.includes('webgpu');
  host.appendChild(app.canvas);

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
  const headlights = new Map<number, Mesh3D[]>();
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
  let destroyed = false;

  const material = (color: number): Material3D => {
    let value = materials.get(color);
    if (!value) {
      value = new Material3D({ baseColor: color, roughness: 0.82 });
      materials.set(color, value);
    }
    return value;
  };

  const addBox = (
    key: string,
    color: number,
    position: { x: number; y: number; z: number },
    scale: { x: number; y: number; z: number },
    rotationY = 0,
    castsShadow = false,
  ): Mesh3D => {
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
    const top = localToWorld(x, z, 0.32, 0, rotationY);
    addBox(
      `${key}-arm`,
      PALETTE.ink,
      { x: top.x, y: 2.34, z: top.z },
      { x: 0.64, y: 0.07, z: 0.07 },
      rotationY,
      true,
    );
    addBox(
      `${key}-globe`,
      PALETTE.lamp,
      { x: top.x, y: 2.22, z: top.z },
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
    const roadEdges = map.edges.filter((edge) => edge.mode === 'road');
    const roadGeometryEdges =
      roadEdges.length > 0 ? roadEdges : map.edges.filter((edge) => edge.mode === 'bus');
    const streetSegments = new Map<string, (typeof roadGeometryEdges)[number]>();
    for (const edge of roadGeometryEdges) {
      const endpoints = [edge.from, edge.to].sort();
      const key = `${endpoints[0]}-${endpoints[1]}`;
      if (!streetSegments.has(key)) {
        streetSegments.set(key, edge);
      }
    }

    let streetIndex = 0;
    for (const edge of streetSegments.values()) {
      const start = nodeById.get(edge.from);
      const end = nodeById.get(edge.to);
      if (!start || !end) {
        continue;
      }

      const dx = end.position.x - start.position.x;
      const dz = end.position.y - start.position.y;
      const length = Math.hypot(dx, dz);
      if (length === 0) {
        continue;
      }
      const midX = (start.position.x + end.position.x) / 2;
      const midZ = (start.position.y + end.position.y) / 2;
      const angle = Math.atan2(dz, dx);
      const normalX = dz / length;
      const normalZ = -dx / length;
      const roadWidth = 2.6;
      const sidewalkOffset = 1.6;
      const sidewalkWidth = 0.5;
      const sidewalkTrim = Math.min(sidewalkOffset, length * 0.25);
      const sidewalkLength = Math.max(0.5, length - sidewalkTrim * 2);

      addBox(
        `road-${edge.id}`,
        PALETTE.asphalt,
        { x: midX, y: -0.06, z: midZ },
        { x: length, y: 0.12, z: roadWidth },
        angle,
        true,
      );
      addBox(
        `walkway-left-${edge.id}`,
        PALETTE.sidewalk,
        { x: midX + normalX * sidewalkOffset, y: 0.02, z: midZ + normalZ * sidewalkOffset },
        { x: sidewalkLength, y: 0.12, z: sidewalkWidth },
        angle,
        true,
      );
      addBox(
        `walkway-right-${edge.id}`,
        PALETTE.sidewalk,
        { x: midX - normalX * sidewalkOffset, y: 0.02, z: midZ - normalZ * sidewalkOffset },
        { x: sidewalkLength, y: 0.12, z: sidewalkWidth },
        angle,
        true,
      );
      if (streetIndex % 2 === 0) {
        addStreetLamp(
          `street-lamp-${edge.id}`,
          midX + normalX * sidewalkOffset,
          midZ + normalZ * sidewalkOffset,
          angle,
        );
      }
      streetIndex += 1;
    }

    for (const node of map.nodes) {
      if (node.kind !== 'sidewalk' || !node.id.startsWith('sidewalk-corner-')) {
        continue;
      }
      addBox(
        `corner-curb-${node.id}`,
        PALETTE.sidewalk,
        { x: node.position.x, y: 0.025, z: node.position.y },
        { x: 0.6, y: 0.12, z: 0.6 },
        0,
        true,
      );
    }

    for (const edge of roadEdges) {
      if (edge.laneOffset === undefined) {
        continue;
      }
      const start = nodeById.get(edge.from);
      const end = nodeById.get(edge.to);
      if (!start || !end) {
        continue;
      }
      const dx = end.position.x - start.position.x;
      const dz = end.position.y - start.position.y;
      const length = Math.hypot(dx, dz);
      if (length === 0) {
        continue;
      }
      const normalX = dz / length;
      const normalZ = -dx / length;
      addBox(
        `lane-${edge.id}`,
        PALETTE.white,
        {
          x: (start.position.x + end.position.x) / 2 + normalX * edge.laneOffset,
          y: 0.025,
          z: (start.position.y + end.position.y) / 2 + normalZ * edge.laneOffset,
        },
        {
          x: laneMarkLength(length),
          y: 0.025,
          z: Math.max(0.035, (edge.laneWidth ?? 0.08) * 0.08),
        },
        Math.atan2(dz, dx),
      );
    }

    for (const edge of map.edges.filter((record) => record.mode === 'bus')) {
      const start = nodeById.get(edge.from);
      const end = nodeById.get(edge.to);
      if (!start || !end) {
        continue;
      }
      const points = [start.position, ...(edge.via ?? []), end.position];
      for (let pointIndex = 0; pointIndex < points.length - 1; pointIndex += 1) {
        const segmentStart = points[pointIndex];
        const segmentEnd = points[pointIndex + 1];
        if (!segmentStart || !segmentEnd) {
          continue;
        }
        const dx = segmentEnd.x - segmentStart.x;
        const dz = segmentEnd.y - segmentStart.y;
        const length = Math.hypot(dx, dz);
        const angle = Math.atan2(dz, dx);
        addBox(
          `route-${edge.id}-${pointIndex}`,
          PALETTE.line,
          {
            x: (segmentStart.x + segmentEnd.x) / 2,
            y: 0.025,
            z: (segmentStart.y + segmentEnd.y) / 2,
          },
          { x: Math.max(0.5, length - 0.8), y: 0.035, z: 0.1 },
          angle,
        );
      }
    }

    const facadeColors = [PALETTE.cream, PALETTE.coral, PALETTE.blue, PALETTE.yellow];
    for (const [index, block] of map.blocks.entries()) {
      const entrance = nodeById.get(block.entranceNodeId);
      const facadeColor = facadeColors[index % facadeColors.length] ?? PALETTE.cream;
      if (block.kind === 'park') {
        addLocalBox(
          `park-lawn-${block.id}`,
          PALETTE.soil,
          block.center.x,
          block.center.y,
          0,
          0.08,
          0,
          { x: block.footprint.width - 0.16, y: 0.12, z: block.footprint.depth - 0.16 },
          block.rotationY,
        );
        addLocalBox(
          `park-path-east-west-${block.id}`,
          PALETTE.sidewalk,
          block.center.x,
          block.center.y,
          0,
          0.17,
          0,
          { x: block.footprint.width - 0.45, y: 0.08, z: 0.45 },
          block.rotationY,
        );
        addLocalBox(
          `park-path-north-south-${block.id}`,
          PALETTE.sidewalk,
          block.center.x,
          block.center.y,
          0,
          0.175,
          0,
          { x: 0.45, y: 0.08, z: block.footprint.depth - 0.45 },
          block.rotationY,
        );
        for (const [treeIndex, point] of [
          [-1.18, -1.12],
          [1.18, -1.12],
          [-1.18, 1.12],
          [1.18, 1.12],
        ].entries()) {
          const localPoint = point as [number, number];
          const position = localToWorld(
            block.center.x,
            block.center.y,
            localPoint[0],
            localPoint[1],
            block.rotationY,
          );
          addTree(`park-tree-${block.id}-${treeIndex}`, position.x, position.z, 0.82);
        }
        const benchPosition = localToWorld(block.center.x, block.center.y, 1.1, 0, block.rotationY);
        addLocalBox(
          `park-bench-seat-${block.id}`,
          PALETTE.cream,
          benchPosition.x,
          benchPosition.z,
          0,
          0.58,
          0,
          { x: 1.05, y: 0.14, z: 0.32 },
          block.rotationY,
          true,
        );
        addLocalBox(
          `park-bench-back-${block.id}`,
          PALETTE.coral,
          benchPosition.x,
          benchPosition.z,
          0,
          0.83,
          -0.1,
          { x: 1.05, y: 0.42, z: 0.12 },
          block.rotationY,
          true,
        );
      } else if (block.kind === 'work') {
        addLocalBox(
          `office-podium-${block.id}`,
          PALETTE.frame,
          block.center.x,
          block.center.y,
          0,
          0.78,
          0,
          { x: block.footprint.width - 0.25, y: 1.3, z: block.footprint.depth - 0.25 },
          block.rotationY,
          true,
        );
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
        const houseA = localToWorld(block.center.x, block.center.y, -0.78, -0.65, block.rotationY);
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
      }
      if (entrance) {
        const accessEdge = map.edges.find(
          (edge) => edge.mode === 'walk' && (edge.from === entrance.id || edge.to === entrance.id),
        );
        const neighborId = accessEdge?.from === entrance.id ? accessEdge.to : accessEdge?.from;
        const neighbor = neighborId ? nodeById.get(neighborId) : undefined;
        if (neighbor) {
          const dx = entrance.position.x - neighbor.position.x;
          const dz = entrance.position.y - neighbor.position.y;
          const length = Math.hypot(dx, dz);
          const angle = Math.atan2(dz, dx);
          addBox(
            `entrance-path-${entrance.id}`,
            PALETTE.sidewalk,
            {
              x: (neighbor.position.x + entrance.position.x) / 2,
              y: 0.09,
              z: (neighbor.position.y + entrance.position.y) / 2,
            },
            { x: length, y: 0.1, z: 0.48 },
            angle,
          );
          const interiorPathLength = Math.hypot(
            block.center.x - entrance.position.x,
            block.center.y - entrance.position.y,
          );
          const interiorPathAngle = Math.atan2(
            block.center.y - entrance.position.y,
            block.center.x - entrance.position.x,
          );
          addBox(
            `block-path-${block.id}`,
            PALETTE.sidewalk,
            {
              x: (block.center.x + entrance.position.x) / 2,
              y: 0.12,
              z: (block.center.y + entrance.position.y) / 2,
            },
            { x: interiorPathLength, y: 0.08, z: 0.42 },
            interiorPathAngle,
          );
          addBox(
            `door-${entrance.id}`,
            PALETTE.ink,
            { x: entrance.position.x, y: 0.42, z: entrance.position.y },
            { x: 0.32, y: 0.8, z: 0.12 },
            angle,
          );
          addStreetLamp(`block-lamp-${block.id}`, neighbor.position.x, neighbor.position.y, angle);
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
  };

  const updateEntities = (frame: CityRenderFrame): void => {
    const liveIds = new Set<number>();
    for (const parts of entityDetails.values()) {
      for (const part of parts) {
        part.visible = false;
      }
    }
    for (const lamps of headlights.values()) {
      for (const lamp of lamps) {
        lamp.visible = false;
      }
    }
    for (const entity of frame.entities) {
      liveIds.add(entity.id);
      const mesh = getEntityMesh(entity);
      const pose = interpolate(entity, frame.alpha);
      const height = entity.kind === 'bus' ? 0.58 : entity.kind === 'car' ? 0.3 : 0.42;
      mesh.position.set(pose.x, height, pose.z);
      mesh.rotation.y = pose.rotationY;
      mesh.scale.set(
        entity.kind === 'bus' ? 1.75 : entity.kind === 'car' ? 0.95 : 0.3,
        entity.kind === 'bus' ? 0.8 : entity.kind === 'car' ? 0.48 : 0.46,
        entity.kind === 'bus' ? 0.75 : entity.kind === 'car' ? 0.52 : 0.3,
      );
      mesh.material = material(entity.selected ? PALETTE.white : entityColor(entity));
      mesh.visible = true;
      if (entity.kind === 'resident') {
        const parts = getResidentParts(entity.id);
        const head = parts[0];
        const leftLeg = parts[1];
        const rightLeg = parts[2];
        if (head && leftLeg && rightLeg) {
          head.position.set(pose.x, 0.78, pose.z);
          head.scale.set(0.13, 0.13, 0.13);
          head.material = material(entity.selected ? PALETTE.white : PALETTE.cream);
          head.visible = true;
          leftLeg.position.set(pose.x - 0.08, 0.27, pose.z);
          rightLeg.position.set(pose.x + 0.08, 0.27, pose.z);
          leftLeg.scale.set(0.07, 0.34, 0.07);
          rightLeg.scale.set(0.07, 0.34, 0.07);
          leftLeg.rotation.y = pose.rotationY;
          rightLeg.rotation.y = pose.rotationY;
          leftLeg.material = material(PALETTE.ink);
          rightLeg.material = material(PALETTE.ink);
          leftLeg.visible = true;
          rightLeg.visible = true;
        }
      }
      if (entity.kind === 'car' || entity.kind === 'bus') {
        for (const [index, lamp] of getHeadlights(entity.id).entries()) {
          const localX = index === 0 ? -0.38 : 0.38;
          const position = localToWorld(pose.x, pose.z, localX, 0.44, pose.rotationY);
          lamp.position.set(position.x, entity.kind === 'bus' ? 0.54 : 0.42, position.z);
          lamp.scale.set(0.12, 0.1, 0.08);
          lamp.rotation.y = pose.rotationY;
          lamp.material = material(PALETTE.headlight);
          lamp.visible = true;
        }
      }
    }

    for (const [id, mesh] of entityMeshes) {
      if (!liveIds.has(id)) {
        mesh.visible = false;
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

  const getHeadlights = (id: number): Mesh3D[] => {
    let lamps = headlights.get(id);
    if (!lamps) {
      lamps = [0, 1].map(() => {
        const mesh = new Mesh3D({ geometry: BOX, material: material(PALETTE.headlight) });
        view.root.addChild(mesh);
        return mesh;
      });
      headlights.set(id, lamps);
    }
    return lamps;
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
    const horizontal = Math.cos(pitch) * distance;
    view.camera.position.set(
      targetX + Math.sin(yaw) * horizontal,
      Math.sin(pitch) * distance,
      targetZ + Math.cos(yaw) * horizontal,
    );
    view.camera.lookAt({ x: targetX, y: targetY, z: targetZ });
  };

  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDistance: number | undefined;
  let gestureAnchor: { x: number; z: number } | undefined;
  let gestureMidpoint: { x: number; y: number } | undefined;
  let panAnchor: { x: number; z: number } | undefined;
  const screenToGround = (clientX: number, clientY: number) => {
    const rect = app.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return undefined;
    }
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    return groundPointAtScreen(
      {
        targetX,
        targetY,
        targetZ,
        yaw,
        pitch,
        distance,
        fovDegrees: view.camera.fov ?? 48,
        aspect: rect.width / rect.height,
      },
      ndcX,
      ndcY,
    );
  };
  const pointerMidpoint = (): { x: number; y: number } => {
    const positions = [...pointers.values()];
    const first = positions[0] ?? { x: 0, y: 0 };
    const second = positions[1] ?? first;
    return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
  };
  const keepGroundPointUnder = (
    groundPoint: { x: number; z: number } | undefined,
    screenPoint: { x: number; y: number },
  ): void => {
    if (!groundPoint) {
      return;
    }
    const rect = app.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const ndcX = ((screenPoint.x - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((screenPoint.y - rect.top) / rect.height) * 2;
    const offset = groundPanOffset(
      {
        targetX,
        targetY,
        targetZ,
        yaw,
        pitch,
        distance,
        fovDegrees: view.camera.fov ?? 48,
        aspect: rect.width / rect.height,
      },
      ndcX,
      ndcY,
      groundPoint,
    );
    if (offset) {
      targetX += offset.x;
      targetZ += offset.z;
    }
  };
  const pointerDown = (event: PointerEvent): void => {
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    app.canvas.setPointerCapture(event.pointerId);
    if (pointers.size === 2) {
      pinchDistance = pointerGap(pointers);
      gestureMidpoint = pointerMidpoint();
      gestureAnchor = screenToGround(gestureMidpoint.x, gestureMidpoint.y);
      panAnchor = undefined;
    } else if (event.buttons === 2 || event.shiftKey) {
      panAnchor = screenToGround(event.clientX, event.clientY);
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
      const nextGap = pointerGap(pointers);
      if (pinchDistance !== undefined) {
        distance = clamp(
          distance * (pinchDistance / Math.max(1, nextGap)),
          10,
          MAX_CAMERA_DISTANCE,
        );
      }
      gestureMidpoint = pointerMidpoint();
      keepGroundPointUnder(gestureAnchor, gestureMidpoint);
      pinchDistance = nextGap;
      return;
    }
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;
    if (event.buttons === 2 || event.shiftKey) {
      keepGroundPointUnder(panAnchor, current);
    } else {
      yaw -= dx * 0.008;
      pitch = clamp(pitch - dy * 0.006, 0.28, 1.35);
    }
  };
  const pointerUp = (event: PointerEvent): void => {
    pointers.delete(event.pointerId);
    pinchDistance = undefined;
    gestureAnchor = undefined;
    gestureMidpoint = undefined;
    panAnchor = undefined;
  };
  const wheel = (event: WheelEvent): void => {
    distance = clamp(distance * Math.exp(event.deltaY * 0.001), 10, MAX_CAMERA_DISTANCE);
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
    render(frame) {
      const mapChanged = cityMap !== frame.map;
      renderMap(frame.map);
      if (currentView === 'overview' && mapChanged) {
        fitCity();
      }
      updateEntities(frame);
      updateCamera();
      try {
        app.render();
      } catch {
        if (!shadowsEnabled) {
          throw new Error('Pixi 3D rendering failed with shadows disabled.');
        }
        shadowsEnabled = false;
        light.castShadow = false;
        app.render();
      }
    },
    fitCity,
    streetView,
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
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
      TREE_CROWN.destroy();
      windowBatch?.destroy();
      app.destroy(true, { children: true });
    },
  };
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
function entityColor(entity: RenderEntityRecord): number {
  if (entity.kind === 'bus') {
    return PALETTE.yellow;
  }
  if (entity.kind === 'car') {
    return PALETTE.blue;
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
