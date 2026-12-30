import { all, type World } from '@forge-ecs/core';
import { BusData } from '../components/bus-data';

/** Preserves actor orientation for frame interpolation before movement. */
export function copyBusRotationSystem(_dt: number, ecs: World): void {
  ecs.query(all(BusData)).forEachStableComponents((actor) => {
    actor.previousRotationY = actor.rotationY;
  });
}
