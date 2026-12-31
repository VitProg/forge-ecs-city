import type { Entity, World } from '@forge-ecs/core';
import { Position, PreviousPosition } from '@forge-ecs/movement';
import type { CityMap, Point2 } from '../../../shared/contracts';
import type { SimulationContext } from '../../contracts/context';
import { ResidentData } from '../../pedestrians/components/resident-data';
import { BusData } from '../components/bus-data';
import { OnBus, WaitingAt } from '../relations/passenger-relations';

/** A free sidewalk position for a passenger leaving a bus. */
export interface SafeWalkExitPosition extends Point2 {
  readonly nextNodeId: string;
}

/** Pedestrian policy for finding an available stop exit position. */
export interface BusStopPolicy {
  findSafeWalkExitPosition(
    context: SimulationContext,
    entranceNodeId: string,
    residentEntity: Entity,
  ): SafeWalkExitPosition | undefined;
}

/** Alights arriving passengers, then boards waiting passengers in queue order. */
export function processBusStops(
  context: SimulationContext,
  world: World,
  map: CityMap,
  policy: BusStopPolicy,
): void {
  for (const busEntity of context.busEntities) {
    if (!busEntity.isAlive) {
      continue;
    }
    const bus = busEntity.read(BusData);
    if (!bus.atStop) {
      continue;
    }

    const stop = map.stops[bus.routeIndex];
    if (!stop) {
      continue;
    }
    const stopEntity = context.nodeEntities.get(stop.platformNodeId);
    if (!stopEntity) {
      continue;
    }

    const passengers = world.sources(OnBus, busEntity);
    for (const passenger of passengers) {
      const resident = passenger.ref(ResidentData);
      if (resident.destinationStopIndex !== bus.routeIndex) {
        continue;
      }

      const exit = policy.findSafeWalkExitPosition(context, stop.platformNodeId, passenger);
      if (!exit) {
        continue;
      }
      passenger.unlink(OnBus, busEntity);
      resident.stage = 'walking-to-destination';
      resident.currentNodeId = stop.platformNodeId;
      resident.nextWalkNodeId = exit.nextNodeId;
      resident.targetNodeId = resident.destinationNodeId;
      const platformPosition = passenger.ref(Position);
      platformPosition.x = exit.x;
      platformPosition.y = exit.y;
      passenger.ref(PreviousPosition).x = exit.x;
      passenger.ref(PreviousPosition).y = exit.y;
      resident.transitAlightings++;
      resident.currentTripOnBus = false;
      resident.currentTripAlighted = true;
      context.exposedResidents.push(passenger);
    }

    const occupied = world.sources(OnBus, busEntity).length;
    const waiting = world
      .sources(WaitingAt, stopEntity)
      .slice()
      .sort(
        (left, right) =>
          left.read(ResidentData).queueSequence - right.read(ResidentData).queueSequence,
      );
    let seatsRemaining = Math.max(0, context.runtime.busCapacity - occupied);

    for (const passenger of waiting) {
      if (seatsRemaining <= 0) {
        break;
      }
      const resident = passenger.read(ResidentData);
      if (resident.stage !== 'waiting') {
        continue;
      }
      context.pedestrianQueueSlots.release(stop.id, passenger.id);
      passenger.unlink(WaitingAt, stopEntity);
      passenger.link(OnBus, busEntity);
      const boardingResident = passenger.ref(ResidentData);
      boardingResident.stage = 'riding';
      boardingResident.transitBoardings++;
      boardingResident.currentTripOnBus = true;
      seatsRemaining--;
    }
  }
}
