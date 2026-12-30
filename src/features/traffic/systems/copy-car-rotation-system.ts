import { all, type World } from '@forge-ecs/core';
import { CarData } from '../components/car-data';

/** Preserves actor orientation for frame interpolation before movement. */
export function copyCarRotationSystem(_dt: number, ecs: World): void {
  ecs.query(all(CarData)).forEachStableComponents((actor) => {
    actor.previousRotationY = actor.rotationY;
  });
}
