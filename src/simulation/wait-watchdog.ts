interface WaitState {
  marker: string;
  bestProgress: number;
  waitingSeconds: number;
  recoverySeconds: number;
}

/** World-owned emergency recovery for an actor that makes no route progress. */
export interface WaitWatchdog {
  observe(id: number, marker: string, progress: number, dt: number, excluded?: boolean): void;
  isRecovering(id: number): boolean;
}

/** Starts a bounded recovery window after thirty simulation seconds without progress. */
export function createWaitWatchdog(timeoutSeconds = 30, recoverySeconds = 3): WaitWatchdog {
  const actors = new Map<number, WaitState>();
  return {
    observe(id, marker, progress, dt, excluded = false) {
      if (excluded) {
        actors.delete(id);
        return;
      }
      const existing = actors.get(id);
      if (!existing) {
        actors.set(id, { marker, bestProgress: progress, waitingSeconds: 0, recoverySeconds: 0 });
        return;
      }
      existing.recoverySeconds = Math.max(0, existing.recoverySeconds - dt);
      if (existing.marker !== marker || progress > existing.bestProgress + 0.0001) {
        existing.marker = marker;
        existing.bestProgress = progress;
        existing.waitingSeconds = 0;
        return;
      }
      existing.waitingSeconds += dt;
      if (existing.waitingSeconds + 0.000001 >= timeoutSeconds) {
        existing.waitingSeconds = 0;
        existing.recoverySeconds = recoverySeconds;
      }
    },
    isRecovering(id) {
      return (actors.get(id)?.recoverySeconds ?? 0) > 0;
    },
  };
}
