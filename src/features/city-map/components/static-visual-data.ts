import { component } from '@forge-ecs/core';

/** Logical static model data owned by a map-block ECS entity. */
export type CityStaticVisualData =
  | {
      readonly kind: 'house';
      readonly blockId: string;
      readonly width: number;
      readonly depth: number;
      readonly height: number;
      readonly wallColor: number;
      readonly rotationY: number;
      readonly doorX?: number;
      readonly doorZ?: number;
      readonly doorRotationY?: number;
    }
  | {
      readonly kind: 'office';
      readonly role: 'volume' | 'entry';
      readonly blockId: string;
      readonly width: number;
      readonly depth: number;
      readonly height: number;
      readonly wallColor: number;
      readonly rotationY: number;
    }
  | {
      readonly kind: 'tree';
      readonly blockId: string;
      readonly scale: number;
    };

/** Static house/office/tree identity and prefab parameters associated with a map block. */
export const CityStaticVisual = component<CityStaticVisualData>(
  () => ({
    kind: 'tree',
    blockId: '',
    scale: 1,
  }),
  { name: 'CityStaticVisual' },
);
