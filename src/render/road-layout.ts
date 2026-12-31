import type { CityMap, MapEdge, MapNode } from '../shared/contracts';

export interface RoadJunction {
  readonly node: MapNode;
  readonly degree: number;
}

export interface SidewalkEndpointTrims {
  readonly from: number;
  readonly to: number;
}

export interface OuterSidewalkCornerSegment {
  readonly id: string;
  readonly nodeId: string;
  readonly outwardX: -1 | 1;
  readonly outwardZ: -1 | 1;
  readonly x: number;
  readonly z: number;
  readonly length: number;
  readonly rotationY: number;
}

export interface OuterSidewalkCornerArcSegment {
  readonly x: number;
  readonly z: number;
  readonly length: number;
  readonly rotationY: number;
}

export const OUTER_SIDEWALK_OFFSET = 1.6;
export const OUTER_SIDEWALK_WIDTH = 0.5;
export const OUTER_SIDEWALK_CORNER_SEGMENT_COUNT = 6;

/** Returns one stable edge for each undirected road segment. */
export function uniqueRoadSegments(map: CityMap): readonly MapEdge[] {
  const segments = new Map<string, MapEdge>();
  const nodeById = new Map(map.nodes.map((node) => [node.id, node]));
  const edges = map.edges.filter((edge) => edge.mode === 'road');
  for (const edge of edges) {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) {
      continue;
    }
    const endpoints = [edge.from, edge.to].sort();
    const key = `${endpoints[0]}-${endpoints[1]}`;
    const previous = segments.get(key);
    if (!previous || edge.id < previous.id) {
      segments.set(key, edge);
    }
  }
  return [...segments.values()].sort((first, second) => first.id.localeCompare(second.id));
}

/** Trims a sidewalk only where another real road approach meets the segment. */
export function sidewalkEndpointTrims(
  map: CityMap,
  segment: MapEdge,
  trimDistance: number,
  sidewalkSide: 1 | -1,
): SidewalkEndpointTrims {
  const nodeById = new Map(map.nodes.map((node) => [node.id, node]));
  const from = nodeById.get(segment.from);
  const to = nodeById.get(segment.to);
  if (!from || !to) {
    return { from: 0, to: 0 };
  }

  const axisX = to.position.x - from.position.x;
  const axisY = to.position.y - from.position.y;
  const axisLength = Math.hypot(axisX, axisY);
  if (axisLength === 0) {
    return { from: 0, to: 0 };
  }

  const normalX = axisY / axisLength;
  const normalY = -axisX / axisLength;
  const hasApproachAcrossSidewalk = (nodeId: string, adjacentId: string): boolean => {
    const node = nodeById.get(nodeId);
    if (!node) {
      return false;
    }
    return map.edges.some((edge) => {
      if (edge.mode !== 'road') {
        return false;
      }
      const neighborId =
        edge.from === nodeId ? edge.to : edge.to === nodeId ? edge.from : undefined;
      if (!neighborId || neighborId === adjacentId) {
        return false;
      }
      const neighbor = nodeById.get(neighborId);
      if (!neighbor) {
        return false;
      }
      const approachX = neighbor.position.x - node.position.x;
      const approachY = neighbor.position.y - node.position.y;
      const approachLength = Math.hypot(approachX, approachY);
      if (approachLength === 0) {
        return false;
      }
      const outwardDot =
        ((approachX * normalX + approachY * normalY) / approachLength) * sidewalkSide;
      return outwardDot > 0.001;
    });
  };

  return {
    from: hasApproachAcrossSidewalk(segment.from, segment.to) ? trimDistance : 0,
    to: hasApproachAcrossSidewalk(segment.to, segment.from) ? trimDistance : 0,
  };
}

/** Builds joined bevel segments only at graph-confirmed outer L corners. */
export function outerSidewalkCornerSegments(
  map: CityMap,
  sidewalkOffset = OUTER_SIDEWALK_OFFSET,
  sidewalkWidth = OUTER_SIDEWALK_WIDTH,
  segmentCount = OUTER_SIDEWALK_CORNER_SEGMENT_COUNT,
): readonly OuterSidewalkCornerSegment[] {
  const roadNodes = map.nodes.filter((node) => node.kind === 'road');
  if (roadNodes.length === 0 || segmentCount < 2) {
    return [];
  }

  const minX = Math.min(...roadNodes.map((node) => node.position.x));
  const maxX = Math.max(...roadNodes.map((node) => node.position.x));
  const minZ = Math.min(...roadNodes.map((node) => node.position.y));
  const maxZ = Math.max(...roadNodes.map((node) => node.position.y));
  const nodeById = new Map(map.nodes.map((node) => [node.id, node]));
  const roadSegments = uniqueRoadSegments(map);
  const segments: OuterSidewalkCornerSegment[] = [];
  const epsilon = 1e-4;

  for (const corner of roadNodes) {
    const outwardX =
      Math.abs(corner.position.x - minX) < epsilon
        ? -1
        : Math.abs(corner.position.x - maxX) < epsilon
          ? 1
          : 0;
    const outwardZ =
      Math.abs(corner.position.y - minZ) < epsilon
        ? -1
        : Math.abs(corner.position.y - maxZ) < epsilon
          ? 1
          : 0;
    if (outwardX === 0 || outwardZ === 0) {
      continue;
    }

    const neighbors = roadSegments
      .filter((edge) => edge.from === corner.id || edge.to === corner.id)
      .map((edge) => nodeById.get(edge.from === corner.id ? edge.to : edge.from))
      .filter((node): node is MapNode => node !== undefined);
    if (neighbors.length !== 2) {
      continue;
    }

    const towardInteriorX = neighbors.some(
      (node) =>
        Math.abs(node.position.y - corner.position.y) < epsilon &&
        (node.position.x - corner.position.x) * outwardX < 0,
    );
    const towardInteriorZ = neighbors.some(
      (node) =>
        Math.abs(node.position.x - corner.position.x) < epsilon &&
        (node.position.y - corner.position.y) * outwardZ < 0,
    );
    if (!towardInteriorX || !towardInteriorZ) {
      continue;
    }

    const arcSegments = outerSidewalkCornerArcSegments(
      outwardX as -1 | 1,
      outwardZ as -1 | 1,
      sidewalkOffset,
      sidewalkWidth,
      segmentCount,
    );
    for (const [index, arc] of arcSegments.entries()) {
      segments.push({
        id: `${corner.id}-${index}`,
        nodeId: corner.id,
        outwardX: outwardX as -1 | 1,
        outwardZ: outwardZ as -1 | 1,
        x: corner.position.x + arc.x,
        z: corner.position.y + arc.z,
        length: arc.length,
        rotationY: arc.rotationY,
      });
    }
  }

  return segments;
}

/** Returns the local bevel meshes used to join one outer sidewalk corner. */
export function outerSidewalkCornerArcSegments(
  outwardX: -1 | 1,
  outwardZ: -1 | 1,
  sidewalkOffset = OUTER_SIDEWALK_OFFSET,
  sidewalkWidth = OUTER_SIDEWALK_WIDTH,
  segmentCount = OUTER_SIDEWALK_CORNER_SEGMENT_COUNT,
): readonly OuterSidewalkCornerArcSegment[] {
  if (segmentCount < 2) {
    return [];
  }
  const arcLength = (Math.PI / 2) * sidewalkOffset;
  const segmentLength = arcLength / segmentCount + sidewalkWidth * 0.12;
  return Array.from({ length: segmentCount }, (_, index) => {
    const startAngle = (index / segmentCount) * (Math.PI / 2);
    const endAngle = ((index + 1) / segmentCount) * (Math.PI / 2);
    const middleAngle = (startAngle + endAngle) / 2;
    const radialX = Math.cos(middleAngle) * outwardX;
    const radialZ = Math.sin(middleAngle) * outwardZ;
    const tangentX = Math.sin(middleAngle) * outwardX;
    const tangentZ = -Math.cos(middleAngle) * outwardZ;
    return {
      x: radialX * sidewalkOffset,
      z: radialZ * sidewalkOffset,
      length: segmentLength,
      rotationY: Math.atan2(tangentZ, tangentX),
    };
  });
}

/** Returns road nodes with at least two distinct road approaches for asphalt fills. */
export function roadJunctions(map: CityMap): readonly RoadJunction[] {
  const nodeById = new Map(map.nodes.map((node) => [node.id, node]));
  const neighbors = new Map<string, Set<string>>();
  for (const edge of map.edges) {
    if (edge.mode !== 'road') {
      continue;
    }
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) {
      continue;
    }
    const fromNeighbors = neighbors.get(edge.from) ?? new Set<string>();
    fromNeighbors.add(edge.to);
    neighbors.set(edge.from, fromNeighbors);
    const toNeighbors = neighbors.get(edge.to) ?? new Set<string>();
    toNeighbors.add(edge.from);
    neighbors.set(edge.to, toNeighbors);
  }
  const result: RoadJunction[] = [];
  for (const [nodeId, adjacent] of neighbors) {
    const node = nodeById.get(nodeId);
    if (node?.kind === 'road' && adjacent.size >= 2) {
      result.push({ node, degree: adjacent.size });
    }
  }
  return result.sort((first, second) => first.node.id.localeCompare(second.node.id));
}

/** Lists sidewalk corner nodes used by actual pedestrian edges. */
export function connectedCornerSidewalkIds(map: CityMap): ReadonlySet<string> {
  const walkNodeIds = new Set<string>();
  for (const edge of map.edges) {
    if (edge.mode === 'walk') {
      walkNodeIds.add(edge.from);
      walkNodeIds.add(edge.to);
    }
  }
  return new Set(
    map.nodes
      .filter(
        (node) =>
          node.kind === 'sidewalk' &&
          node.id.startsWith('sidewalk-corner-') &&
          walkNodeIds.has(node.id),
      )
      .map((node) => node.id),
  );
}
