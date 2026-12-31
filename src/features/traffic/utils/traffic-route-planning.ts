/** Minimal directed road-edge shape used by seeded route planning. */
export interface RoadGraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

/** A reachable seeded destination and its shortest directed route. */
export interface RoadDestinationPlan {
  readonly goalNodeId: string;
  readonly edgeIds: readonly string[];
  readonly hopDistance: number;
}

/** Chooses a reachable seeded junction goal and a shortest directed route to it. */
export function chooseRoadDestinationPlan(
  edges: readonly RoadGraphEdge[],
  currentEdge: RoadGraphEdge,
  random: () => number,
): RoadDestinationPlan | undefined {
  const outgoingByNode = new Map<string, RoadGraphEdge[]>();
  for (const edge of edges) {
    const outgoing = outgoingByNode.get(edge.from) ?? [];
    outgoing.push(edge);
    outgoingByNode.set(edge.from, outgoing);
  }
  for (const outgoing of outgoingByNode.values()) {
    outgoing.sort((left, right) => compareIds(left.id, right.id));
  }

  interface SearchState {
    readonly previousNodeId: string;
    readonly nodeId: string;
    readonly edgeIds: readonly string[];
    readonly distance: number;
  }
  const queue: SearchState[] = [
    {
      previousNodeId: currentEdge.from,
      nodeId: currentEdge.to,
      edgeIds: [],
      distance: 0,
    },
  ];
  const visited = new Set([`${currentEdge.from}\u0000${currentEdge.to}`]);
  const destinations = new Map<string, SearchState>();

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const state = queue[cursor];
    if (!state) {
      continue;
    }
    const outgoing = outgoingByNode.get(state.nodeId) ?? [];
    const alternatives = outgoing.filter((edge) => edge.to !== state.previousNodeId);
    const candidates = alternatives.length > 0 ? alternatives : outgoing;
    for (const edge of candidates) {
      const stateKey = `${state.nodeId}\u0000${edge.to}`;
      if (visited.has(stateKey)) {
        continue;
      }
      visited.add(stateKey);
      const nextState: SearchState = {
        previousNodeId: state.nodeId,
        nodeId: edge.to,
        edgeIds: [...state.edgeIds, edge.id],
        distance: state.distance + 1,
      };
      queue.push(nextState);
      const existing = destinations.get(edge.to);
      if (!existing || nextState.distance < existing.distance) {
        destinations.set(edge.to, nextState);
      }
    }
  }

  const reachable = [...destinations.values()];
  if (reachable.length === 0) {
    return undefined;
  }
  const maxDistance = Math.max(...reachable.map((destination) => destination.distance));
  const sample = random();
  const normalizedSample = Number.isFinite(sample) ? Math.max(0, Math.min(0.999999999, sample)) : 0;
  const targetDistance = 1 + Math.floor(normalizedSample * maxDistance);
  const layer = reachable.filter((destination) => destination.distance === targetDistance);
  const destinationSample = random();
  const normalizedDestination = Number.isFinite(destinationSample)
    ? Math.max(0, Math.min(0.999999999, destinationSample))
    : 0;
  const destination = layer[Math.floor(normalizedDestination * layer.length)];
  return destination
    ? {
        goalNodeId: destination.nodeId,
        edgeIds: [currentEdge.id, ...destination.edgeIds],
        hopDistance: destination.distance,
      }
    : undefined;
}

/** Chooses a seeded outgoing road edge and avoids an immediate U-turn when possible. */
export function chooseNextRoadEdge(
  outgoingEdges: readonly RoadGraphEdge[],
  currentNodeId: string,
  previousNodeId: string | undefined,
  random: () => number,
): RoadGraphEdge | undefined {
  const outgoing = outgoingEdges
    .filter((edge) => edge.from === currentNodeId)
    .slice()
    .sort((left, right) => compareIds(left.id, right.id));
  const alternatives =
    previousNodeId === undefined ? outgoing : outgoing.filter((edge) => edge.to !== previousNodeId);
  const candidates = alternatives.length > 0 ? alternatives : outgoing;
  if (candidates.length === 0) {
    return undefined;
  }
  const sample = random();
  const normalizedSample = Number.isFinite(sample) ? Math.max(0, Math.min(0.999999999, sample)) : 0;
  const index = Math.floor(normalizedSample * candidates.length);
  return candidates[index];
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
