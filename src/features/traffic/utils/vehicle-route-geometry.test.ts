import { describe, expect, it } from 'vitest';
import type { CityMap, Point2 } from '../../../shared/contracts';
import {
  createVehicleTurnPath,
  getPolylineLength,
  getRemainingPolylinePoints,
  getRoadEdgeLength,
  pointOnPolyline,
  positionOnRoadEdge,
  resamplePolyline,
  rotationYFromPlanarDirection,
} from './vehicle-route-geometry';

const map = {
  nodes: [
    { id: 'west', position: { x: -5, y: 0 } },
    { id: 'junction', position: { x: 0, y: 0 } },
    { id: 'east', position: { x: 5, y: 0 } },
  ],
} as unknown as CityMap;
const incoming = {
  id: 'west-junction',
  from: 'west',
  to: 'junction',
  length: 5,
} as CityMap['edges'][number];
const outgoing = {
  id: 'junction-east',
  from: 'junction',
  to: 'east',
  length: 5,
} as CityMap['edges'][number];

function points(...coordinates: readonly (readonly [number, number])[]): Point2[] {
  return coordinates.map(([x, y]) => ({ x, y }));
}

describe('vehicle route geometry', () => {
  it('measures and samples route positions by distance', () => {
    const route = points([0, 0], [2, 0], [3, 0], [3, 4]);

    expect(getPolylineLength(route)).toBe(7);
    expect(pointOnPolyline(route, 3.5)).toEqual({ x: 3, y: 0.5 });
    expect(getRemainingPolylinePoints(route, 3, { x: 3, y: 0 })).toEqual([
      { x: 3, y: 0 },
      { x: 3, y: 4 },
    ]);
    expect(rotationYFromPlanarDirection({ x: 0, y: 1 })).toBe(-Math.PI / 2);
    expect(resamplePolyline(route, 3)).toEqual([
      { x: 0, y: 0 },
      { x: 3, y: 0.5 },
      { x: 3, y: 4 },
    ]);
  });

  it('keeps road-edge lane offsets and turn endpoints stable', () => {
    const nodesById = new Map(map.nodes.map((node) => [node.id, node]));

    expect(getRoadEdgeLength(map, incoming, nodesById)).toBe(5);
    expect(positionOnRoadEdge(map, incoming, 0.5, 0.56, nodesById)).toEqual({ x: -2.5, y: 0.56 });
    const turn = createVehicleTurnPath(map, incoming, outgoing, 0.56, nodesById);
    expect(turn).toHaveLength(21);
    expect(turn[0]).toEqual({ x: -1.8, y: 0.56 });
    expect(turn.at(-1)).toEqual({ x: 2.4, y: 0.56 });
  });
});
