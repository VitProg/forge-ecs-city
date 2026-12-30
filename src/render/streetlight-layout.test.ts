import { describe, expect, it } from 'vitest';

import type { CityMap, CrosswalkRecord, MapEdge, MapNode } from '../shared/contracts';
import { streetlightArmWorldPoint, streetlightLayout } from './streetlight-layout';

function makeMap(
  nodes: readonly MapNode[],
  edges: readonly MapEdge[],
  crosswalks: readonly CrosswalkRecord[] = [],
): CityMap {
  return {
    citySize: 4,
    nodes,
    edges,
    stops: [],
    crosswalks,
    blocks: [],
    bounds: { minX: 0, minY: 0, maxX: 8, maxY: 8 },
  };
}

describe('streetlight layout', () => {
  it.each([
    { from: { x: 0, y: 0 }, to: { x: 8, y: 0 } },
    { from: { x: 8, y: 0 }, to: { x: 0, y: 0 } },
    { from: { x: 0, y: 0 }, to: { x: 0, y: 8 } },
    { from: { x: 0, y: 8 }, to: { x: 0, y: 0 } },
  ])('projects both $from → $to lamp arms toward their road', ({ from, to }) => {
    const map = makeMap(
      [
        { id: 'from', kind: 'road', position: from },
        { id: 'to', kind: 'road', position: to },
      ],
      [{ id: 'segment', from: 'from', to: 'to', length: 8, mode: 'road' }],
    );
    const lamps = streetlightLayout(map);
    const axis = { x: (to.x - from.x) / 8, y: (to.y - from.y) / 8 };

    expect(lamps).toHaveLength(2);
    expect(new Set(lamps.map((lamp) => `${lamp.roadEdgeId}-${lamp.endpoint}`)).size).toBe(2);
    for (const lamp of lamps) {
      const progress = Math.max(
        0,
        Math.min(8, (lamp.position.x - from.x) * axis.x + (lamp.position.y - from.y) * axis.y),
      );
      const closestRoadPoint = {
        x: from.x + axis.x * progress,
        y: from.y + axis.y * progress,
      };
      const towardRoad = {
        x: closestRoadPoint.x - lamp.position.x,
        y: closestRoadPoint.y - lamp.position.y,
      };
      const armPoint = streetlightArmWorldPoint(lamp.position, lamp.rotationY);
      const arm = { x: armPoint.x - lamp.position.x, y: armPoint.y - lamp.position.y };
      const dot = arm.x * towardRoad.x + arm.y * towardRoad.y;
      const cross = arm.x * towardRoad.y - arm.y * towardRoad.x;

      expect(Math.hypot(towardRoad.x, towardRoad.y)).toBeCloseTo(2, 8);
      expect(dot).toBeGreaterThan(0.319);
      expect(cross).toBeCloseTo(0, 8);
    }
  });

  it('leaves clearance beside a zebra crossing', () => {
    const crosswalk: CrosswalkRecord = {
      id: 'west-crosswalk',
      junctionNodeId: 'west',
      from: { x: 2.35, y: -0.8 },
      to: { x: 2.35, y: 0.8 },
      width: 1.6,
      orientation: 'vertical',
    };
    const map = makeMap(
      [
        { id: 'west', kind: 'road', position: { x: 0, y: 0 } },
        { id: 'east', kind: 'road', position: { x: 8, y: 0 } },
      ],
      [{ id: 'west-east', from: 'west', to: 'east', length: 8, mode: 'road' }],
      [crosswalk],
    );

    expect(streetlightLayout(map).map((lamp) => lamp.endpoint)).toEqual(['to']);
  });
});
