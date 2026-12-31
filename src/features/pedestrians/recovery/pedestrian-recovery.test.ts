import { describe, expect, it } from 'vitest';
import {
  observePedestrianAttempt,
  PEDESTRIAN_RECOVERY_FADE_SECONDS,
  PEDESTRIAN_RECOVERY_STALL_SECONDS,
  resetPedestrianRecoveryRoute,
  resetPedestrianStallTimer,
} from './pedestrian-recovery';

describe('pedestrian emergency recovery timing', () => {
  it('starts a 300 ms fade after 30 seconds of attempted motion without displacement', () => {
    const state = { stalledWalkSeconds: 0, recoveryFadeRemaining: 0 };

    for (let frame = 0; frame < 899; frame += 1) {
      expect(observePedestrianAttempt(state, 0.02, 0, 1 / 30)).toBe('none');
    }

    expect(state.stalledWalkSeconds).toBeCloseTo(899 / 30, 8);
    expect(state.stalledWalkSeconds).toBeLessThan(PEDESTRIAN_RECOVERY_STALL_SECONDS);
    expect(observePedestrianAttempt(state, 0.02, 0, 1 / 30)).toBe('fadeout');
    expect(state.recoveryFadeRemaining).toBe(PEDESTRIAN_RECOVERY_FADE_SECONDS);
  });

  it('resets the stall timer after actual displacement and ignores zero simulation time', () => {
    const state = { stalledWalkSeconds: 29, recoveryFadeRemaining: 0 };

    expect(observePedestrianAttempt(state, 0.02, 0.001, 1 / 30)).toBe('none');
    expect(state.stalledWalkSeconds).toBe(0);
    expect(observePedestrianAttempt(state, 0.02, 0, 0)).toBe('none');
    expect(state.stalledWalkSeconds).toBe(0);
  });

  it('clears accumulated stall time when walking intent stops', () => {
    const state = { stalledWalkSeconds: 18, recoveryFadeRemaining: 0 };

    resetPedestrianStallTimer(state);

    expect(state.stalledWalkSeconds).toBe(0);
    expect(observePedestrianAttempt(state, 0, 0, 10)).toBe('none');
  });

  it('finishes the fade before requesting relocation', () => {
    const state = {
      stalledWalkSeconds: 0,
      recoveryFadeRemaining: PEDESTRIAN_RECOVERY_FADE_SECONDS,
    };

    expect(observePedestrianAttempt(state, 0, 0, 0.1)).toBe('none');
    expect(state.recoveryFadeRemaining).toBeCloseTo(0.2, 8);
    expect(observePedestrianAttempt(state, 0, 0, 0.2)).toBe('relocate');
    expect(state.recoveryFadeRemaining).toBe(0);
  });

  it('clears crossing, queue, route, bus, and fade state when recovery relocates a resident', () => {
    const state = {
      stalledWalkSeconds: 30,
      recoveryFadeRemaining: 0,
      stage: 'crossing',
      resumeStage: 'walking-to-destination',
      crosswalkId: 'crosswalk-7',
      curbWaitRemaining: 0.4,
      currentNodeId: 'old-sidewalk',
      nextWalkNodeId: 'old-next',
      targetNodeId: 'old-target',
      queueSequence: 14,
      currentTripOnBus: true,
    };

    resetPedestrianRecoveryRoute(state, 'free-sidewalk', 'next-sidewalk', 'destination');

    expect(state).toMatchObject({
      stage: 'walking-to-destination',
      crosswalkId: '',
      curbWaitRemaining: 0,
      currentNodeId: 'free-sidewalk',
      nextWalkNodeId: 'next-sidewalk',
      targetNodeId: 'destination',
      queueSequence: 0,
      currentTripOnBus: false,
      stalledWalkSeconds: 0,
      recoveryFadeRemaining: 0,
    });
  });
});
