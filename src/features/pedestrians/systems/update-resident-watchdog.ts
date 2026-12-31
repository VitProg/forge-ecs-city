import { all, type World } from '@forge-ecs/core';
import { Position } from '@forge-ecs/movement';
import type { CityMap } from '../../../shared/contracts';
import type { PedestrianRuntimeContext } from '../pedestrian-runtime-contract';
import { getResidentWalkPath, distance } from '../utils/pedestrian-routes';
export function updateResidentWaitWatchdog(
  context: PedestrianRuntimeContext,
  _map: CityMap,
  dt: number,
  world: World,
): void {
  world.query(all(Position)).forEachColumns((ids, position) => {
    const x = position.x;
    const y = position.y;
    for (const id of ids) {
      const row = context.residentRows.get(id);
      if (!row) {
        continue;
      }
      const entity = row.entity;
      const resident = row.data;
      const walking =
        resident.stage === 'walking-to-stop' ||
        resident.stage === 'walking-to-destination' ||
        resident.stage === 'crossing';
      const path = walking ? getResidentWalkPath(context, resident) : [];
      const from = context.nodesById.get(path[0] ?? '');
      const to = context.nodesById.get(path[1] ?? '');
      const length = from && to ? Math.max(0.0001, distance(from.position, to.position)) : 1;
      const progress =
        from && to
          ? ((x[id] - from.position.x) * (to.position.x - from.position.x) +
              (y[id] - from.position.y) * (to.position.y - from.position.y)) /
            length
          : 0;
      context.waitWatchdog.observe(
        entity.id,
        walking
          ? resident.currentNodeId + '>' + (to?.id ?? resident.targetNodeId)
          : resident.stage + ':' + resident.currentNodeId,
        progress,
        dt,
        !walking,
      );
    }
  });
}
