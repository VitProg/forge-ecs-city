import { all, type World } from '@forge-ecs/core';
import { ResidentData } from '../components/resident-data';

/** Preserves actor orientation for frame interpolation before movement. */
export function copyResidentRotationSystem(_dt: number, ecs: World): void {
  ecs.query(all(ResidentData)).forEachStableComponents((actor) => {
    actor.previousRotationY = actor.rotationY;
  });
}
