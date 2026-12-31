import type { CityMap, MapEdge, MapNode, Point2 } from '../../../shared/contracts';
import {
  pedestrianRadius,
  pedestrianSeparation,
  queueSlotPosition,
} from '../utils/pedestrian-crowd';

export type InitialResidentStage = 'walking' | 'waiting' | 'riding' | 'inside-building';

export interface InitialResidentPlacement {
  readonly residentIndex: number;
  readonly stage: InitialResidentStage;
  readonly position: Point2;
  readonly currentNodeId: string;
  readonly targetNodeId: string;
  readonly fromNodeId?: string;
  readonly toNodeId?: string;
  readonly edgeProgress?: number;
  readonly stopIndex?: number;
  readonly busIndex?: number;
  readonly seatIndex?: number;
  readonly routeProgress?: number;
  readonly queueSlotIndex?: number;
  readonly buildingBlockId?: string;
  readonly dwellSeconds?: number;
  /** Shared physical and rendered body radius in world units. */
  readonly radius: number;
}

export interface InitialResidentPlacementOptions {
  readonly busCount?: number;
  readonly busCapacity?: number;
}

interface OccupiedPoint {
  readonly position: Point2;
  readonly radius: number;
}

/** Creates deterministic, spatially spread startup placements on the current city graph. */
export function createInitialResidentPlacements(
  map: CityMap,
  residentCount: number,
  seed: number,
  options: InitialResidentPlacementOptions = {},
): InitialResidentPlacement[] {
  const count = Math.max(0, Math.floor(residentCount));
  if (count === 0) {
    return [];
  }

  const busCount = Math.max(0, Math.floor(options.busCount ?? 0));
  const busCapacity = Math.max(0, Math.floor(options.busCapacity ?? 0));
  const walkEdges = map.edges
    .filter((edge) => edge.mode === 'walk' && !edge.crosswalkId && edge.length > 0.001)
    .sort((left, right) => left.id.localeCompare(right.id));
  const busEdges = map.edges.filter((edge) => edge.mode === 'bus');
  const stops = [...map.stops].sort((left, right) => left.routeIndex - right.routeIndex);
  const buildings = map.blocks.filter((block) => block.kind !== 'park');
  const placements: InitialResidentPlacement[] = [];
  const occupied: OccupiedPoint[] = [];
  const queueCounts = new Map<string, number>();
  const desiredWaiting =
    stops.length > 0 && busCount > 0 && busCapacity > 0 ? Math.round(count * 0.2) : 0;
  const desiredRiding =
    busEdges.length > 0 ? Math.min(Math.round(count * 0.1), busCount * busCapacity) : 0;
  const desiredInside = buildings.length > 0 ? Math.round(count * 0.15) : 0;
  const stageByResident = createStageAssignments(
    count,
    seed,
    desiredWaiting,
    desiredRiding,
    desiredInside,
  );
  let waitingPlaced = 0;
  let ridingPlaced = 0;
  let insidePlaced = 0;
  let nextBusSeat = 0;

  for (let residentIndex = 0; residentIndex < count; residentIndex++) {
    const radius = pedestrianRadius(seed, map.nodes.length + residentIndex);
    const desiredStage = stageByResident[residentIndex] ?? 'walking';
    let placement: InitialResidentPlacement | undefined;

    if (waitingPlaced < desiredWaiting && desiredStage === 'waiting') {
      placement = createWaitingPlacement(
        map,
        residentIndex,
        radius,
        seed,
        stops,
        queueCounts,
        occupied,
      );
      if (placement) {
        waitingPlaced++;
      }
    }

    if (!placement && ridingPlaced < desiredRiding && desiredStage === 'riding') {
      placement = createRidingPlacement(
        map,
        residentIndex,
        radius,
        seed,
        busEdges,
        nextBusSeat,
        busCapacity,
      );
      if (placement) {
        ridingPlaced++;
        nextBusSeat++;
      }
    }

    if (!placement && insidePlaced < desiredInside && desiredStage === 'inside-building') {
      placement = createInsidePlacement(map, residentIndex, radius, seed, buildings, insidePlaced);
      if (placement) {
        insidePlaced++;
      }
    }

    if (!placement) {
      placement = createWalkingPlacement(map, residentIndex, radius, seed, walkEdges, occupied);
    }

    if (placement) {
      placements.push(placement);
      if (placement.stage === 'walking' || placement.stage === 'waiting') {
        occupied.push({ position: placement.position, radius });
      }
    }
  }

  return placements;
}

function createWalkingPlacement(
  map: CityMap,
  residentIndex: number,
  radius: number,
  seed: number,
  edges: readonly MapEdge[],
  occupied: readonly OccupiedPoint[],
): InitialResidentPlacement | undefined {
  const candidates = stableOrder(edges, seed, residentIndex);
  const fractions = [0.2, 0.38, 0.56, 0.74, 0.86];

  for (const edge of candidates) {
    const from = findNode(map, edge.from);
    const to = findNode(map, edge.to);
    if (!from || !to) {
      continue;
    }
    const direction = stableHash(seed ^ residentIndex, hashText(edge.id)) % 2 === 0 ? 1 : -1;

    for (let offset = 0; offset < fractions.length; offset++) {
      const progress = fractions[(offset + residentIndex) % fractions.length]!;
      const position = interpolate(
        from.position,
        to.position,
        direction > 0 ? progress : 1 - progress,
      );
      if (!hasClearance(position, radius, occupied)) {
        continue;
      }
      const goal = chooseWalkingGoal(map, edge, seed, residentIndex);
      return {
        residentIndex,
        stage: 'walking',
        position,
        currentNodeId: edge.from,
        targetNodeId: goal?.id ?? edge.to,
        fromNodeId: edge.from,
        toNodeId: edge.to,
        edgeProgress: direction > 0 ? progress : 1 - progress,
        radius,
      };
    }
  }

  return undefined;
}

function createWaitingPlacement(
  map: CityMap,
  residentIndex: number,
  radius: number,
  seed: number,
  stops: CityMap['stops'],
  queueCounts: Map<string, number>,
  occupied: readonly OccupiedPoint[],
): InitialResidentPlacement | undefined {
  for (const stop of stableOrder(stops, seed, residentIndex)) {
    const busEdge = map.edges.find((edge) => edge.mode === 'bus' && edge.from === stop.nodeId);
    const tangent = busEdge ? busTangent(map, busEdge) : undefined;
    if (!tangent) {
      continue;
    }
    const queueIndex = queueCounts.get(stop.id) ?? 0;
    const position = queueSlotPosition(stop.platformPosition, tangent, queueIndex, radius, 3.2);
    if (!position || !hasClearance(position, radius, occupied)) {
      continue;
    }
    queueCounts.set(stop.id, queueIndex + 1);
    return {
      residentIndex,
      stage: 'waiting',
      position,
      currentNodeId: stop.platformNodeId,
      targetNodeId: stop.platformNodeId,
      stopIndex: stop.routeIndex,
      queueSlotIndex: queueIndex,
      radius,
    };
  }
  return undefined;
}

function createRidingPlacement(
  map: CityMap,
  residentIndex: number,
  radius: number,
  seed: number,
  busEdges: readonly MapEdge[],
  seatOrdinal: number,
  busCapacity: number,
): InitialResidentPlacement | undefined {
  if (busCapacity < 1 || busEdges.length < 1) {
    return undefined;
  }
  const busIndex = Math.floor(seatOrdinal / busCapacity);
  const seatIndex = seatOrdinal % busCapacity;
  const edge = busEdges[busIndex % busEdges.length]!;
  const destinationStop = map.stops.find((stop) => stop.nodeId === edge.to);
  const from = findNode(map, edge.from);
  const to = findNode(map, edge.to);
  if (!from || !to) {
    return undefined;
  }
  const routeProgress = 0.22 + (stableHash(seed, residentIndex) % 5600) / 10000;
  const position = pointAlongBusEdge(from.position, to.position, edge.via ?? [], routeProgress);
  return {
    residentIndex,
    stage: 'riding',
    position,
    currentNodeId: edge.from,
    targetNodeId: destinationStop?.platformNodeId ?? edge.to,
    fromNodeId: edge.from,
    toNodeId: edge.to,
    busIndex,
    seatIndex,
    stopIndex: destinationStop?.routeIndex,
    routeProgress,
    radius,
  };
}

function createStageAssignments(
  residentCount: number,
  seed: number,
  waitingCount: number,
  ridingCount: number,
  insideCount: number,
): InitialResidentStage[] {
  const orderedResidents = Array.from(
    { length: residentCount },
    (_, residentIndex) => residentIndex,
  ).sort((left, right) => stableHash(seed, left) - stableHash(seed, right));
  const assignments: InitialResidentStage[] = Array.from(
    { length: residentCount },
    () => 'walking',
  );
  let cursor = 0;
  for (let index = 0; index < waitingCount; index++) {
    assignments[orderedResidents[cursor++]!] = 'waiting';
  }
  for (let index = 0; index < ridingCount; index++) {
    assignments[orderedResidents[cursor++]!] = 'riding';
  }
  for (let index = 0; index < insideCount; index++) {
    assignments[orderedResidents[cursor++]!] = 'inside-building';
  }
  return assignments;
}

function chooseWalkingGoal(
  map: CityMap,
  firstEdge: MapEdge,
  seed: number,
  residentIndex: number,
): MapNode | undefined {
  const adjacency = new Map<string, string[]>();
  for (const edge of map.edges) {
    if (edge.mode !== 'walk') {
      continue;
    }
    const neighbors = adjacency.get(edge.from) ?? [];
    neighbors.push(edge.to);
    adjacency.set(edge.from, neighbors);
  }
  const reachable = new Set<string>([firstEdge.to]);
  const queue = [firstEdge.to];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor]!;
    for (const neighbor of adjacency.get(current) ?? []) {
      if (reachable.has(neighbor)) {
        continue;
      }
      reachable.add(neighbor);
      queue.push(neighbor);
    }
  }
  const goals = map.blocks
    .filter((block) => block.kind !== 'park')
    .flatMap((block) => block.entranceNodeIds ?? [block.entranceNodeId])
    .filter((id) => reachable.has(id))
    .map((id) => findNode(map, id))
    .filter((node): node is MapNode => node !== undefined);
  return stableOrder(goals, seed, residentIndex)[0];
}

function createInsidePlacement(
  map: CityMap,
  residentIndex: number,
  radius: number,
  seed: number,
  buildings: CityMap['blocks'],
  insideIndex: number,
): InitialResidentPlacement | undefined {
  if (buildings.length === 0) {
    return undefined;
  }
  const block = stableOrder(buildings, seed, residentIndex)[insideIndex % buildings.length]!;
  const entranceNodeId = block.entranceNodeIds?.[0] ?? block.entranceNodeId;
  const entrance = findNode(map, entranceNodeId);
  if (!entrance) {
    return undefined;
  }
  return {
    residentIndex,
    stage: 'inside-building',
    position: block.center,
    currentNodeId: entranceNodeId,
    targetNodeId: entranceNodeId,
    buildingBlockId: block.id,
    dwellSeconds: 4 + (stableHash(seed ^ 0x7f4a7c15, residentIndex) % 1200) / 100,
    radius,
  };
}

function busTangent(map: CityMap, edge: MapEdge): Point2 | undefined {
  const from = findNode(map, edge.from);
  const first = edge.via?.[0] ?? findNode(map, edge.to)?.position;
  if (!from || !first) {
    return undefined;
  }
  return { x: first.x - from.position.x, y: first.y - from.position.y };
}

function pointAlongBusEdge(
  from: Point2,
  to: Point2,
  via: readonly Point2[],
  progress: number,
): Point2 {
  const points = [from, ...via, to];
  const lengths = points.slice(1).map((point, index) => distance(points[index]!, point));
  const totalLength = lengths.reduce((sum, length) => sum + length, 0);
  let remaining = totalLength * progress;
  for (let index = 0; index < lengths.length; index++) {
    const length = lengths[index]!;
    if (remaining <= length || index === lengths.length - 1) {
      return interpolate(points[index]!, points[index + 1]!, length > 0 ? remaining / length : 0);
    }
    remaining -= length;
  }
  return to;
}

function hasClearance(
  position: Point2,
  radius: number,
  occupied: readonly OccupiedPoint[],
): boolean {
  return occupied.every(
    (other) => distance(position, other.position) >= pedestrianSeparation(radius, other.radius),
  );
}

function findNode(map: CityMap, id: string): MapNode | undefined {
  return map.nodes.find((node) => node.id === id);
}

function stableOrder<T>(items: readonly T[], seed: number, key: number): T[] {
  return items
    .map((item, index) => ({ item, rank: stableHash(seed ^ key, index) }))
    .sort((left, right) => left.rank - right.rank)
    .map(({ item }) => item);
}

function stableHash(seed: number, value: number): number {
  let hash = (Math.trunc(seed) ^ Math.imul(Math.trunc(value), 0x9e3779b1)) >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  return (hash ^ (hash >>> 16)) >>> 0;
}

function hashText(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

function interpolate(from: Point2, to: Point2, amount: number): Point2 {
  return {
    x: from.x + (to.x - from.x) * amount,
    y: from.y + (to.y - from.y) * amount,
  };
}

function distance(left: Point2, right: Point2): number {
  return Math.hypot(left.x - right.x, left.y - right.y);
}
