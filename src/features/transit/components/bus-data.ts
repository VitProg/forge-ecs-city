import { component } from '@forge-ecs/core';
import type { VehicleWaitReason } from '../../../shared/contracts';
import type { CardinalDirection } from '../../../simulation/traffic-policy';
export const BusData = component(() => ({
  routeIndex: 0,
  nextRouteIndex: 1,
  edgeProgress: 0,
  dwellRemaining: 0,
  atStop: true,
  yielding: false,
  waitReason: undefined as VehicleWaitReason | undefined,
  deadlockReleaseTick: -1,
  rotationY: 0,
  previousRotationY: 0,
  arrivalTick: -1,
  stallSinceTick: -1,
  reservationNodeId: '',
  reservationGranted: false,
  reservationApproach: 'north' as CardinalDirection,
  reservationExit: 'north' as CardinalDirection,
  reservationDistance: 0,
  insideJunction: false,
}));
