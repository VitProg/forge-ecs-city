import type { CrosswalkRecord, MapEdge, MapNode } from '../../../shared/contracts';
import type { CityMapGenerationProgress } from './fixed-city-map';

export interface ParkRegion {
  readonly xIndex: number;
  readonly yIndex: number;
  readonly widthCells: number;
  readonly heightCells: number;
  readonly sourceIds: readonly string[];
}

interface GenerationProgressState {
  operationsCompleted: number;
  phase: string;
  phaseOperationsCompleted: number;
}

/** Builds exact seeded park singletons and merged regions without overlap. */
export function chooseParkRegions(citySize: number, seed: number): readonly ParkRegion[] {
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
export function* removeMergedRoadConnectors(
  nodes: MapNode[],
  nodeIndex: Map<string, MapNode>,
  edges: MapEdge[],
  crosswalks: CrosswalkRecord[],
  regions: readonly ParkRegion[],
  progress: GenerationProgressState,
  recordGenerationOperation: (
    state: GenerationProgressState,
    phase: string,
  ) => Generator<CityMapGenerationProgress, void, void>,
): Generator<CityMapGenerationProgress, void, void> {
  const removedRoadEdges = new Set<string>();
  const removedCrosswalks = new Set<string>();

  for (const region of regions) {
    for (let x = region.xIndex + 1; x < region.xIndex + region.widthCells; x++) {
      for (let y = region.yIndex; y < region.yIndex + region.heightCells; y++) {
        removedRoadEdges.add(`road-junction-${x}-${y}-junction-${x}-${y + 1}`);
        removedRoadEdges.add(`road-junction-${x}-${y + 1}-junction-${x}-${y}`);
        removedCrosswalks.add(`crosswalk-${x}-${y}-north`);
        removedCrosswalks.add(`crosswalk-${x}-${y + 1}-south`);
        yield* recordGenerationOperation(progress, 'park-road-removal-plan');
      }
    }
    for (let y = region.yIndex + 1; y < region.yIndex + region.heightCells; y++) {
      for (let x = region.xIndex; x < region.xIndex + region.widthCells; x++) {
        removedRoadEdges.add(`road-junction-${x}-${y}-junction-${x + 1}-${y}`);
        removedRoadEdges.add(`road-junction-${x + 1}-${y}-junction-${x}-${y}`);
        removedCrosswalks.add(`crosswalk-${x}-${y}-east`);
        removedCrosswalks.add(`crosswalk-${x + 1}-${y}-west`);
        yield* recordGenerationOperation(progress, 'park-road-removal-plan');
      }
    }
  }

  for (let index = crosswalks.length - 1; index >= 0; index--) {
    if (removedCrosswalks.has(crosswalks[index]!.id)) {
      crosswalks.splice(index, 1);
    }
    yield* recordGenerationOperation(progress, 'park-crosswalk-cleanup');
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
    yield* recordGenerationOperation(progress, 'park-edge-cleanup');
  }

  const roadNodeIds = new Set<string>();
  for (const edge of edges) {
    if (edge.mode === 'road') {
      roadNodeIds.add(edge.from);
      roadNodeIds.add(edge.to);
    }
    yield* recordGenerationOperation(progress, 'park-road-reachability');
  }
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index]!;
    if (node.kind === 'road' && !roadNodeIds.has(node.id)) {
      nodes.splice(index, 1);
      nodeIndex.delete(node.id);
    }
    yield* recordGenerationOperation(progress, 'park-node-cleanup');
  }
}
