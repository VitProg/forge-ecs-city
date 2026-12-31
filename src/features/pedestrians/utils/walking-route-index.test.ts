import { describe, expect, it } from 'vitest';

import type { CityMap, MapEdge, MapNode } from '../../../shared/contracts';
import { createFixedCityMap } from '../../city-map/setup/fixed-city-map';
import { createWalkingRouteIndex } from './walking-route-index';

interface SlowRoute {
  readonly distance: number;
  readonly path: readonly string[];
}

function slowRoute(map: CityMap, sourceId: string, targetId: string): SlowRoute {
  if (sourceId === targetId) {
    return { distance: 0, path: [sourceId] };
  }
  const distances = new Map<string, number>([[sourceId, 0]]);
  const predecessors = new Map<string, string>();
  const visited = new Set<string>();
  while (visited.size < map.nodes.length) {
    let currentId: string | undefined;
    let currentDistance = Number.POSITIVE_INFINITY;
    for (const [nodeId, distance] of distances) {
      if (!visited.has(nodeId) && distance < currentDistance) {
        currentId = nodeId;
        currentDistance = distance;
      }
    }
    if (!currentId) {
      break;
    }
    if (currentId === targetId) {
      const route: string[] = [];
      let nodeId: string | undefined = targetId;
      while (nodeId !== undefined) {
        route.push(nodeId);
        if (nodeId === sourceId) {
          route.reverse();
          return { distance: currentDistance, path: route };
        }
        nodeId = predecessors.get(nodeId);
      }
      return { distance: Number.POSITIVE_INFINITY, path: [] };
    }
    visited.add(currentId);
    for (const edge of map.edges) {
      if (edge.mode !== 'walk' || edge.from !== currentId || visited.has(edge.to)) {
        continue;
      }
      const candidateDistance = currentDistance + edge.length;
      if (candidateDistance < (distances.get(edge.to) ?? Number.POSITIVE_INFINITY)) {
        distances.set(edge.to, candidateDistance);
        predecessors.set(edge.to, currentId);
      }
    }
  }
  return { distance: Number.POSITIVE_INFINITY, path: [] };
}

function createGraph(nodes: readonly MapNode[], edges: readonly MapEdge[]): CityMap {
  return {
    citySize: 4,
    nodes,
    edges,
    stops: [],
    crosswalks: [],
    blocks: [],
    bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
  };
}

describe('walking route index', () => {
  it.each([4, 6, 8] as const)(
    'matches a slow Dijkstra on city size %s for representative source-target pairs',
    (citySize) => {
      const map = createFixedCityMap(6, citySize, 23);
      const index = createWalkingRouteIndex(map);
      const nodeIds = map.nodes.map((node) => node.id);
      const sources = [
        nodeIds[0]!,
        nodeIds[Math.floor(nodeIds.length / 3)]!,
        nodeIds[Math.floor((nodeIds.length * 2) / 3)]!,
        map.stops[0]!.platformNodeId,
      ];
      const targets = [
        nodeIds[1]!,
        nodeIds[Math.floor(nodeIds.length / 2)]!,
        nodeIds[nodeIds.length - 1]!,
        map.stops[map.stops.length - 1]!.platformNodeId,
      ];
      for (const sourceId of sources) {
        for (const targetId of targets) {
          const expected = slowRoute(map, sourceId, targetId);
          expect(index.distance(sourceId, targetId)).toBe(expected.distance);
          expect(index.path(sourceId, targetId)).toEqual(expected.path);
        }
      }
    },
  );

  it('preserves first-discovery order for equal routes after a distance decrease', () => {
    const nodes: MapNode[] = ['source', 'first', 'second', 'third', 'target'].map((id) => ({
      id,
      position: { x: 0, y: 0 },
      kind: 'sidewalk',
    }));
    const edges: MapEdge[] = [
      { id: 'source-first-long', from: 'source', to: 'first', length: 10, mode: 'walk' },
      { id: 'source-second', from: 'source', to: 'second', length: 2, mode: 'walk' },
      { id: 'source-third', from: 'source', to: 'third', length: 4, mode: 'walk' },
      { id: 'second-first', from: 'second', to: 'first', length: 2, mode: 'walk' },
      { id: 'first-target', from: 'first', to: 'target', length: 1, mode: 'walk' },
      { id: 'third-target', from: 'third', to: 'target', length: 1, mode: 'walk' },
    ];
    const map = createGraph(nodes, edges);
    const index = createWalkingRouteIndex(map);

    expect(index.distance('source', 'target')).toBe(5);
    expect(index.path('source', 'target')).toEqual(['source', 'second', 'first', 'target']);
    expect(index.path('source', 'source')).toEqual(['source']);
  });

  it('returns an empty path and infinite distance for an unreachable target', () => {
    const map = createGraph(
      ['source', 'target'].map((id) => ({
        id,
        position: { x: 0, y: 0 },
        kind: 'sidewalk' as const,
      })),
      [],
    );
    const index = createWalkingRouteIndex(map);

    expect(index.distance('source', 'target')).toBe(Number.POSITIVE_INFINITY);
    expect(index.path('source', 'target')).toEqual([]);
  });
});
