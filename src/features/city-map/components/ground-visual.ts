import { component } from '@forge-ecs/core';

/** ECS-owned dimensions for the single ground plane of one City map. */
export interface CityGroundVisualData {
  readonly width: number;
  readonly depth: number;
}

/** Marks the map-owned ground plane presentation entity. */
export const CityGroundVisual = component<CityGroundVisualData>(() => ({ width: 0, depth: 0 }), {
  name: 'CityGroundVisual',
});
