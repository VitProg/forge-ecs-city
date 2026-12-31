import type { World } from '@forge-ecs/core';
import { Position } from '@forge-ecs/movement';
import type { SimulationContext } from '../../contracts/context';
import { OnBus } from '../relations/passenger-relations';

/** Positions passengers around the current ECS position of their bus. */
export function syncPassengersToBuses(context: SimulationContext, world: World): void {
  for (const busEntity of context.busEntities) {
    if (!busEntity.isAlive) {
      continue;
    }

    const busPosition = busEntity.read(Position);
    const passengers = world.sources(OnBus, busEntity);

    for (let index = 0; index < passengers.length; index += 1) {
      const passenger = passengers[index];
      if (!passenger) {
        continue;
      }

      const angle = (index / Math.max(1, passengers.length)) * Math.PI * 2;
      const passengerPosition = passenger.ref(Position);
      passengerPosition.x = busPosition.x + Math.cos(angle) * 0.28;
      passengerPosition.y = busPosition.y + Math.sin(angle) * 0.28;
    }
  }
}
