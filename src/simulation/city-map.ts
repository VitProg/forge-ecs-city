import type {
  CityBlockRecord,
  CityMap,
  CrosswalkRecord,
  MapEdge,
  MapNode,
  Point2,
  StopRecord,
} from '../shared/contracts';

interface ParkRegion {
  readonly xIndex: number;
  readonly yIndex: number;
  readonly widthCells: number;
  readonly heightCells: number;
  readonly sourceIds: readonly string[];
}

/** Creates a deterministic walkable city grid with a clockwise bus loop. */
export function createFixedCityMap(
  stopCount: number = 6,
  citySize: 4 | 6 | 8 = 4,
  seed: number = 23,
): CityMap {
  if ((stopCount !== 4 && stopCount !== 6) || stopCount > citySize * 2) {
    throw new RangeError(`Unsupported stop count ${stopCount} for city size ${citySize}`);
  }

  const roadCoordinates = Array.from(
    { length: citySize + 1 },
    (_, index) => (index - citySize / 2) * 8,
  );
  const blockCoordinates = Array.from(
    { length: citySize },
    (_, index) => roadCoordinates[index]! + 4,
  );
  const extent = citySize * 4;
  const loopLength = extent * 8;
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const stops: StopRecord[] = [];
  const crosswalks: CrosswalkRecord[] = [];
  const blocks: CityBlockRecord[] = [];

  for (let yIndex = 0; yIndex < roadCoordinates.length; yIndex++) {
    for (let xIndex = 0; xIndex < roadCoordinates.length; xIndex++) {
      const x = roadCoordinates[xIndex]!;
      const y = roadCoordinates[yIndex]!;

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

  for (let yIndex = 0; yIndex < roadCoordinates.length; yIndex++) {
    for (let xIndex = 0; xIndex < roadCoordinates.length; xIndex++) {
      const current = mapNodeAt(xIndex, yIndex, roadCoordinates);

      if (!current) {
        continue;
      }

      if (xIndex + 1 < roadCoordinates.length) {
        addRoadPair(edges, current, mapNodeAt(xIndex + 1, yIndex, roadCoordinates));
      }
      if (yIndex + 1 < roadCoordinates.length) {
        addRoadPair(edges, current, mapNodeAt(xIndex, yIndex + 1, roadCoordinates));
      }
    }
  }

  addSizedSidewalkGraph(nodes, edges, crosswalks, roadCoordinates);

  const loopPositions = Array.from({ length: stopCount }, (_, index) => ({
    id: `stop-${index + 1}`,
    name: `Stop ${index + 1}`,
    // Keep the platform on a full curb segment before the next clockwise crossing.
    distance:
      (4 + Math.round((extent * 0.37 + (loopLength * index) / stopCount - 4) / 8) * 8) % loopLength,
  }));
  const routeLayout = [loopPositions[0]!, ...loopPositions.slice(1).reverse()];
  for (let index = 0; index < routeLayout.length; index++) {
    const layout = routeLayout[index]!;
    const position = sizedLoopPosition(layout.distance, extent);
    const platformPosition = sizedRightCurbPosition(layout.distance, extent);
    const nodeId = `bus-stop-${layout.id}`;
    const platformNodeId = `platform-${layout.id}`;
    const platformNode: MapNode = {
      id: platformNodeId,
      position: platformPosition,
      kind: 'sidewalk',
    };
    const nextJunction = sizedPreviousJunction(layout.distance, extent, citySize);
    const crosswalkId = `crosswalk-${nextJunction.xIndex}-${nextJunction.yIndex}-${nextJunction.side}`;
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
    const segment = sizedLoopSegment(next.distance, layout.distance, extent).reverse();
    edges.push({
      id: `bus-${layout.id}-${next.id}`,
      from: nodeId,
      to: `bus-stop-${next.id}`,
      length: polylineLength(segment),
      via: segment.slice(1, -1),
      mode: 'bus',
    });
  }

  const parkRegions = chooseParkRegions(citySize, seed);
  const mergedRegions = parkRegions.filter(
    (region) => region.widthCells > 1 || region.heightCells > 1,
  );
  removeMergedRoadConnectors(nodes, edges, crosswalks, mergedRegions);
  const mergedIds = new Set(mergedRegions.flatMap((region) => region.sourceIds));
  const parkSingleIds = new Set(
    parkRegions
      .filter((region) => region.widthCells === 1 && region.heightCells === 1)
      .flatMap((region) => region.sourceIds),
  );
  for (let yIndex = 0; yIndex < blockCoordinates.length; yIndex++) {
    for (let xIndex = 0; xIndex < blockCoordinates.length; xIndex++) {
      const x = blockCoordinates[xIndex]!;
      const y = blockCoordinates[yIndex]!;

      if (x === undefined || y === undefined) {
        continue;
      }

      const blockIndex = yIndex * blockCoordinates.length + xIndex;
      const blockId = `block-${xIndex}-${yIndex}`;
      if (
        mergedIds.has(blockId) &&
        !mergedRegions.some((region) => region.xIndex === xIndex && region.yIndex === yIndex)
      ) {
        continue;
      }
      const mergedRegion = mergedRegions.find(
        (region) => region.xIndex === xIndex && region.yIndex === yIndex,
      );
      const widthCells = mergedRegion?.widthCells ?? 1;
      const heightCells = mergedRegion?.heightCells ?? 1;
      const blockWidth = widthCells * 8 - 4;
      const blockDepth = heightCells * 8 - 4;
      const center = {
        x: x + (widthCells - 1) * 4,
        y: y + (heightCells - 1) * 4,
      };
      const mergedRightXIndex = xIndex + widthCells;
      const nearestRoadX = mergedRegion
        ? roadCoordinates[mergedRightXIndex]!
        : nearestCoordinate(center.x, roadCoordinates);
      const nearestRoadY = nearestCoordinate(center.y, roadCoordinates);
      const xDirection = mergedRegion ? 1 : Math.sign(nearestRoadX - x) || 1;
      const entrancePosition = {
        x: center.x + xDirection * (blockWidth / 2 + 0.12),
        y: center.y,
      };
      const entranceNodeId = `entrance-${blockId}`;
      const sidewalkNodeId = `sidewalk-${blockId}`;
      const sideX = mergedRegion ? -1 : Math.sign(x - nearestRoadX) || 1;
      const sideY = Math.sign(y - nearestRoadY) || 1;
      const sidewalkPosition = {
        x: nearestRoadX + sideX * 1.6,
        y,
      };
      const junctionXIndex = roadCoordinates.indexOf(nearestRoadX);
      const junctionYIndex = roadCoordinates.indexOf(nearestRoadY);
      const sidewalkCorner = sidewalkCornerId(junctionXIndex, junctionYIndex, sideX, sideY);
      const sidewalkCornerNode = nodeById(nodes, sidewalkCorner);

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
      const isDowntown =
        xIndex >= citySize / 2 - 1 &&
        xIndex <= citySize / 2 &&
        yIndex >= citySize / 2 - 1 &&
        yIndex <= citySize / 2;
      const isPark = parkSingleIds.has(blockId) || mergedRegion !== undefined;
      const entranceNodeIds = [entranceNodeId];

      if (isPark) {
        entranceNodeIds.push(
          ...addParkSideEntrances(
            nodes,
            edges,
            blockId,
            center,
            blockWidth,
            blockDepth,
            xIndex,
            mergedRightXIndex,
            yIndex,
            yIndex + heightCells,
            roadCoordinates,
            entrancePosition,
          ),
        );

        const interiorNodeId = `park-center-${blockId}`;
        nodes.push({ id: interiorNodeId, position: center, kind: 'sidewalk' });
        for (const parkEntranceNodeId of entranceNodeIds) {
          const parkEntrance = nodeById(nodes, parkEntranceNodeId);
          const interior = nodeById(nodes, interiorNodeId);
          addWalkPair(edges, parkEntrance, interior);
        }
      }

      blocks.push({
        id: blockId,
        center,
        entranceNodeId,
        ...(isPark ? { entranceNodeIds } : {}),
        footprint: { width: blockWidth, depth: blockDepth },
        rotationY: mergedRegion ? 0 : blockIndex % 2 === 0 ? 0 : Math.PI / 2,
        kind: isPark ? 'park' : isDowntown ? 'work' : 'housing',
        mergedFrom: mergedRegion?.sourceIds,
      });
    }
  }

  // A central merged park may occupy every original downtown cell.
  // Keep nearby workplaces so every map can create complete resident journeys.
  if (!blocks.some((block) => block.kind === 'work')) {
    const workplaces = blocks
      .map((block, index) => ({ block, index }))
      .filter(({ block }) => block.kind === 'housing')
      .sort((left, right) => {
        return (
          Math.hypot(left.block.center.x, left.block.center.y) -
            Math.hypot(right.block.center.x, right.block.center.y) ||
          left.block.id.localeCompare(right.block.id)
        );
      })
      .slice(0, 4);
    for (const { block, index } of workplaces) {
      blocks[index] = { ...block, kind: 'work' };
    }
  }

  return {
    citySize,
    seed,
    nodes,
    edges,
    stops,
    crosswalks,
    blocks,
    bounds: { minX: -extent - 4, minY: -extent - 4, maxX: extent + 4, maxY: extent + 4 },
  };
}

/** Creates the indexed junction node used by the parameterized grid. */
function mapNodeAt(
  xIndex: number,
  yIndex: number,
  coordinates: readonly number[],
): MapNode | undefined {
  const x = coordinates[xIndex];
  const y = coordinates[yIndex];
  return x === undefined || y === undefined
    ? undefined
    : { id: `junction-${xIndex}-${yIndex}`, position: { x, y }, kind: 'road' };
}

/** Adds sidewalk corners, continuous curb links, and crossings at real road approaches. */
function addSizedSidewalkGraph(
  nodes: MapNode[],
  edges: MapEdge[],
  crosswalks: CrosswalkRecord[],
  coordinates: readonly number[],
): void {
  for (let y = 0; y < coordinates.length; y++) {
    for (let x = 0; x < coordinates.length; x++) {
      for (const sx of [-1, 1])
        for (const sy of [-1, 1]) {
          nodes.push({
            id: sidewalkCornerId(x, y, sx, sy),
            position: { x: coordinates[x]! + sx * 1.6, y: coordinates[y]! + sy * 1.6 },
            kind: 'sidewalk',
          });
        }
    }
  }
  for (let y = 0; y < coordinates.length; y++) {
    for (let x = 0; x < coordinates.length; x++) {
      const junctionId = `junction-${x}-${y}`;
      if (x > 0)
        addCrosswalk(
          nodes,
          edges,
          crosswalks,
          sidewalkCornerId(x, y, -1, -1),
          sidewalkCornerId(x, y, -1, 1),
          `crosswalk-${x}-${y}-west`,
          junctionId,
        );
      if (x + 1 < coordinates.length)
        addCrosswalk(
          nodes,
          edges,
          crosswalks,
          sidewalkCornerId(x, y, 1, -1),
          sidewalkCornerId(x, y, 1, 1),
          `crosswalk-${x}-${y}-east`,
          junctionId,
        );
      if (y > 0)
        addCrosswalk(
          nodes,
          edges,
          crosswalks,
          sidewalkCornerId(x, y, -1, -1),
          sidewalkCornerId(x, y, 1, -1),
          `crosswalk-${x}-${y}-south`,
          junctionId,
        );
      if (y + 1 < coordinates.length)
        addCrosswalk(
          nodes,
          edges,
          crosswalks,
          sidewalkCornerId(x, y, -1, 1),
          sidewalkCornerId(x, y, 1, 1),
          `crosswalk-${x}-${y}-north`,
          junctionId,
        );
      if (x + 1 < coordinates.length)
        for (const sy of [-1, 1])
          addWalkPair(
            edges,
            nodeById(nodes, sidewalkCornerId(x, y, 1, sy)),
            nodeById(nodes, sidewalkCornerId(x + 1, y, -1, sy)),
          );
      if (y + 1 < coordinates.length)
        for (const sx of [-1, 1])
          addWalkPair(
            edges,
            nodeById(nodes, sidewalkCornerId(x, y, sx, 1)),
            nodeById(nodes, sidewalkCornerId(x, y + 1, sx, -1)),
          );
    }
  }
}

/** Adds side entrances and their curbside walk links for one park block. */
function addParkSideEntrances(
  nodes: MapNode[],
  edges: MapEdge[],
  blockId: string,
  center: Point2,
  width: number,
  depth: number,
  leftXIndex: number,
  rightXIndex: number,
  bottomYIndex: number,
  topYIndex: number,
  roadCoordinates: readonly number[],
  primaryEntrancePosition: Point2,
): string[] {
  const leftX = roadCoordinates[leftXIndex]!;
  const rightX = roadCoordinates[rightXIndex]!;
  const bottomY = roadCoordinates[bottomYIndex]!;
  const topY = roadCoordinates[topYIndex]!;
  const westCorners: string[] = [];
  const eastCorners: string[] = [];
  const southCorners: string[] = [];
  const northCorners: string[] = [];

  for (let yIndex = bottomYIndex; yIndex <= topYIndex; yIndex++) {
    const sideYs = yIndex === bottomYIndex ? [1] : yIndex === topYIndex ? [-1] : [-1, 1];
    for (const sideY of sideYs) {
      westCorners.push(sidewalkCornerId(leftXIndex, yIndex, 1, sideY));
      eastCorners.push(sidewalkCornerId(rightXIndex, yIndex, -1, sideY));
    }
  }
  for (let xIndex = leftXIndex; xIndex <= rightXIndex; xIndex++) {
    const sideXs = xIndex === leftXIndex ? [1] : xIndex === rightXIndex ? [-1] : [-1, 1];
    for (const sideX of sideXs) {
      southCorners.push(sidewalkCornerId(xIndex, bottomYIndex, sideX, 1));
      northCorners.push(sidewalkCornerId(xIndex, topYIndex, sideX, -1));
    }
  }
  const sideLayouts = [
    {
      name: 'west',
      entrance: { x: center.x - width / 2 - 0.12, y: center.y },
      sidewalk: { x: leftX + 1.6, y: center.y },
      corners: westCorners,
    },
    {
      name: 'east',
      entrance: { x: center.x + width / 2 + 0.12, y: center.y },
      sidewalk: { x: rightX - 1.6, y: center.y },
      corners: eastCorners,
    },
    {
      name: 'south',
      entrance: { x: center.x, y: center.y - depth / 2 - 0.12 },
      sidewalk: { x: center.x, y: bottomY + 1.6 },
      corners: southCorners,
    },
    {
      name: 'north',
      entrance: { x: center.x, y: center.y + depth / 2 + 0.12 },
      sidewalk: { x: center.x, y: topY - 1.6 },
      corners: northCorners,
    },
  ] as const;
  const entranceIds: string[] = [];

  for (const side of sideLayouts) {
    if (distance(side.entrance, primaryEntrancePosition) < 0.05) {
      continue;
    }

    const entranceId = `entrance-${blockId}-${side.name}`;
    const sidewalkNodeId = `sidewalk-${blockId}-${side.name}`;
    const entrance: MapNode = { id: entranceId, position: side.entrance, kind: 'entrance' };
    const sidewalk: MapNode = {
      id: sidewalkNodeId,
      position: side.sidewalk,
      kind: 'sidewalk',
    };
    nodes.push(entrance, sidewalk);
    addWalkPair(edges, entrance, sidewalk);
    for (const cornerId of side.corners) {
      addWalkPair(edges, sidewalk, nodeById(nodes, cornerId));
    }
    entranceIds.push(entranceId);
  }

  return entranceIds;
}

/** Builds exact seeded park singletons and merged regions without overlap. */
function chooseParkRegions(citySize: number, seed: number): readonly ParkRegion[] {
  const singletonCoordinates: readonly (readonly [number, number])[] =
    citySize === 4
      ? [
          [0, 0],
          [3, 3],
        ]
      : citySize === 6
        ? [
            [0, 0],
            [5, 0],
            [0, 5],
            [5, 5],
          ]
        : [
            [0, 0],
            [7, 0],
            [0, 7],
            [7, 7],
            [3, 0],
            [4, 7],
          ];
  const pairCoordinates: readonly (readonly [number, number])[] =
    citySize === 4
      ? [[1, Math.abs(Math.trunc(seed)) % 2 === 0 ? 1 : 2]]
      : citySize === 6
        ? [
            [1, 0],
            [3, 5],
          ]
        : [
            [1, 0],
            [5, 0],
            [1, 7],
            [5, 7],
          ];
  const squareCoordinates: readonly (readonly [number, number])[] =
    citySize === 4
      ? []
      : citySize === 6
        ? [[2, 2]]
        : [
            [2, 2],
            [5, 5],
          ];
  const flipX = (Math.abs(Math.trunc(seed)) & 1) !== 0;
  const flipY = (Math.abs(Math.trunc(seed)) & 2) !== 0;
  const regions: ParkRegion[] = [];
  const addRegion = (x: number, y: number, widthCells: number, heightCells: number): void => {
    const transformedX = flipX ? citySize - x - widthCells : x;
    const transformedY = flipY ? citySize - y - heightCells : y;
    const sourceIds: string[] = [];
    for (let row = transformedY; row < transformedY + heightCells; row++) {
      for (let column = transformedX; column < transformedX + widthCells; column++) {
        sourceIds.push(`block-${column}-${row}`);
      }
    }
    regions.push({
      xIndex: transformedX,
      yIndex: transformedY,
      widthCells,
      heightCells,
      sourceIds,
    });
  };

  for (const [x, y] of singletonCoordinates) addRegion(x, y, 1, 1);
  for (const [x, y] of pairCoordinates) addRegion(x, y, 2, 1);
  for (const [x, y] of squareCoordinates) addRegion(x, y, 2, 2);

  const occupiedCells = new Set<string>();
  for (const region of regions) {
    for (const sourceId of region.sourceIds) {
      if (occupiedCells.has(sourceId)) {
        throw new Error(`Overlapping park region at ${sourceId}`);
      }
      occupiedCells.add(sourceId);
    }
  }

  return regions;
}

/** Removes park-internal road edges and turns now-roadless zebra links into paths. */
function removeMergedRoadConnectors(
  nodes: MapNode[],
  edges: MapEdge[],
  crosswalks: CrosswalkRecord[],
  regions: readonly ParkRegion[],
): void {
  const removedRoadEdges = new Set<string>();
  const removedCrosswalks = new Set<string>();

  for (const region of regions) {
    for (let x = region.xIndex + 1; x < region.xIndex + region.widthCells; x++) {
      for (let y = region.yIndex; y < region.yIndex + region.heightCells; y++) {
        removedRoadEdges.add(`road-junction-${x}-${y}-junction-${x}-${y + 1}`);
        removedRoadEdges.add(`road-junction-${x}-${y + 1}-junction-${x}-${y}`);
        removedCrosswalks.add(`crosswalk-${x}-${y}-north`);
        removedCrosswalks.add(`crosswalk-${x}-${y + 1}-south`);
      }
    }
    for (let y = region.yIndex + 1; y < region.yIndex + region.heightCells; y++) {
      for (let x = region.xIndex; x < region.xIndex + region.widthCells; x++) {
        removedRoadEdges.add(`road-junction-${x}-${y}-junction-${x + 1}-${y}`);
        removedRoadEdges.add(`road-junction-${x + 1}-${y}-junction-${x}-${y}`);
        removedCrosswalks.add(`crosswalk-${x}-${y}-east`);
        removedCrosswalks.add(`crosswalk-${x + 1}-${y}-west`);
      }
    }
  }

  for (let index = crosswalks.length - 1; index >= 0; index--) {
    if (removedCrosswalks.has(crosswalks[index]!.id)) {
      crosswalks.splice(index, 1);
    }
  }
  for (let index = edges.length - 1; index >= 0; index--) {
    const edge = edges[index]!;
    if (edge.mode === 'road' && removedRoadEdges.has(edge.id)) {
      edges.splice(index, 1);
    } else if (
      edge.mode === 'walk' &&
      edge.crosswalkId &&
      removedCrosswalks.has(edge.crosswalkId)
    ) {
      edges[index] = {
        id: `walk-park-path-${edge.from}-${edge.to}`,
        from: edge.from,
        to: edge.to,
        length: edge.length,
        mode: 'walk',
      };
    }
  }

  const roadNodeIds = new Set(
    edges.filter((edge) => edge.mode === 'road').flatMap((edge) => [edge.from, edge.to]),
  );
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index]!;
    if (node.kind === 'road' && !roadNodeIds.has(node.id)) {
      nodes.splice(index, 1);
    }
  }
}

/** Returns a clockwise loop position for the selected city size. */
function sizedLoopPosition(loopDistance: number, extent: number): Point2 {
  const perimeter = extent * 8;
  const d = ((loopDistance % perimeter) + perimeter) % perimeter;
  if (d < extent * 2) return { x: -extent + d, y: -extent };
  if (d < extent * 4) return { x: extent, y: -extent + d - extent * 2 };
  if (d < extent * 6) return { x: extent - (d - extent * 4), y: extent };
  return { x: -extent, y: extent - (d - extent * 6) };
}

/** Returns the right-hand curb position for clockwise traffic. */
function sizedRightCurbPosition(loopDistance: number, extent: number): Point2 {
  const perimeter = extent * 8;
  const d = ((loopDistance % perimeter) + perimeter) % perimeter;
  const point = sizedLoopPosition(d, extent);
  if (d < extent * 2) return { x: point.x, y: -extent - 1.6 };
  if (d < extent * 4) return { x: extent + 1.6, y: point.y };
  if (d < extent * 6) return { x: point.x, y: extent + 1.6 };
  return { x: -extent - 1.6, y: point.y };
}

/** Determines the next clockwise junction and matching crosswalk approach. */
function sizedPreviousJunction(
  distanceOnLoop: number,
  extent: number,
  citySize: number,
): { xIndex: number; yIndex: number; side: 'west' | 'south' | 'east' | 'north' } {
  const d = ((distanceOnLoop % (extent * 8)) + extent * 8) % (extent * 8);
  if (d < extent * 2) {
    return { xIndex: Math.floor(d / 8), yIndex: 0, side: 'east' };
  }
  if (d < extent * 4) {
    return { xIndex: citySize, yIndex: Math.floor((d - extent * 2) / 8), side: 'north' };
  }
  if (d < extent * 6) {
    return { xIndex: citySize - Math.floor((d - extent * 4) / 8), yIndex: citySize, side: 'west' };
  }
  return { xIndex: 0, yIndex: citySize - Math.floor((d - extent * 6) / 8), side: 'south' };
}

/** Builds actual road-aligned polyline points between consecutive stops. */
function sizedLoopSegment(start: number, end: number, extent: number): Point2[] {
  const perimeter = extent * 8;
  const finish = end <= start ? end + perimeter : end;
  const points = [sizedLoopPosition(start, extent)];
  for (let corner = extent * 2; corner < finish; corner += extent * 2)
    if (corner > start) points.push(sizedLoopPosition(corner, extent));
  points.push(sizedLoopPosition(finish, extent));
  return points;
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

/** Adds one curb-to-curb crosswalk and the matching pedestrian links. */
function addCrosswalk(
  nodes: readonly MapNode[],
  edges: MapEdge[],
  crosswalks: CrosswalkRecord[],
  fromId: string,
  toId: string,
  id: string,
  junctionNodeId: string,
): void {
  const from = nodeById(nodes, fromId);
  const to = nodeById(nodes, toId);

  if (!from || !to) {
    return;
  }

  const horizontal = Math.abs(to.position.x - from.position.x) > 0;
  crosswalks.push({
    id,
    junctionNodeId,
    from: from.position,
    to: to.position,
    width: 0.9,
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
