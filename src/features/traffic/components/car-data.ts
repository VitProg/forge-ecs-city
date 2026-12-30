import { component } from '@forge-ecs/core';
import type { VehicleWaitReason } from '../../../shared/contracts';
import type { CardinalDirection } from '../../../simulation/traffic-policy';
export const CarData = component(() => ({
  speedMultiplier: 1,
  roadEdgeId: '',
  nextRoadEdgeId: '',
  previousNodeId: '',
  edgeProgress: 0,
  lane: 0,
  stopped: false,
  yielding: false,
  waitReason: undefined as VehicleWaitReason | undefined,
  deadlockReleaseTick: -1,
  arrivalTick: -1,
  stallSinceTick: -1,
  reservationNodeId: '',
  reservationGranted: false,
  reservationApproach: 'north' as CardinalDirection,
  reservationExit: 'north' as CardinalDirection,
  insideJunction: false,
  turnProgress: -1,
  rotationY: 0,
  previousRotationY: 0,
}));
