import { ResidentData } from '../components/resident-data';
import type { PedestrianRuntimeContext } from '../pedestrian-runtime-contract';
export function syncResidentSpatialIndex(context: PedestrianRuntimeContext): void {
  for (const resident of context.residentEntities) {
    if (resident.isAlive && resident.read(ResidentData).recoveryFadeRemaining <= 0) {
      context.spatial.update(resident);
    }
  }
}
