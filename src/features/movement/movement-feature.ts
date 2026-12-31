import { copyPositionHistorySystem } from './systems/copy-position-history-system';
import { copyRotationHistorySystem } from './systems/copy-rotation-history-system';
import { createFeature } from '@forge-ecs/core';
import { Position, PreviousPosition, PreviousRotation, Rotation } from '@forge-ecs/movement';

/** Registers the descriptors owned by this City domain. */
export const CityMovementFeature = createFeature({
  registerTypes(ecs) {
    ecs.types
      .component(Position)
      .component(PreviousPosition)
      .component(Rotation)
      .component(PreviousRotation);
  },
  registerSystems(ecs) {
    ecs.systems.addUpdate(copyPositionHistorySystem, 20);
    ecs.systems.addUpdate(copyRotationHistorySystem, 20);
  },
});
