import { all, type World } from '@forge-ecs/core';
import { Position, PreviousPosition } from '../components/position';

/** Captures numeric positions before any actor moves this tick. */
export function copyPositionHistorySystem(_dt: number, ecs: World): void {
  ecs.query(all(Position, PreviousPosition)).forEachColumns((ids, position, previous) => {
    const x = position.x;
    const y = position.y;
    const previousX = previous.x;
    const previousY = previous.y;
    for (const id of ids) {
      previousX[id] = x[id];
      previousY[id] = y[id];
    }
  });
}
