import type { Entity, World } from '@forge-ecs/core';
import {
  FreeMovementTag,
  Position,
  PreviousPosition,
  PreviousRotation,
  Rotation,
} from '@forge-ecs/movement';
import type { WorldDefinition } from '@forge-ecs/devtools';
import { attachDevtools, type PixiDevtoolsConnection } from '@forge-ecs/devtools-pixi';
import { PathArrivalEvent, PathFollowing, PathMovementTag } from '@forge-ecs/path-following';
import { NodeData } from '../city-map/components/node-data';
import { CityStaticVisual } from '../city-map/components/static-visual-data';
import { CityStopVisual } from '../city-map/components/city-stop-visual';
import { ResidentData } from '../pedestrians/components/resident-data';
import { TravelUtility } from '../pedestrians/components/travel-utility';
import { ResidentTag } from '../pedestrians/tags/resident-tag';
import { BusData } from '../transit/components/bus-data';
import { OnBus, WaitingAt } from '../transit/relations/passenger-relations';
import { CarData } from '../traffic/components/car-data';

const cityDescriptors: NonNullable<WorldDefinition['descriptors']> = [
  { id: 'movement.position', label: 'Position', definition: Position },
  { id: 'movement.previous-position', label: 'Previous Position', definition: PreviousPosition },
  { id: 'movement.rotation', label: 'Rotation', definition: Rotation },
  { id: 'movement.previous-rotation', label: 'Previous Rotation', definition: PreviousRotation },
  { id: 'movement.free', label: 'Free Movement', definition: FreeMovementTag },
  { id: 'path.following', label: 'Path Following', definition: PathFollowing },
  { id: 'path.movement', label: 'Path Movement', definition: PathMovementTag },
  { id: 'city.node', label: 'City Node', definition: NodeData },
  { id: 'city.static-visual', label: 'Static Visual', definition: CityStaticVisual },
  { id: 'city.stop-visual', label: 'Stop Visual', definition: CityStopVisual },
  { id: 'pedestrian.data', label: 'Resident', definition: ResidentData },
  { id: 'pedestrian.travel-utility', label: 'Travel Utility', definition: TravelUtility },
  { id: 'pedestrian.tag', label: 'Resident Tag', definition: ResidentTag },
  { id: 'transit.bus', label: 'Bus', definition: BusData },
  { id: 'transit.waiting-at', label: 'Waiting At', definition: WaitingAt },
  { id: 'transit.on-bus', label: 'On Bus', definition: OnBus },
  { id: 'traffic.car', label: 'Car', definition: CarData },
];

const citySystems: NonNullable<WorldDefinition['systems']> = [
  {
    id: 'movement.copy-position-history',
    label: 'Copy position history',
    phase: 'movement',
    order: 20,
  },
  {
    id: 'movement.copy-rotation-history',
    label: 'Copy rotation history',
    phase: 'movement',
    order: 20,
  },
  {
    id: 'pedestrians.copy-rotation-history',
    label: 'Copy resident rotation history',
    phase: 'pedestrians',
    order: 20,
  },
  { id: 'pedestrians.move', label: 'Move residents', phase: 'pedestrians', order: 30 },
  {
    id: 'pedestrians.travel-utility-ai',
    label: 'Travel utility AI',
    phase: 'utility-ai',
    order: -100,
  },
  {
    id: 'traffic.refresh-crossings',
    label: 'Refresh crossing occupancy',
    phase: 'traffic',
    order: 40,
  },
  {
    id: 'traffic.resolve-junctions',
    label: 'Resolve junction traffic',
    phase: 'traffic',
    order: 50,
  },
  { id: 'transit.move-buses', label: 'Move buses', phase: 'transit', order: 60 },
  { id: 'transit.sync-passengers', label: 'Sync bus passengers', phase: 'transit', order: 70 },
  { id: 'traffic.move-cars', label: 'Move cars', phase: 'traffic', order: 80 },
  { id: 'transit.process-stops', label: 'Process bus stops', phase: 'transit', order: 90 },
  {
    id: 'pedestrians.sync-spatial-index',
    label: 'Sync pedestrian spatial index',
    phase: 'pedestrians',
    order: 100,
  },
  {
    id: 'simulation.advance-clock',
    label: 'Advance simulation clock',
    phase: 'simulation',
    order: 0,
  },
  {
    id: 'simulation.update-watchdogs',
    label: 'Update wait watchdogs',
    phase: 'simulation',
    order: 10,
  },
];

/** Creates a catalog over the actual City world and its registered ECS definitions. */
export function createCityWorldDefinition(world: World): WorldDefinition {
  return {
    world,
    label: 'City simulation',
    descriptors: cityDescriptors,
    events: [{ id: 'path.arrival', label: 'Path arrival', definition: PathArrivalEvent }],
    systems: citySystems,
    observeCore: true,
    entityLabel: labelCityEntity,
  };
}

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

    const definition = createCityWorldDefinition(world);
    const nextConnection = attachDevtools(world, {
      label: definition.label,
      description: definition.description,
      descriptors: definition.descriptors,
      states: definition.states,
      resources: definition.resources,
      events: definition.events,
      systems: definition.systems,
      entityLabel: definition.entityLabel,
      source: definition.source,
      observeCore: definition.observeCore,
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
