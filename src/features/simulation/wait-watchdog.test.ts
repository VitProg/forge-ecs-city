import { describe, expect, it } from 'vitest';
import { createWaitWatchdog } from './wait-watchdog';

describe('thirty-second route watchdog', () => {
  it('starts recovery after thirty simulation seconds with no route progress', () => {
    const watchdog = createWaitWatchdog();
    watchdog.observe(1, 'crossing', 0, 0);
    for (let tick = 0; tick < 899; tick++) {
      watchdog.observe(1, 'crossing', 0, 1 / 30);
    }
    expect(watchdog.isRecovering(1)).toBe(false);
    watchdog.observe(1, 'crossing', 0, 1 / 30);
    expect(watchdog.isRecovering(1)).toBe(true);
  });

  it('resets the timer on actual progress and ignores back-and-forth position jitter', () => {
    const watchdog = createWaitWatchdog();
    watchdog.observe(1, 'edge', 2, 0);
    watchdog.observe(1, 'edge', 2, 20);
    watchdog.observe(1, 'edge', 3, 0);
    watchdog.observe(1, 'edge', 2.9, 20);
    expect(watchdog.isRecovering(1)).toBe(false);
    watchdog.observe(1, 'edge', 3, 10);
    expect(watchdog.isRecovering(1)).toBe(true);
  });

  it('does not treat scheduled indoor or onboard time as a blocked route', () => {
    const watchdog = createWaitWatchdog();
    watchdog.observe(1, 'building', 0, 60, true);
    expect(watchdog.isRecovering(1)).toBe(false);
    watchdog.observe(1, 'walk', 0, 0);
    watchdog.observe(1, 'walk', 0, 29);
    expect(watchdog.isRecovering(1)).toBe(false);
  });
});

it('does not restart the thirty-second timer for sub-centimeter creeping', () => {
  const watchdog = createWaitWatchdog();
  watchdog.observe(9, 'crowded-crossing', 0, 0);
  for (let second = 1; second <= 30; second++) {
    watchdog.observe(9, 'crowded-crossing', second * 0.001, 1);
  }
  expect(watchdog.isRecovering(9)).toBe(true);
});
