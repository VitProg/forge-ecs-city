import { component } from '@forge-ecs/core';

/** ECS-owned dimensions and placement for one road or sidewalk surface. */
export interface CityRoadSurfaceVisualData {
  readonly kind: 'asphalt' | 'sidewalk';
  readonly roadEdgeId: string;
  readonly side: 'center' | 'left' | 'right';
  readonly length: number;
  readonly width: number;
  readonly thickness: number;
  readonly elevation: number;
  readonly rotationY: number;
}

/** Describes one static surface mesh along a road edge. */
export const CityRoadSurfaceVisual = component<CityRoadSurfaceVisualData>(
  () => ({
    kind: 'asphalt',
    roadEdgeId: '',
    side: 'center',
    length: 0,
    width: 0,
    thickness: 0,
    elevation: 0,
    rotationY: 0,
  }),
  { name: 'CityRoadSurfaceVisual' },
);
