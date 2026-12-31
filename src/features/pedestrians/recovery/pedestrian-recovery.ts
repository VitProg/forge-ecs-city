export const PEDESTRIAN_RECOVERY_STALL_SECONDS = 30;
export const PEDESTRIAN_RECOVERY_FADE_SECONDS = 0.3;
const MINIMUM_PROGRESS_DISTANCE = 0.0001;

export interface PedestrianRecoveryState {
  stalledWalkSeconds: number;
  recoveryFadeRemaining: number;
}

export interface PedestrianRecoveryRouteState extends PedestrianRecoveryState {
  stage: string;
  resumeStage: string;
  crosswalkId: string;
  curbWaitRemaining: number;
  currentNodeId: string;
  nextWalkNodeId: string;
  targetNodeId: string;
  queueSequence: number;
  currentTripOnBus: boolean;
}

export type PedestrianRecoveryStep = 'none' | 'fadeout' | 'relocate';

/** Clears accumulated stall time when an actor has no walking intent. */
export function resetPedestrianStallTimer(state: PedestrianRecoveryState): void {
  state.stalledWalkSeconds = 0;
}

/** Clears stale route, crossing, queue, and transit state after relocating a resident. */
export function resetPedestrianRecoveryRoute(
  state: PedestrianRecoveryRouteState,
  currentNodeId: string,
  nextWalkNodeId: string,
  targetNodeId: string,
): void {
  if (state.stage === 'crossing') {
    state.stage = state.resumeStage;
  }
  state.crosswalkId = '';
  state.curbWaitRemaining = 0;
  state.currentNodeId = currentNodeId;
  state.nextWalkNodeId = nextWalkNodeId;
  state.targetNodeId = targetNodeId;
  state.queueSequence = 0;
  state.currentTripOnBus = false;
  state.stalledWalkSeconds = 0;
  state.recoveryFadeRemaining = 0;
}

/** Advances one walking attempt using simulation time and actual planar displacement. */
export function observePedestrianAttempt(
  state: PedestrianRecoveryState,
  attemptedDistance: number,
  actualDistance: number,
  dtSeconds: number,
): PedestrianRecoveryStep {
  if (state.recoveryFadeRemaining > 0) {
    state.recoveryFadeRemaining = Math.max(0, state.recoveryFadeRemaining - Math.max(0, dtSeconds));
    return state.recoveryFadeRemaining === 0 ? 'relocate' : 'none';
  }

  if (dtSeconds <= 0 || attemptedDistance <= MINIMUM_PROGRESS_DISTANCE) {
    return 'none';
  }

  if (actualDistance > MINIMUM_PROGRESS_DISTANCE) {
    state.stalledWalkSeconds = 0;
    return 'none';
  }

  state.stalledWalkSeconds += dtSeconds;
  if (state.stalledWalkSeconds < PEDESTRIAN_RECOVERY_STALL_SECONDS) {
    return 'none';
  }

  state.stalledWalkSeconds = 0;
  state.recoveryFadeRemaining = PEDESTRIAN_RECOVERY_FADE_SECONDS;
  return 'fadeout';
}
