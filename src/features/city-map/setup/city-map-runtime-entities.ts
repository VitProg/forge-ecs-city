import type { Entity, World } from '@forge-ecs/core';
import { Position, PreviousPosition, Rotation } from '@forge-ecs/movement';
import type { CityMap } from '../../../shared/contracts';
import type { GenerationWorkProgress } from '../../generation/generation-task-controller';
import { NodeData } from '../components/node-data';
import { CityStaticVisual } from '../components/static-visual-data';
import { CityStopVisual } from '../components/city-stop-visual';
import { CityRoadSurfaceVisual } from '../components/road-surface-visual';
import { CityParkVisual } from '../components/park-visual';
import { CityCrosswalkVisual } from '../components/crosswalk-visual';
import { CityRoadJunctionVisual } from '../components/road-junction-visual';
import { CityGroundVisual } from '../components/ground-visual';
import { CityEntranceVisual } from '../components/entrance-visual';
import { createCityStaticVisualLayout } from '../static-visual-layout';
import { createCityRoadSurfaceLayout } from '../road-surface-layout';
import { createCityParkVisualLayout } from '../park-visual-layout';
import { createCityCrosswalkVisualLayout } from '../crosswalk-visual-layout';
import { createCityRoadJunctionVisualLayout } from '../road-junction-visual-layout';
import { createCityGroundVisualLayout } from '../ground-visual-layout';
import { createCityEntranceVisualLayout } from '../entrance-visual-layout';
import {
  recordCityBuildOperation,
  type CityBuildProgressState,
} from '../../generation/city-build-progress';

/** ECS-owned map entities and generation indexes shared by runtime systems. */
export interface CityMapRuntimeEntities {
  readonly nodeEntities: Map<string, Entity>;
  readonly nodesById: Map<string, CityMap['nodes'][number]>;
  readonly roadNodesByPosition: Map<string, CityMap['nodes'][number]>;
  readonly edgesById: Map<string, CityMap['edges'][number]>;
  readonly roadEdgesById: Map<string, CityMap['edges'][number]>;
  readonly crosswalksById: Map<string, CityMap['crosswalks'][number]>;
  readonly stopEntities: Entity[];
  readonly walkEdgesByFrom: Map<string, CityMap['edges'][number][]>;
  readonly walkEdgesByPair: Map<string, CityMap['edges'][number]>;
}

/** Creates map nodes, static visual owners, stop references, and supporting indexes. */
export function* createCityMapRuntimeEntities(
  world: World,
  map: CityMap,
  progress: CityBuildProgressState,
): Generator<GenerationWorkProgress, CityMapRuntimeEntities, void> {
  const nodeEntities = new Map<string, Entity>();
  const nodesById = new Map(map.nodes.map((node) => [node.id, node]));
  const roadNodesByPosition = new Map(
    map.nodes
      .filter((node) => node.kind === 'road')
      .map((node) => [`${node.position.x},${node.position.y}`, node]),
  );
  const edgesById = new Map(map.edges.map((edge) => [edge.id, edge]));
  const roadEdgesById = new Map(
    map.edges.filter((edge) => edge.mode === 'road').map((edge) => [edge.id, edge]),
  );
  const crosswalksById = new Map(map.crosswalks.map((crosswalk) => [crosswalk.id, crosswalk]));
  const stopEntities: Entity[] = [];
  const walkEdgesByFrom = new Map<string, CityMap['edges'][number][]>();
  const walkEdgesByPair = new Map<string, CityMap['edges'][number]>();

  for (const edge of map.edges) {
    if (edge.mode === 'walk') {
      const outgoing = walkEdgesByFrom.get(edge.from) ?? [];
      outgoing.push(edge);
      walkEdgesByFrom.set(edge.from, outgoing);
      walkEdgesByPair.set(`${edge.from}>${edge.to}`, edge);
    }
    yield* recordCityBuildOperation(progress, 'walk-edge-index');
  }

  for (const node of map.nodes) {
    const entity = world
      .newEntity()
      .set(Position, { x: node.position.x, y: node.position.y })
      .set(PreviousPosition, { x: node.position.x, y: node.position.y })
      .set(NodeData, { key: node.id, kind: node.kind });

    nodeEntities.set(node.id, entity);
    yield* recordCityBuildOperation(progress, 'map-node-entities');
  }

  const groundDescriptor = createCityGroundVisualLayout(map);
  world
    .newEntity()
    .set(Position, { x: groundDescriptor.position.x, y: groundDescriptor.position.y })
    .set(CityGroundVisual, groundDescriptor.visual);
  yield* recordCityBuildOperation(progress, 'ground-visual-entity');

  for (const descriptor of createCityStaticVisualLayout(map)) {
    world
      .newEntity()
      .set(Position, { x: descriptor.position.x, y: descriptor.position.y })
      .set(CityStaticVisual, descriptor.visual);
    yield* recordCityBuildOperation(progress, 'static-visual-entities');
  }

  for (const descriptor of createCityRoadSurfaceLayout(map)) {
    world
      .newEntity()
      .set(Position, { x: descriptor.position.x, y: descriptor.position.y })
      .set(CityRoadSurfaceVisual, descriptor.visual);
    yield* recordCityBuildOperation(progress, 'road-surface-entities');
  }

  for (const descriptor of createCityParkVisualLayout(map)) {
    world
      .newEntity()
      .set(Position, { x: descriptor.position.x, y: descriptor.position.y })
      .set(Rotation, { angle: -descriptor.rotationY })
      .set(CityParkVisual, descriptor.visual);
    yield* recordCityBuildOperation(progress, 'park-visual-entities');
  }

  for (const descriptor of createCityCrosswalkVisualLayout(map)) {
    world
      .newEntity()
      .set(Position, { x: descriptor.position.x, y: descriptor.position.y })
      .set(CityCrosswalkVisual, descriptor.visual);
    yield* recordCityBuildOperation(progress, 'crosswalk-visual-entities');
  }

  for (const descriptor of createCityRoadJunctionVisualLayout(map)) {
    const entity = nodeEntities.get(descriptor.visual.nodeId);
    if (entity) {
      entity.set(CityRoadJunctionVisual, descriptor.visual);
    }
    yield* recordCityBuildOperation(progress, 'road-junction-visuals');
  }

  for (const descriptor of createCityEntranceVisualLayout(map)) {
    const entity = nodeEntities.get(descriptor.visual.entranceNodeId);
    if (entity) {
      entity.set(CityEntranceVisual, descriptor.visual);
    }
    yield* recordCityBuildOperation(progress, 'entrance-visuals');
  }

  for (const stop of map.stops) {
    const entity = nodeEntities.get(stop.platformNodeId);

    if (entity) {
      const sideX = stop.platformPosition.x - stop.position.x;
      const sideY = stop.platformPosition.y - stop.position.y;
      const sideLength = Math.max(0.001, Math.hypot(sideX, sideY));
      entity.set(CityStopVisual, {
        stopId: stop.id,
        rotationY: Math.atan2(sideX / sideLength, sideY / sideLength),
      });
      stopEntities.push(entity);
    }
    yield* recordCityBuildOperation(progress, 'stop-references');
  }

  return {
    nodeEntities,
    nodesById,
    roadNodesByPosition,
    edgesById,
    roadEdgesById,
    crosswalksById,
    stopEntities,
    walkEdgesByFrom,
    walkEdgesByPair,
  };
}
