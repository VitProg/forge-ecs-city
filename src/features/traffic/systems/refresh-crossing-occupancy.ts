import type { SimulationContext } from '../../contracts/context';
import type { CityMap } from '../../../shared/contracts';
import { ResidentData } from '../../pedestrians/components/resident-data';

/** Rebuilds waiting and active occupancy counts for each crosswalk. */
export function refreshCrossingOccupancy(context: SimulationContext): void {
  for (const occupancy of context.crossingOccupancy.values()) {
    occupancy.waitingCount = 0;
    occupancy.crossingCount = 0;
    occupancy.requestCount = 0;
  }

  const requestedCrosswalks: CityMap['crosswalks'][number][] = [];
  const activeCrosswalks: CityMap['crosswalks'][number][] = [];

  for (const residentEntity of context.residentEntities) {
    if (!residentEntity.isAlive) {
      continue;
    }

    const resident = residentEntity.read(ResidentData);
    const occupancy = context.crossingOccupancy.get(resident.crosswalkId);
    if (!occupancy) {
      continue;
    }

    if (resident.stage === 'curb-wait') {
      occupancy.waitingCount++;
      if (resident.curbWaitRemaining <= 0) {
        occupancy.requestCount++;
      }
    } else if (resident.stage === 'crossing') {
      occupancy.crossingCount++;
      occupancy.requestCount++;
    }
  }

  for (const [crosswalkId, occupancy] of context.crossingOccupancy) {
    if (occupancy.requestCount === 0) {
      continue;
    }
    const crosswalk = context.crosswalksById.get(crosswalkId);
    if (!crosswalk) {
      continue;
    }
    requestedCrosswalks.push(crosswalk);
    if (occupancy.crossingCount > 0) {
      activeCrosswalks.push(crosswalk);
    }
  }

  context.requestedCrosswalks = requestedCrosswalks;
  context.activeCrosswalks = activeCrosswalks;
}
