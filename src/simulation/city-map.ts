import type {
  CityBlockRecord,
  CityMap,
  CrosswalkRecord,
  MapEdge,
  MapNode,
  Point2,
  StopRecord,
} from '../shared/contracts';

const ROAD_COORDINATES = [-16, -8, 0, 8, 16] as const;
const BLOCK_COORDINATES = [-12, -4, 4, 12] as const;
const BLOCK_FOOTPRINT = { width: 4, depth: 4 } as const;
const STOP_LAYOUT = [
  { id: 'stop-southwest', name: 'Southwest Terminal', distance: 20.8, base: false },
  { id: 'stop-south', name: 'South Promenade', distance: 28.4, base: true },
  { id: 'stop-east', name: 'East Market', distance: 60.4, base: true },
  { id: 'stop-northeast', name: 'North Square', distance: 84.8, base: false },
  { id: 'stop-north', name: 'North Promenade', distance: 92.4, base: true },
  { id: 'stop-northwest', name: 'West Park', distance: 124.4, base: true },
] as const;

/** Creates a walkable four-by-four grid with a four- or six-stop loop. */
export function createFixedCityMap(stopCount: 4 | 6 = 6): CityMap {
  const routeLayout: readonly (typeof STOP_LAYOUT)[number][] =
    stopCount === 4 ? STOP_LAYOUT.filter((stop) => stop.base) : STOP_LAYOUT;
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const stops: StopRecord[] = [];
  const crosswalks: CrosswalkRecord[] = [];
  const blocks: CityBlockRecord[] = [];

  for (let yIndex = 0; yIndex < ROAD_COORDINATES.length; yIndex++) {
    for (let xIndex = 0; xIndex < ROAD_COORDINATES.length; xIndex++) {
      const x = ROAD_COORDINATES[xIndex];
      const y = ROAD_COORDINATES[yIndex];

      if (x === undefined || y === undefined) {
        continue;
      }

      nodes.push({
        id: `junction-${xIndex}-${yIndex}`,
        position: { x, y },
        kind: 'road',
      });
    }
  }

  for (let yIndex = 0; yIndex < ROAD_COORDINATES.length; yIndex++) {
    for (let xIndex = 0; xIndex < ROAD_COORDINATES.length; xIndex++) {
      const current = nodeAt(xIndex, yIndex);

      if (!current) {
        continue;
      }

      if (xIndex + 1 < ROAD_COORDINATES.length) {
        addRoadPair(edges, current, nodeAt(xIndex + 1, yIndex));
      }
      if (yIndex + 1 < ROAD_COORDINATES.length) {
        addRoadPair(edges, current, nodeAt(xIndex, yIndex + 1));
      }
    }
  }

  addSidewalkGraph(nodes, edges, crosswalks);

  for (let index = 0; index < routeLayout.length; index++) {
    const layout = routeLayout[index];

    if (!layout) {
      continue;
    }

    const position = loopPosition(layout.distance);
    const platformPosition = rightCurbPosition(layout.distance);
    const nodeId = `bus-stop-${layout.id}`;
    const platformNodeId = `platform-${layout.id}`;
    const platformNode: MapNode = {
      id: platformNodeId,
      position: platformPosition,
      kind: 'sidewalk',
    };
    const nextJunction = nextLoopJunction(layout.distance);
    const crosswalkId = `crosswalk-${nextJunction.xIndex}-${nextJunction.yIndex}-${approachSide(layout.distance)}`;
    const next = routeLayout[(index + 1) % routeLayout.length];

    if (!next) {
      continue;
    }

    nodes.push({ id: nodeId, position, kind: 'stop' });
    nodes.push(platformNode);
    connectPlatformToCurb(nodes, edges, platformNode);

    stops.push({
      id: layout.id,
      name: layout.name,
      nodeId,
      platformNodeId,
      position,
      platformPosition,
      routeIndex: index,
      crosswalkId,
    });
    const segment = loopSegment(layout.distance, next.distance);
    edges.push({
      id: `bus-${layout.id}-${next.id}`,
      from: nodeId,
      to: `bus-stop-${next.id}`,
      length: polylineLength(segment),
      via: segment.slice(1, -1),
      mode: 'bus',
    });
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
    crosswalks,
    blocks,
    bounds: { minX: -20, minY: -20, maxX: 20, maxY: 20 },
  };
}

/** Returns a map node by its grid coordinates. */
function nodeAt(xIndex: number, yIndex: number): MapNode | undefined {
  const x = ROAD_COORDINATES[xIndex];
  const y = ROAD_COORDINATES[yIndex];

  if (x === undefined || y === undefined) {
    return undefined;
  }

  return {
    id: `junction-${xIndex}-${yIndex}`,
    position: { x, y },
    kind: 'road',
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

/** Adds side-offset sidewalks and four crosswalks around every junction. */
function addSidewalkGraph(nodes: MapNode[], edges: MapEdge[], crosswalks: CrosswalkRecord[]): void {
  for (let yIndex = 0; yIndex < ROAD_COORDINATES.length; yIndex++) {
    for (let xIndex = 0; xIndex < ROAD_COORDINATES.length; xIndex++) {
      const x = ROAD_COORDINATES[xIndex];
      const y = ROAD_COORDINATES[yIndex];

      if (x === undefined || y === undefined) {
        continue;
      }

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

      if (yIndex > 0) {
        addCrosswalk(
          nodes,
          edges,
          crosswalks,
          sidewalkCornerId(xIndex, yIndex, -1, -1),
          sidewalkCornerId(xIndex, yIndex, 1, -1),
          `crosswalk-${xIndex}-${yIndex}-south`,
        );
      }
      if (yIndex + 1 < ROAD_COORDINATES.length) {
        addCrosswalk(
          nodes,
          edges,
          crosswalks,
          sidewalkCornerId(xIndex, yIndex, -1, 1),
          sidewalkCornerId(xIndex, yIndex, 1, 1),
          `crosswalk-${xIndex}-${yIndex}-north`,
        );
      }
      if (xIndex > 0) {
        addCrosswalk(
          nodes,
          edges,
          crosswalks,
          sidewalkCornerId(xIndex, yIndex, -1, -1),
          sidewalkCornerId(xIndex, yIndex, -1, 1),
          `crosswalk-${xIndex}-${yIndex}-west`,
        );
      }
      if (xIndex + 1 < ROAD_COORDINATES.length) {
        addCrosswalk(
          nodes,
          edges,
          crosswalks,
          sidewalkCornerId(xIndex, yIndex, 1, -1),
          sidewalkCornerId(xIndex, yIndex, 1, 1),
          `crosswalk-${xIndex}-${yIndex}-east`,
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

/** Adds one curb-to-curb crosswalk and the matching pedestrian links. */
function addCrosswalk(
  nodes: readonly MapNode[],
  edges: MapEdge[],
  crosswalks: CrosswalkRecord[],
  fromId: string,
  toId: string,
  id: string,
): void {
  const from = nodeById(nodes, fromId);
  const to = nodeById(nodes, toId);

  if (!from || !to) {
    return;
  }

  const horizontal = Math.abs(to.position.x - from.position.x) > 0;
  crosswalks.push({
    id,
    from: from.position,
    to: to.position,
    width: 2.8,
    orientation: horizontal ? 'horizontal' : 'vertical',
  });
  addWalkPair(edges, from, to, id);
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
function addWalkPair(edges: MapEdge[], from?: MapNode, to?: MapNode, crosswalkId?: string): void {
  if (!from || !to) {
    return;
  }

  const length = distance(from.position, to.position);
  edges.push({
    id: `walk-${from.id}-${to.id}`,
    from: from.id,
    to: to.id,
    length,
    mode: 'walk',
    crosswalkId,
  });
  edges.push({
    id: `walk-${to.id}-${from.id}`,
    from: to.id,
    to: from.id,
    length,
    mode: 'walk',
    crosswalkId,
  });
}

/** Connects an on-curb stop platform to the existing sidewalk nodes on its block side. */
function connectPlatformToCurb(
  nodes: readonly MapNode[],
  edges: MapEdge[],
  platform: MapNode,
): void {
  const horizontal = Math.abs(platform.position.y) > Math.abs(platform.position.x);
  const aligned = nodes
    .filter((node) => node.kind === 'sidewalk' && node.id.startsWith('sidewalk-corner-'))
    .filter((node) =>
      horizontal
        ? Math.abs(node.position.y - platform.position.y) < 0.001
        : Math.abs(node.position.x - platform.position.x) < 0.001,
    )
    .sort(
      (left, right) =>
        distance(left.position, platform.position) - distance(right.position, platform.position),
    )
    .slice(0, 2);

  for (const sidewalkNode of aligned) {
    addWalkPair(edges, platform, sidewalkNode);
  }
}

/** Returns a point on the clockwise outer road loop for an absolute loop distance. */
function loopPosition(loopDistance: number): Point2 {
  const wrapped = ((loopDistance % 128) + 128) % 128;

  if (wrapped < 32) {
    return { x: -16 + wrapped, y: -16 };
  }
  if (wrapped < 64) {
    return { x: 16, y: -16 + wrapped - 32 };
  }
  if (wrapped < 96) {
    return { x: 16 - (wrapped - 64), y: 16 };
  }
  return { x: -16, y: 16 - (wrapped - 96) };
}

/** Returns the right-hand curb position for clockwise traffic. */
function rightCurbPosition(loopDistance: number): Point2 {
  const wrapped = ((loopDistance % 128) + 128) % 128;
  const routePosition = loopPosition(wrapped);

  if (wrapped < 32) {
    return { x: routePosition.x, y: -17.6 };
  }
  if (wrapped < 64) {
    return { x: 17.6, y: routePosition.y };
  }
  if (wrapped < 96) {
    return { x: routePosition.x, y: 17.6 };
  }
  return { x: -17.6, y: routePosition.y };
}

/** Returns the next clockwise junction after a route stop. */
function nextLoopJunction(loopDistance: number): { xIndex: number; yIndex: number } {
  if (loopDistance < 32) {
    return { xIndex: 4, yIndex: 0 };
  }
  if (loopDistance < 64) {
    return { xIndex: 4, yIndex: 4 };
  }
  if (loopDistance < 96) {
    return { xIndex: 0, yIndex: 4 };
  }
  return { xIndex: 0, yIndex: 0 };
}

/** Returns the side crosswalk that the clockwise route approaches before its next junction. */
function approachSide(loopDistance: number): 'west' | 'south' | 'east' | 'north' {
  if (loopDistance < 32) {
    return 'west';
  }
  if (loopDistance < 64) {
    return 'south';
  }
  if (loopDistance < 96) {
    return 'east';
  }
  return 'north';
}

/** Builds the points between two stops along the outer road loop without cutting corners. */
function loopSegment(startDistance: number, endDistance: number): Point2[] {
  let end = endDistance;

  if (end <= startDistance) {
    end += 128;
  }

  const points = [loopPosition(startDistance)];

  for (const cornerDistance of [32, 64, 96, 128, 160, 192, 224]) {
    if (cornerDistance > startDistance && cornerDistance < end) {
      points.push(loopPosition(cornerDistance));
    }
  }
  points.push(loopPosition(end));
  return points;
}

/** Measures the length of a polyline. */
function polylineLength(points: readonly Point2[]): number {
  let length = 0;

  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1];
    const current = points[index];

    if (previous && current) {
      length += distance(previous, current);
    }
  }

  return length;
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
