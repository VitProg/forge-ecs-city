import { copyPositionHistorySystem } from './systems/copy-position-history-system';
import { createFeature } from '@forge-ecs/core';
import { Position, PreviousPosition } from './components/position';

/** Registers the descriptors owned by this City domain. */
export const CityMovementFeature = createFeature({
  registerTypes(ecs) {
    ecs.types.component(Position).component(PreviousPosition);
  },
  registerSystems(ecs) {
    ecs.systems.addUpdate(copyPositionHistorySystem, 20);
  },
});
