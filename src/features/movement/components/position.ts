import { F32, numericComponent } from '@forge-ecs/core';

// Local City descriptors until the shared movement package is integrated.
export const Position = numericComponent({ x: F32, y: F32 });
export const PreviousPosition = numericComponent({ x: F32, y: F32 });
