import { relation } from '@forge-ecs/core';
export const WaitingAt = relation({ onTargetDelete: 'remove' });
export const OnBus = relation({ many: true, onTargetDelete: 'remove' });
