import type { CityMap } from '../../../shared/contracts';

interface WalkingRouteIndex {
  distance(fromId: string, toId: string): number;
  path(fromId: string, toId: string): readonly string[];
}

interface QueueEntry {
  readonly nodeId: string;
  readonly distance: number;
  readonly insertionOrder: number;
}

interface SearchTree {
  readonly distances: ReadonlyMap<string, number>;
  readonly predecessors: ReadonlyMap<string, string>;
}

/** Creates a per-world shortest-path index for a static pedestrian graph. */
export function createWalkingRouteIndex(map: CityMap): WalkingRouteIndex {
  const adjacency = new Map<string, CityMap['edges'][number][]>();
  for (const node of map.nodes) {
    adjacency.set(node.id, []);
  }
  for (const edge of map.edges) {
    if (edge.mode !== 'walk') {
      continue;
    }
    let outgoing = adjacency.get(edge.from);
    if (!outgoing) {
      outgoing = [];
      adjacency.set(edge.from, outgoing);
    }
    outgoing.push(edge);
  }

  const trees = new Map<string, SearchTree>();
  const paths = new Map<string, Map<string, readonly string[]>>();

  const getTree = (sourceId: string): SearchTree => {
    const cached = trees.get(sourceId);
    if (cached) {
      return cached;
    }

    const distances = new Map<string, number>([[sourceId, 0]]);
    const predecessors = new Map<string, string>();
    const insertionOrders = new Map<string, number>([[sourceId, 0]]);
    const settled = new Set<string>();
    let nextInsertionOrder = 1;
    const heap: QueueEntry[] = [{ nodeId: sourceId, distance: 0, insertionOrder: 0 }];

    while (heap.length > 0) {
      const current = popMin(heap);
      if (settled.has(current.nodeId)) {
        continue;
      }
      if (current.distance !== distances.get(current.nodeId)) {
        continue;
      }
      settled.add(current.nodeId);

      for (const edge of adjacency.get(current.nodeId) ?? []) {
        if (settled.has(edge.to)) {
          continue;
        }
        const candidateDistance = current.distance + edge.length;
        const knownDistance = distances.get(edge.to) ?? Number.POSITIVE_INFINITY;
        if (candidateDistance < knownDistance) {
          let insertionOrder = insertionOrders.get(edge.to);
          if (insertionOrder === undefined) {
            insertionOrder = nextInsertionOrder;
            nextInsertionOrder += 1;
            insertionOrders.set(edge.to, insertionOrder);
          }
          distances.set(edge.to, candidateDistance);
          predecessors.set(edge.to, current.nodeId);
          push(heap, {
            nodeId: edge.to,
            distance: candidateDistance,
            insertionOrder,
          });
        }
      }
    }

    const tree = { distances, predecessors };
    trees.set(sourceId, tree);
    return tree;
  };

  const distance = (fromId: string, toId: string): number => {
    return getTree(fromId).distances.get(toId) ?? Number.POSITIVE_INFINITY;
  };

  const path = (fromId: string, toId: string): readonly string[] => {
    let sourcePaths = paths.get(fromId);
    if (!sourcePaths) {
      sourcePaths = new Map<string, readonly string[]>();
      paths.set(fromId, sourcePaths);
    }
    const cached = sourcePaths.get(toId);
    if (cached) {
      return cached;
    }
    if (fromId === toId) {
      const sameNode = [fromId];
      sourcePaths.set(toId, sameNode);
      return sameNode;
    }

    const tree = getTree(fromId);
    if (!tree.distances.has(toId)) {
      const unreachable: readonly string[] = [];
      sourcePaths.set(toId, unreachable);
      return unreachable;
    }

    const result: string[] = [];
    let nodeId: string | undefined = toId;
    while (nodeId !== undefined) {
      result.push(nodeId);
      if (nodeId === fromId) {
        break;
      }
      nodeId = tree.predecessors.get(nodeId);
    }
    if (result[result.length - 1] !== fromId) {
      result.length = 0;
    } else {
      result.reverse();
    }
    sourcePaths.set(toId, result);
    return result;
  };

  return { distance, path };
}

function push(heap: QueueEntry[], entry: QueueEntry): void {
  heap.push(entry);
  let childIndex = heap.length - 1;
  while (childIndex > 0) {
    const parentIndex = Math.floor((childIndex - 1) / 2);
    const parent = heap[parentIndex];
    if (!parent || compareEntries(parent, entry) <= 0) {
      break;
    }
    heap[childIndex] = parent;
    childIndex = parentIndex;
  }
  heap[childIndex] = entry;
}

function popMin(heap: QueueEntry[]): QueueEntry {
  const minimum = heap[0];
  if (!minimum) {
    throw new RangeError('Cannot pop an empty walking-route queue');
  }
  const last = heap.pop();
  if (!last || heap.length === 0) {
    return minimum;
  }
  let parentIndex = 0;
  while (true) {
    const leftIndex = parentIndex * 2 + 1;
    if (leftIndex >= heap.length) {
      break;
    }
    const rightIndex = leftIndex + 1;
    let childIndex = leftIndex;
    const left = heap[leftIndex];
    const right = heap[rightIndex];
    if (right && left && compareEntries(right, left) < 0) {
      childIndex = rightIndex;
    }
    const child = heap[childIndex];
    if (!child || compareEntries(last, child) <= 0) {
      break;
    }
    heap[parentIndex] = child;
    parentIndex = childIndex;
  }
  heap[parentIndex] = last;
  return minimum;
}

function compareEntries(left: QueueEntry, right: QueueEntry): number {
  if (left.distance < right.distance) {
    return -1;
  }
  if (left.distance > right.distance) {
    return 1;
  }
  return left.insertionOrder - right.insertionOrder;
}
