import {
  defineUtilityAction,
  defineUtilityChannel,
  defineUtilityDomain,
} from '@forge-ecs/utility-ai';
import type { Entity } from '@forge-ecs/core';
import type { TravelMode } from './contracts';
import { ResidentData } from './components/resident-data';
import { TravelUtility } from './components/travel-utility';

/** Utility action that selects walking for a resident. */
const WalkTravelAction = defineUtilityAction({
  name: 'Walk',
  score({ entity }) {
    return entity.read(TravelUtility).walkScore;
  },
  enter({ entity }) {
    applyTravelMode(entity, 'walk');
  },
  update({ entity }) {
    applyTravelMode(entity, 'walk');
  },
});

/** Utility action that selects transit for a resident. */
const BusTravelAction = defineUtilityAction({
  name: 'Bus',
  score({ entity }) {
    return entity.read(TravelUtility).busScore;
  },
  enter({ entity }) {
    applyTravelMode(entity, 'bus');
  },
  update({ entity }) {
    applyTravelMode(entity, 'bus');
  },
});

/** Channel that evaluates resident travel modes every simulation update. */
export const TravelChoiceChannel = defineUtilityChannel({
  name: 'Travel mode',
  actions: [WalkTravelAction, BusTravelAction],
  thinkIntervalSeconds: 0,
  switchThreshold: 0.001,
});

/** Domain for the resident's initial travel-mode decision. */
export const ResidentDomain = defineUtilityDomain({
  name: 'Resident intent',
  channels: [TravelChoiceChannel],
});

export type TravelChoiceChannelType = typeof TravelChoiceChannel;

/** Applies a selected travel mode only while the resident is choosing one. */
export function applyTravelMode(entity: Entity, mode: TravelMode): void {
  const resident = entity.ref(ResidentData);

  if (resident.stage !== 'choosing') {
    return;
  }

  resident.travelMode = mode;

  if (mode === 'bus') {
    resident.targetNodeId = resident.originStopNodeId;
    resident.stage = 'walking-to-stop';
    return;
  }

  resident.targetNodeId = resident.destinationNodeId;
  resident.stage = 'walking-to-destination';
}
