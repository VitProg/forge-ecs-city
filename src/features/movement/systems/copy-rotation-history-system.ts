import { all, type World } from '@forge-ecs/core';
import { PreviousRotation, Rotation } from '@forge-ecs/movement';

/** Preserves shared orientation for interpolation before vehicle movement. */
export function copyRotationHistorySystem(_dt: number, world: World): void {
  world.query(all(Rotation, PreviousRotation)).forEachColumns((_ids, rotation, previous) => {
    for (const id of _ids) {
      previous.angle[id] = rotation.angle[id];
    }
  });
}
