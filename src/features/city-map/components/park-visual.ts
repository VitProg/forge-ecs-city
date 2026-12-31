import { component } from '@forge-ecs/core';

/** ECS-owned size and block identity for one park model root. */
export interface CityParkVisualData {
  readonly blockId: string;
  readonly width: number;
  readonly depth: number;
}

/** Describes the visual owned by a single park block entity. */
export const CityParkVisual = component<CityParkVisualData>(
  () => ({ blockId: '', width: 0, depth: 0 }),
  { name: 'CityParkVisual' },
);
