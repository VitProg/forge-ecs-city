import { component } from '@forge-ecs/core';

/** ECS-owned layout data for all stripe meshes on one crosswalk. */
export interface CityCrosswalkVisualData {
  readonly crosswalkId: string;
  readonly directionX: number;
  readonly directionZ: number;
  readonly crossingLength: number;
  readonly width: number;
  readonly orientation: 'horizontal' | 'vertical';
}

/** Describes the static stripe group owned by one crosswalk entity. */
export const CityCrosswalkVisual = component<CityCrosswalkVisualData>(
  () => ({
    crosswalkId: '',
    directionX: 0,
    directionZ: 0,
    crossingLength: 0,
    width: 0,
    orientation: 'horizontal',
  }),
  { name: 'CityCrosswalkVisual' },
);
