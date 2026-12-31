import { component } from '@forge-ecs/core';

/** ECS-owned identity for the asphalt fill attached to an existing road node. */
export interface CityRoadJunctionVisualData {
  readonly nodeId: string;
  readonly degree: number;
}

/** Marks an existing road-node entity as the owner of its junction fill prefab. */
export const CityRoadJunctionVisual = component<CityRoadJunctionVisualData>(
  () => ({ nodeId: '', degree: 0 }),
  { name: 'CityRoadJunctionVisual' },
);
