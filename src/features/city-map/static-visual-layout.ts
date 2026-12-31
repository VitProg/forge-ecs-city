import type { CityMap, Point2 } from '../../shared/contracts';
import { createParkLayout } from '../../render/park-layout';
import { streetlightLayout } from '../../render/streetlight-layout';
import type { CityStaticVisualData } from './components/static-visual-data';

export interface CityStaticVisualDescriptor {
  readonly position: Point2;
  readonly visual: CityStaticVisualData;
}

const facadeColors = [0xe9dfc8, 0xe27d61, 0x6da6b6, 0xe6b95e] as const;

/** Creates the logical building and tree layout previously drawn by the renderer. */
export function createCityStaticVisualLayout(map: CityMap): CityStaticVisualDescriptor[] {
  const mergedSourceIds = new Set(map.blocks.flatMap((block) => block.mergedFrom ?? []));
  const descriptors: CityStaticVisualDescriptor[] = [];

  map.blocks.forEach((block, index) => {
    if (!block.mergedFrom?.length && mergedSourceIds.has(block.id)) {
      return;
    }

    if (block.kind === 'housing') {
      const facadeColor = facadeColors[index % facadeColors.length] ?? facadeColors[0];
      const houseA = { x: -0.78, z: -0.65 };
      const houseB = { x: 0.78, z: 0.65 };
      const houseC = { x: -0.72, z: 1.3 };
      const houseAWorld = localToWorld(block.center, houseA.x, houseA.z, block.rotationY);
      const entrance = map.nodes.find((node) => node.id === block.entranceNodeId);
      let door:
        | Pick<CityStaticVisualData & { kind: 'house' }, 'doorX' | 'doorZ' | 'doorRotationY'>
        | undefined;

      if (entrance) {
        const dx = entrance.position.x - houseAWorld.x;
        const dz = entrance.position.y - houseAWorld.y;
        const cosine = Math.cos(block.rotationY);
        const sine = Math.sin(block.rotationY);
        const localEntranceX = dx * cosine - dz * sine;
        const localEntranceZ = dx * sine + dz * cosine;
        const facesX = Math.abs(localEntranceX) > Math.abs(localEntranceZ);
        const localDoorX = facesX
          ? houseA.x + Math.sign(localEntranceX) * 0.86
          : houseA.x + clamp(localEntranceX, -0.54, 0.54);
        const localDoorZ = facesX
          ? houseA.z + clamp(localEntranceZ, -0.54, 0.54)
          : houseA.z + Math.sign(localEntranceZ) * 0.86;
        door = {
          doorX: localDoorX - houseA.x,
          doorZ: localDoorZ - houseA.z,
          doorRotationY: facesX ? Math.PI / 2 : 0,
        };
      }

      descriptors.push({
        position: houseAWorld,
        visual: {
          kind: 'house',
          blockId: block.id,
          width: 1.72,
          depth: 1.72,
          height: 2.3 + (index % 4) * 0.38,
          wallColor: facadeColor,
          rotationY: block.rotationY,
          ...door,
        },
      });
      descriptors.push({
        position: localToWorld(block.center, houseB.x, houseB.z, block.rotationY),
        visual: {
          kind: 'house',
          blockId: block.id,
          width: 1.42,
          depth: 1.42,
          height: 1.8 + (index % 3) * 0.32,
          wallColor: 0xe9dfc8,
          rotationY: block.rotationY,
        },
      });

      if (index % 3 === 0) {
        descriptors.push({
          position: localToWorld(block.center, houseC.x, houseC.z, block.rotationY),
          visual: {
            kind: 'house',
            blockId: block.id,
            width: 1.12,
            depth: 1.05,
            height: 1.65 + (index % 2) * 0.28,
            wallColor: 0xe27d61,
            rotationY: block.rotationY,
          },
        });
      }
    } else if (block.kind === 'work') {
      const facadeColor = facadeColors[index % facadeColors.length] ?? facadeColors[0];
      const towerPosition = localToWorld(
        block.center,
        index % 2 === 0 ? -0.45 : 0.4,
        index % 3 === 0 ? 0.35 : -0.25,
        block.rotationY,
      );
      descriptors.push({
        position: towerPosition,
        visual: {
          kind: 'office',
          role: 'volume',
          blockId: block.id,
          width: 1.95 + (index % 2) * 0.28,
          depth: 2.05,
          height: 5.2 + ((index * 7) % 5) * 1.35,
          wallColor: facadeColor,
          rotationY: block.rotationY,
        },
      });
      descriptors.push({
        position: localToWorld(block.center, 1.12, 1.12, block.rotationY),
        visual: {
          kind: 'office',
          role: 'volume',
          blockId: block.id,
          width: 1.25,
          depth: 1.25,
          height: 2.1 + (index % 3) * 0.35,
          wallColor: 0x6da6b6,
          rotationY: block.rotationY,
        },
      });
      descriptors.push({
        position: localToWorld(block.center, 0, block.footprint.depth / 2 - 0.28, block.rotationY),
        visual: {
          kind: 'office',
          role: 'entry',
          blockId: block.id,
          width: 0.46,
          depth: 0.11,
          height: 1.04,
          wallColor: 0x17211f,
          rotationY: block.rotationY,
        },
      });
    } else if (block.kind === 'park') {
      const layout = createParkLayout(block.footprint.width, block.footprint.depth);
      for (const tree of layout.trees) {
        descriptors.push({
          position: localToWorld(block.center, tree.x, tree.z, block.rotationY),
          visual: { kind: 'tree', blockId: block.id, scale: 0.78 },
        });
      }
    }
  });

  for (const lamp of streetlightLayout(map)) {
    descriptors.push({
      position: lamp.position,
      visual: {
        kind: 'streetlight',
        roadEdgeId: lamp.roadEdgeId,
        endpoint: lamp.endpoint,
        rotationY: lamp.rotationY,
      },
    });
  }

  return descriptors;
}

function localToWorld(center: Point2, localX: number, localZ: number, rotationY: number): Point2 {
  const cosine = Math.cos(rotationY);
  const sine = Math.sin(rotationY);
  return {
    x: center.x + localX * cosine + localZ * sine,
    y: center.y - localX * sine + localZ * cosine,
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
