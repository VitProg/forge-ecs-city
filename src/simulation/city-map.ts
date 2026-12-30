import type {
  CityBlockRecord,
  CityMap,
  MapEdge,
  MapNode,
  Point2,
  StopRecord,
  TrafficSignalRecord,
} from '../shared/contracts';

const ROAD_COORDINATES = [-16, -8, 0, 8, 16] as const;
const BLOCK_COORDINATES = [-12, -4, 4, 12] as const;
const BLOCK_FOOTPRINT = { width: 4, depth: 4 } as const;
const STOP_LAYOUT = [
  { id: 'stop-southwest', name: 'Southwest Terminal', x: -8, y: -8 },
  { id: 'stop-south', name: 'South Promenade', x: 0, y: -8 },
  { id: 'stop-southeast', name: 'East Market', x: 8, y: -8 },
  { id: 'stop-northeast', name: 'North Square', x: 8, y: 8 },
  { id: 'stop-north', name: 'North Promenade', x: 0, y: 8 },
  { id: 'stop-northwest', name: 'West Park', x: -8, y: 8 },
] as const;

/** Creates a walkable four-by-four grid with a four- or six-stop loop. */
export function createFixedCityMap(stopCount: 4 | 6 = 6): CityMap {
  const routeLayout: readonly (typeof STOP_LAYOUT)[number][] =
    stopCount === 4
      ? STOP_LAYOUT.filter((stop) => Math.abs(stop.x) === 8 && Math.abs(stop.y) === 8)
      : STOP_LAYOUT;
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const stops: StopRecord[] = [];
  const signals: TrafficSignalRecord[] = [];
  const blocks: CityBlockRecord[] = [];

  for (let yIndex = 0; yIndex < ROAD_COORDINATES.length; yIndex++) {
    for (let xIndex = 0; xIndex < ROAD_COORDINATES.length; xIndex++) {
      const x = ROAD_COORDINATES[xIndex];
      const y = ROAD_COORDINATES[yIndex];

      if (x === undefined || y === undefined) {
        continue;
      }

      const stopIndex = routeLayout.findIndex((stop) => stop.x === x && stop.y === y);
      nodes.push({
        id: `junction-${xIndex}-${yIndex}`,
        position: { x, y },
        kind: stopIndex >= 0 ? 'stop' : 'road',
      });
    }
  }

  for (let yIndex = 0; yIndex < ROAD_COORDINATES.length; yIndex++) {
    for (let xIndex = 0; xIndex < ROAD_COORDINATES.length; xIndex++) {
      const current = nodeAt(xIndex, yIndex, routeLayout);

      if (!current) {
        continue;
      }

      if (xIndex + 1 < ROAD_COORDINATES.length) {
        addRoadPair(edges, current, nodeAt(xIndex + 1, yIndex, routeLayout));
      }
      if (yIndex + 1 < ROAD_COORDINATES.length) {
        addRoadPair(edges, current, nodeAt(xIndex, yIndex + 1, routeLayout));
      }
    }
  }

  addSidewalkGraph(nodes, edges);

  for (let index = 0; index < routeLayout.length; index++) {
    const layout = routeLayout[index];

    if (!layout) {
      continue;
    }

    const nodeXIndex = ROAD_COORDINATES.indexOf(layout.x);
    const nodeYIndex = ROAD_COORDINATES.indexOf(layout.y);
    const nodeId = `junction-${nodeXIndex}-${nodeYIndex}`;
    const sideX = layout.x === 0 ? 1 : Math.sign(layout.x);
    const sideY = Math.sign(layout.y);
    const platformNodeId = sidewalkCornerId(nodeXIndex, nodeYIndex, sideX, sideY);
    const platformNode = nodes.find((node) => node.id === platformNodeId);
    const next = routeLayout[(index + 1) % routeLayout.length];

    if (!platformNode) {
      continue;
    }

    stops.push({
      id: layout.id,
      name: layout.name,
      nodeId,
      platformNodeId,
      position: { x: layout.x, y: layout.y },
      platformPosition: platformNode.position,
      routeIndex: index,
    });
    signals.push({
      id: `signal-${layout.id}`,
      nodeId,
      cycleSeconds: 8,
      greenSeconds: 5.5,
      offsetSeconds: index * 1.65,
    });

    if (next) {
      edges.push({
        id: `bus-${layout.id}-${next.id}`,
        from: nodeId,
        to: `junction-${ROAD_COORDINATES.indexOf(next.x)}-${ROAD_COORDINATES.indexOf(next.y)}`,
        length: distance({ x: layout.x, y: layout.y }, { x: next.x, y: next.y }),
        mode: 'bus',
      });
    }
  }

  for (let yIndex = 0; yIndex < BLOCK_COORDINATES.length; yIndex++) {
    for (let xIndex = 0; xIndex < BLOCK_COORDINATES.length; xIndex++) {
      const x = BLOCK_COORDINATES[xIndex];
      const y = BLOCK_COORDINATES[yIndex];

      if (x === undefined || y === undefined) {
        continue;
      }

      const blockIndex = yIndex * BLOCK_COORDINATES.length + xIndex;
      const blockId = `block-${xIndex}-${yIndex}`;
      const nearestRoadX = nearestCoordinate(x, ROAD_COORDINATES);
      const nearestRoadY = nearestCoordinate(y, ROAD_COORDINATES);
      const xDirection = Math.sign(nearestRoadX - x) || 1;
      const entrancePosition = {
        x: x + xDirection * (BLOCK_FOOTPRINT.width / 2 + 0.12),
        y,
      };
      const entranceNodeId = `entrance-${blockId}`;
      const sidewalkNodeId = `sidewalk-${blockId}`;
      const sideX = Math.sign(x - nearestRoadX) || 1;
      const sideY = Math.sign(y - nearestRoadY) || 1;
      const sidewalkPosition = {
        x: nearestRoadX + sideX * 1.6,
        y,
      };
      const junctionXIndex = ROAD_COORDINATES.indexOf(
        nearestRoadX as (typeof ROAD_COORDINATES)[number],
      );
      const junctionYIndex = ROAD_COORDINATES.indexOf(
        nearestRoadY as (typeof ROAD_COORDINATES)[number],
      );
      const sidewalkCorner = sidewalkCornerId(junctionXIndex, junctionYIndex, sideX, sideY);
      const sidewalkCornerNode = nodes.find((node) => node.id === sidewalkCorner);

      nodes.push({ id: entranceNodeId, position: entrancePosition, kind: 'entrance' });
      nodes.push({ id: sidewalkNodeId, position: sidewalkPosition, kind: 'sidewalk' });

      if (!sidewalkCornerNode) {
        continue;
      }

      edges.push({
        id: `walk-door-${blockId}`,
        from: entranceNodeId,
        to: sidewalkNodeId,
        length: distance(entrancePosition, sidewalkPosition),
        mode: 'walk',
      });
      edges.push({
        id: `walk-sidewalk-corner-${blockId}`,
        from: sidewalkNodeId,
        to: sidewalkCorner,
        length: distance(sidewalkPosition, sidewalkCornerNode.position),
        mode: 'walk',
      });
      edges.push({
        id: `walk-door-reverse-${blockId}`,
        from: sidewalkNodeId,
        to: entranceNodeId,
        length: distance(entrancePosition, sidewalkPosition),
        mode: 'walk',
      });
      edges.push({
        id: `walk-sidewalk-corner-reverse-${blockId}`,
        from: sidewalkCorner,
        to: sidewalkNodeId,
        length: distance(sidewalkPosition, sidewalkCornerNode.position),
        mode: 'walk',
      });
      const isDowntown = (xIndex === 1 || xIndex === 2) && (yIndex === 1 || yIndex === 2);
      const isPark = (xIndex === 0 && yIndex === 0) || (xIndex === 3 && yIndex === 3);

      blocks.push({
        id: blockId,
        center: { x, y },
        entranceNodeId,
        footprint: BLOCK_FOOTPRINT,
        rotationY: blockIndex % 2 === 0 ? 0 : Math.PI / 2,
        kind: isDowntown ? 'work' : isPark ? 'park' : 'housing',
      });
    }
  }

  return {
    nodes,
    edges,
    stops,
    signals,
    blocks,
    bounds: { minX: -20, minY: -20, maxX: 20, maxY: 20 },
  };
}

/** Returns a map node by its grid coordinates. */
function nodeAt(
  xIndex: number,
  yIndex: number,
  routeLayout: readonly (typeof STOP_LAYOUT)[number][],
): MapNode | undefined {
  const x = ROAD_COORDINATES[xIndex];
  const y = ROAD_COORDINATES[yIndex];
  const stopIndex = routeLayout.findIndex((stop) => stop.x === x && stop.y === y);

  if (x === undefined || y === undefined) {
    return undefined;
  }

  return {
    id: `junction-${xIndex}-${yIndex}`,
    position: { x, y },
    kind: stopIndex >= 0 ? 'stop' : 'road',
  };
}

/** Adds two directed road lanes between neighboring junctions. */
function addRoadPair(edges: MapEdge[], from?: MapNode, to?: MapNode): void {
  if (!from || !to) {
    return;
  }

  const length = distance(from.position, to.position);

  edges.push({
    id: `road-${from.id}-${to.id}`,
    from: from.id,
    to: to.id,
    length,
    mode: 'road',
    laneOffset: 0.56,
    laneWidth: 0.72,
  });
  edges.push({
    id: `road-${to.id}-${from.id}`,
    from: to.id,
    to: from.id,
    length,
    mode: 'road',
    laneOffset: 0.56,
    laneWidth: 0.72,
  });
}

/** Adds side-offset sidewalks and explicit crossing nodes around the road grid. */
function addSidewalkGraph(nodes: MapNode[], edges: MapEdge[]): void {
  for (let yIndex = 0; yIndex < ROAD_COORDINATES.length; yIndex++) {
    for (let xIndex = 0; xIndex < ROAD_COORDINATES.length; xIndex++) {
      const x = ROAD_COORDINATES[xIndex];
      const y = ROAD_COORDINATES[yIndex];

      if (x === undefined || y === undefined) {
        continue;
      }

      nodes.push({
        id: `crossing-${xIndex}-${yIndex}`,
        position: { x, y },
        kind: 'crossing',
      });
      for (const sideX of [-1, 1]) {
        for (const sideY of [-1, 1]) {
          nodes.push({
            id: sidewalkCornerId(xIndex, yIndex, sideX, sideY),
            position: { x: x + sideX * 1.6, y: y + sideY * 1.6 },
            kind: 'sidewalk',
          });
        }
      }
    }
  }

  for (let yIndex = 0; yIndex < ROAD_COORDINATES.length; yIndex++) {
    for (let xIndex = 0; xIndex < ROAD_COORDINATES.length; xIndex++) {
      const x = ROAD_COORDINATES[xIndex];
      const y = ROAD_COORDINATES[yIndex];

      if (x === undefined || y === undefined) {
        continue;
      }

      const crossingId = `crossing-${xIndex}-${yIndex}`;
      const crossingNode = nodeById(nodes, crossingId);

      if (!crossingNode) {
        continue;
      }

      for (const sideX of [-1, 1]) {
        addWalkPair(
          edges,
          crossingNode,
          nodeById(nodes, sidewalkCornerId(xIndex, yIndex, sideX, -1)),
        );
        addWalkPair(
          edges,
          crossingNode,
          nodeById(nodes, sidewalkCornerId(xIndex, yIndex, sideX, 1)),
        );
      }

      if (xIndex + 1 < ROAD_COORDINATES.length) {
        for (const sideY of [-1, 1]) {
          addWalkPair(
            edges,
            nodeById(nodes, sidewalkCornerId(xIndex, yIndex, 1, sideY)),
            nodeById(nodes, sidewalkCornerId(xIndex + 1, yIndex, -1, sideY)),
          );
        }
      }
      if (yIndex + 1 < ROAD_COORDINATES.length) {
        for (const sideX of [-1, 1]) {
          addWalkPair(
            edges,
            nodeById(nodes, sidewalkCornerId(xIndex, yIndex, sideX, 1)),
            nodeById(nodes, sidewalkCornerId(xIndex, yIndex + 1, sideX, -1)),
          );
        }
      }
    }
  }
}

/** Returns the canonical curb node ID for one corner of a junction. */
function sidewalkCornerId(xIndex: number, yIndex: number, sideX: number, sideY: number): string {
  const horizontal = sideX < 0 ? 'west' : 'east';
  const vertical = sideY < 0 ? 'south' : 'north';
  return `sidewalk-corner-${xIndex}-${yIndex}-${horizontal}-${vertical}`;
}

/** Returns a previously added map node by its stable ID. */
function nodeById(nodes: readonly MapNode[], id: string): MapNode | undefined {
  return nodes.find((node) => node.id === id);
}

/** Adds bidirectional pedestrian links between sidewalk/crossing nodes. */
function addWalkPair(edges: MapEdge[], from?: MapNode, to?: MapNode): void {
  if (!from || !to) {
    return;
  }

  const length = distance(from.position, to.position);
  edges.push({ id: `walk-${from.id}-${to.id}`, from: from.id, to: to.id, length, mode: 'walk' });
  edges.push({ id: `walk-${to.id}-${from.id}`, from: to.id, to: from.id, length, mode: 'walk' });
}

/** Finds the nearest road coordinate to a block center. */
function nearestCoordinate(value: number, coordinates: readonly number[]): number {
  let nearest = coordinates[0] ?? 0;

  for (const candidate of coordinates) {
    if (Math.abs(candidate - value) < Math.abs(nearest - value)) {
      nearest = candidate;
    }
  }

  return nearest;
}

/** Returns straight-line distance between planar positions. */
function distance(left: Point2, right: Point2): number {
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  return Math.sqrt(dx * dx + dy * dy);
}
