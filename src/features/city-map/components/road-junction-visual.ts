import { component } from '@forge-ecs/core';

/** ECS-owned identity for the asphalt fill attached to an existing road node. */
export interface CityRoadJunctionVisualData {
  readonly nodeId: string;
  readonly degree: number;
  readonly cornerOutwardX: -1 | 0 | 1;
  readonly cornerOutwardZ: -1 | 0 | 1;
}

/** Marks an existing road-node entity as the owner of its junction fill prefab. */
export const CityRoadJunctionVisual = component<CityRoadJunctionVisualData>(
  () => ({ nodeId: '', degree: 0, cornerOutwardX: 0, cornerOutwardZ: 0 }),
  { name: 'CityRoadJunctionVisual' },
);
