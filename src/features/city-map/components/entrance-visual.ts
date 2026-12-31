import { component } from '@forge-ecs/core';

/** Local path and marker geometry owned by one existing block entrance node. */
export interface CityEntranceVisualData {
  readonly entranceNodeId: string;
  readonly blockId: string;
  readonly blockKind: 'housing' | 'work' | 'park';
  readonly accessPathOffsetX: number;
  readonly accessPathOffsetZ: number;
  readonly accessPathLength: number;
  readonly accessPathRotationY: number;
  readonly blockPathOffsetX: number;
  readonly blockPathOffsetZ: number;
  readonly blockPathLength: number;
  readonly blockPathRotationY: number;
}

/** Marks the existing entrance-node entity as owner of its path and optional park marker. */
export const CityEntranceVisual = component<CityEntranceVisualData>(
  () => ({
    entranceNodeId: '',
    blockId: '',
    blockKind: 'housing',
    accessPathOffsetX: 0,
    accessPathOffsetZ: 0,
    accessPathLength: 0,
    accessPathRotationY: 0,
    blockPathOffsetX: 0,
    blockPathOffsetZ: 0,
    blockPathLength: 0,
    blockPathRotationY: 0,
  }),
  { name: 'CityEntranceVisual' },
);
