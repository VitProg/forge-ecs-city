/** One bounded unit completed by a resumable generation task. */
export interface GenerationWorkProgress {
  readonly phase: string;
  readonly operationsCompleted: number;
  readonly phaseOperationsCompleted: number;
}

/** Limits for one call to a generation task controller's advance function. */
export interface GenerationTaskControllerOptions {
  readonly maxOperationsPerAdvance: number;
  readonly timeBudgetMs?: number;
  readonly now: () => number;
}

/** Read-only task state returned after every advance. */
export interface GenerationTaskSnapshot {
  readonly status: 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
  readonly requestId: number;
  readonly phase?: string;
  readonly operationsCompleted: number;
  readonly phaseOperationsCompleted: number;
  readonly error?: string;
}

/** Functional controller for a resumable generator that owns its partial cleanup. */
export interface GenerationTaskController<Result> {
  start(task: GenerationTaskIterator<Result>): number;
  cancel(): boolean;
  advance(): GenerationTaskSnapshot;
  getProgress(): GenerationTaskSnapshot;
  takeResult(): Result | undefined;
}

/** Generator contract accepted by the budgeted controller. */
export type GenerationTaskIterator<Result> = Generator<GenerationWorkProgress, Result, void>;

/** Creates a reusable, frame-budgeted controller for one task at a time. */
export function createGenerationTaskController<Result>(
  options: GenerationTaskControllerOptions,
): GenerationTaskController<Result> {
  const maxOperationsPerAdvance = options.maxOperationsPerAdvance;
  const timeBudgetMs = options.timeBudgetMs;
  const now = options.now;

  if (!Number.isSafeInteger(maxOperationsPerAdvance) || maxOperationsPerAdvance < 1) {
    throw new RangeError('maxOperationsPerAdvance must be a positive safe integer.');
  }
  if (timeBudgetMs !== undefined && (!Number.isFinite(timeBudgetMs) || timeBudgetMs <= 0)) {
    throw new RangeError('timeBudgetMs must be a positive finite number.');
  }
  if (typeof now !== 'function') {
    throw new TypeError('now must be a function.');
  }

  let iterator: GenerationTaskIterator<Result> | undefined;
  let result: Result | undefined;
  let status: GenerationTaskSnapshot['status'] = 'idle';
  let requestId = 0;
  let phase: string | undefined;
  let phaseOperationsCompleted = 0;
  let operationsCompleted = 0;
  let error: string | undefined;
  let advancing = false;

  const snapshot = (): GenerationTaskSnapshot => ({
    status,
    requestId,
    ...(phase === undefined ? {} : { phase }),
    operationsCompleted,
    phaseOperationsCompleted,
    ...(error === undefined ? {} : { error }),
  });

  const closeIterator = (active: GenerationTaskIterator<Result>): void => {
    active.return(undefined as never);
  };

  return {
    start(task): number {
      if (advancing) {
        throw new Error('Cannot start a generation task while advance is running.');
      }
      if (!task || typeof task.next !== 'function' || typeof task.return !== 'function') {
        throw new TypeError('A generation task must be a generator iterator.');
      }
      if (iterator && status === 'running') {
        try {
          closeIterator(iterator);
        } catch {
          // A replacement request owns the controller after the previous task is closed.
        }
      }

      requestId += 1;
      iterator = task;
      result = undefined;
      status = 'running';
      phase = undefined;
      phaseOperationsCompleted = 0;
      operationsCompleted = 0;
      error = undefined;
      return requestId;
    },

    cancel(): boolean {
      if (status !== 'running' || !iterator) {
        return false;
      }
      if (advancing) {
        throw new Error('Cannot cancel a generation task while advance is running.');
      }

      const active = iterator;
      iterator = undefined;
      result = undefined;
      phase = undefined;
      phaseOperationsCompleted = 0;
      requestId += 1;
      try {
        closeIterator(active);
        status = 'cancelled';
      } catch (caught) {
        status = 'failed';
        error = caught instanceof Error ? caught.message : String(caught);
      }
      return true;
    },

    advance(): GenerationTaskSnapshot {
      if (status !== 'running' || !iterator) {
        return snapshot();
      }
      if (advancing) {
        throw new Error('Generation task advance is not reentrant.');
      }

      advancing = true;
      let advanced = 0;
      try {
        const startedAt = now();
        while (advanced < maxOperationsPerAdvance && iterator && status === 'running') {
          const next = iterator.next();
          if (next.done) {
            result = next.value;
            iterator = undefined;
            status = 'completed';
            phase = 'complete';
            phaseOperationsCompleted = 1;
            return snapshot();
          }

          advanced += 1;
          phase = next.value.phase;
          operationsCompleted = next.value.operationsCompleted;
          phaseOperationsCompleted = next.value.phaseOperationsCompleted;
          if (timeBudgetMs !== undefined && advanced > 0 && now() - startedAt >= timeBudgetMs) {
            break;
          }
        }
      } catch (caught) {
        const active = iterator;
        iterator = undefined;
        result = undefined;
        status = 'failed';
        phase = undefined;
        phaseOperationsCompleted = 0;
        error = caught instanceof Error ? caught.message : String(caught);
        if (active) {
          try {
            closeIterator(active);
          } catch {
            // Preserve the original generation error after attempting partial cleanup.
          }
        }
      } finally {
        advancing = false;
      }
      return snapshot();
    },

    getProgress(): GenerationTaskSnapshot {
      return snapshot();
    },

    takeResult(): Result | undefined {
      if (status !== 'completed') {
        return undefined;
      }
      const completed = result;
      result = undefined;
      return completed;
    },
  };
}
