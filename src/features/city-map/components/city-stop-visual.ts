import { component } from '@forge-ecs/core';

/** Stop shelter presentation data attached to the existing platform-node entity. */
export interface CityStopVisualData {
  readonly stopId: string;
  readonly rotationY: number;
}

/** Identifies the stop prefab owned by an existing platform node. */
export const CityStopVisual = component<CityStopVisualData>(() => ({ stopId: '', rotationY: 0 }), {
  name: 'CityStopVisual',
});
