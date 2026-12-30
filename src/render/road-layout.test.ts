import { describe, expect, it } from 'vitest';

import type { CityMap, MapEdge, MapNode } from '../shared/contracts';
import {
  connectedCornerSidewalkIds,
  outerSidewalkCornerSegments,
  roadJunctions,
  sidewalkEndpointTrims,
  uniqueRoadSegments,
} from './road-layout';

function mapWith(nodes: readonly MapNode[], edges: readonly MapEdge[]): CityMap {
  return {
    citySize: 4,
    nodes,
    edges,
    stops: [],
    crosswalks: [],
    blocks: [],
    bounds: { minX: -16, minY: -16, maxX: 16, maxY: 16 },
  };
}

function roadNode(id: string, x: number, y: number): MapNode {
  return { id, position: { x, y }, kind: 'road' };
}

function roadEdge(id: string, from: string, to: string): MapEdge {
  return { id, from, to, length: 8, mode: 'road' };
}

describe('road layout', () => {
  it('deduplicates opposite directed edges into one centerline segment', () => {
    const map = mapWith(
      [roadNode('a', 0, 0), roadNode('b', 8, 0)],
      [roadEdge('ab', 'a', 'b'), roadEdge('ba', 'b', 'a')],
    );
    expect(uniqueRoadSegments(map)).toHaveLength(1);
  });

  it('identifies L, T, and four-way asphalt junction footprints', () => {
    const nodes = [
      roadNode('center', 0, 0),
      roadNode('north', 0, 8),
      roadNode('east', 8, 0),
      roadNode('south', 0, -8),
      roadNode('west', -8, 0),
    ];
    const edges = [
      roadEdge('cn', 'center', 'north'),
      roadEdge('ce', 'center', 'east'),
      roadEdge('cs', 'center', 'south'),
      roadEdge('cw', 'center', 'west'),
    ];
    expect(roadJunctions(mapWith(nodes, edges))[0]?.degree).toBe(4);
    expect(
      roadJunctions(
        mapWith(
          nodes,
          edges.filter((edge) => edge.id !== 'cw'),
        ),
      )[0]?.degree,
    ).toBe(3);
    expect(
      roadJunctions(
        mapWith(
          nodes,
          edges.filter((edge) => edge.id === 'cn' || edge.id === 'ce'),
        ),
      )[0]?.degree,
    ).toBe(2);
  });

  it('keeps only sidewalk corners connected to the walk graph', () => {
    const nodes = [
      { id: 'sidewalk-corner-live', position: { x: 0, y: 0 }, kind: 'sidewalk' as const },
      { id: 'sidewalk-corner-orphan', position: { x: 8, y: 0 }, kind: 'sidewalk' as const },
      { id: 'entrance', position: { x: 1, y: 0 }, kind: 'entrance' as const },
    ];
    const edges: MapEdge[] = [
      { id: 'walk-live', from: 'sidewalk-corner-live', to: 'entrance', length: 1, mode: 'walk' },
    ];
    expect([...connectedCornerSidewalkIds(mapWith(nodes, edges))]).toEqual([
      'sidewalk-corner-live',
    ]);
  });

  it('keeps a sidewalk continuous through a straight node and at a road endpoint', () => {
    const map = mapWith(
      [roadNode('west', -8, 0), roadNode('center', 0, 0), roadNode('east', 8, 0)],
      [roadEdge('west-center', 'west', 'center'), roadEdge('center-east', 'center', 'east')],
    );
    expect(sidewalkEndpointTrims(map, map.edges[0]!, 1.6, 1)).toEqual({ from: 0, to: 0 });
    expect(sidewalkEndpointTrims(map, map.edges[0]!, 1.6, -1)).toEqual({ from: 0, to: 0 });
    expect(sidewalkEndpointTrims(map, map.edges[1]!, 1.6, 1)).toEqual({ from: 0, to: 0 });
    expect(sidewalkEndpointTrims(map, map.edges[1]!, 1.6, -1)).toEqual({ from: 0, to: 0 });
  });

  it('trims only the sidewalk side crossed by a T-junction approach', () => {
    const map = mapWith(
      [
        roadNode('west', -8, 0),
        roadNode('junction', 0, 0),
        roadNode('east', 8, 0),
        roadNode('north', 0, 8),
      ],
      [
        roadEdge('west-junction', 'west', 'junction'),
        roadEdge('junction-east', 'junction', 'east'),
        roadEdge('junction-north', 'junction', 'north'),
      ],
    );
    expect(sidewalkEndpointTrims(map, map.edges[0]!, 1.6, 1)).toEqual({ from: 0, to: 0 });
    expect(sidewalkEndpointTrims(map, map.edges[0]!, 1.6, -1)).toEqual({ from: 0, to: 1.6 });
    expect(sidewalkEndpointTrims(map, map.edges[1]!, 1.6, 1)).toEqual({ from: 0, to: 0 });
    expect(sidewalkEndpointTrims(map, map.edges[1]!, 1.6, -1)).toEqual({ from: 1.6, to: 0 });
  });

  it('adds joined sidewalk bevels at four graph-confirmed outer L corners', () => {
    const corners = [
      { id: 'sw', x: -8, z: -8, xIn: -4, zIn: -4 },
      { id: 'se', x: 8, z: -8, xIn: 4, zIn: -4 },
      { id: 'nw', x: -8, z: 8, xIn: -4, zIn: 4 },
      { id: 'ne', x: 8, z: 8, xIn: 4, zIn: 4 },
    ];
    const nodes: MapNode[] = [];
    const edges: MapEdge[] = [];
    for (const corner of corners) {
      const horizontal = roadNode(`${corner.id}-x`, corner.xIn, corner.z);
      const vertical = roadNode(`${corner.id}-z`, corner.x, corner.zIn);
      nodes.push(roadNode(corner.id, corner.x, corner.z), horizontal, vertical);
      edges.push(
        roadEdge(`${corner.id}-horizontal`, corner.id, horizontal.id),
        roadEdge(`${corner.id}-vertical`, corner.id, vertical.id),
      );
    }

    const segments = outerSidewalkCornerSegments(mapWith(nodes, edges), 1.6, 0.5);
    expect(segments).toHaveLength(24);
    for (const corner of corners) {
      expect(segments.filter((segment) => segment.id.startsWith(`${corner.id}-`))).toHaveLength(6);
    }
  });

  it('does not add an outer corner bevel where a real third road approach exists', () => {
    const nodes = [
      roadNode('corner', -8, -8),
      roadNode('east', -4, -8),
      roadNode('north', -8, -4),
      roadNode('outside', -12, -8),
    ];
    const edges = [
      roadEdge('corner-east', 'corner', 'east'),
      roadEdge('corner-north', 'corner', 'north'),
      roadEdge('corner-outside', 'corner', 'outside'),
    ];
    expect(outerSidewalkCornerSegments(mapWith(nodes, edges), 1.6, 0.5)).toHaveLength(0);
  });
});
