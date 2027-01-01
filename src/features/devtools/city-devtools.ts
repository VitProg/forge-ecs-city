import type { Entity, World } from '@forge-ecs/core';
import { attachDevtools, type PixiDevtoolsConnection } from '@forge-ecs/devtools-pixi';
import { NodeData } from '../city-map/components/node-data';
import { CityStaticVisual } from '../city-map/components/static-visual-data';
import { CityStopVisual } from '../city-map/components/city-stop-visual';
import { ResidentData } from '../pedestrians/components/resident-data';
import { BusData } from '../transit/components/bus-data';
import { CarData } from '../traffic/components/car-data';

/** Owns one enabled bridge and safely swaps its live City world registration. */
export interface CityDevtoolsHost {
  replaceWorld(world: World | undefined): string | undefined;
  worldId(): string | undefined;
  dispose(): void;
}

/** Creates the public-showcase DevTools connection without a development-only gate. */
export function createCityDevtoolsHost(initialWorld?: World): CityDevtoolsHost {
  let connection: PixiDevtoolsConnection | undefined;
  let currentWorld: World | undefined;
  let disposed = false;

  const replaceWorld = (world: World | undefined): string | undefined => {
    if (disposed) {
      throw new Error('City DevTools host has been disposed.');
    }
    if (world === currentWorld) {
      return world && connection ? connection.worldId(world) : undefined;
    }

    connection?.dispose();
    connection = undefined;
    currentWorld = undefined;

    if (!world) {
      return undefined;
    }

    const nextConnection = attachDevtools(world, {
      label: 'City simulation',
      observeCore: true,
      entityLabel: labelCityEntity,
    });
    connection = nextConnection;
    currentWorld = world;
    return nextConnection.worldId(world);
  };

  if (initialWorld) {
    replaceWorld(initialWorld);
  }

  return {
    replaceWorld,
    worldId: () => (currentWorld && connection ? connection.worldId(currentWorld) : undefined),
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      connection?.dispose();
      connection = undefined;
      currentWorld = undefined;
    },
  };
}

function labelCityEntity(entity: Entity): string | undefined {
  if (entity.has(CarData)) {
    return `Car ${entity.id}`;
  }
  if (entity.has(BusData)) {
    return `Bus ${entity.id}`;
  }
  if (entity.has(ResidentData)) {
    const resident = entity.read(ResidentData);
    return `Resident ${entity.id} (${resident.stage})`;
  }
  if (entity.has(NodeData)) {
    return `Node ${entity.read(NodeData).key}`;
  }
  if (entity.has(CityStaticVisual)) {
    const visual = entity.read(CityStaticVisual);
    const sourceId = visual.kind === 'streetlight' ? visual.roadEdgeId : visual.blockId;
    return `${visual.kind} ${sourceId || entity.id}`;
  }
  if (entity.has(CityStopVisual)) {
    return `Stop ${entity.read(CityStopVisual).stopId}`;
  }
  return undefined;
}
