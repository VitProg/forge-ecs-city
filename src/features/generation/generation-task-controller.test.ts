import { describe, expect, it } from 'vitest';
import { createGenerationTaskController } from './generation-task-controller';

describe('generation task controller', () => {
  it('limits advances and returns one completed result', () => {
    let operations = 0;
    const controller = createGenerationTaskController<number>({
      maxOperationsPerAdvance: 2,
      now: () => 0,
    });
    controller.start(countOperations(() => (operations += 1), 5));

    expect(controller.advance().operationsCompleted).toBe(2);
    expect(controller.advance().operationsCompleted).toBe(4);
    expect(controller.advance().status).toBe('completed');
    expect(operations).toBe(5);
    expect(controller.takeResult()).toBe(5);
    expect(controller.takeResult()).toBeUndefined();
  });

  it('runs generator cleanup when a partial task is cancelled or replaced', () => {
    let cleanupCount = 0;
    const controller = createGenerationTaskController<number>({
      maxOperationsPerAdvance: 1,
      now: () => 0,
    });
    controller.start(taskWithCleanup(() => (cleanupCount += 1)));
    controller.advance();
    expect(controller.cancel()).toBe(true);
    expect(cleanupCount).toBe(1);

    controller.start(taskWithCleanup(() => (cleanupCount += 1)));
    controller.advance();
    controller.start(countOperations(() => undefined, 1));
    expect(cleanupCount).toBe(2);
    expect(controller.getProgress().status).toBe('running');
  });

  it('uses a soft time budget and validates captured controller options', () => {
    let time = 0;
    const controller = createGenerationTaskController<number>({
      maxOperationsPerAdvance: 10,
      timeBudgetMs: 2,
      now: () => time++,
    });
    controller.start(countOperations(() => undefined, 8));

    expect(controller.advance().operationsCompleted).toBe(2);
    expect(() =>
      createGenerationTaskController({ maxOperationsPerAdvance: 0, now: () => 0 }),
    ).toThrow(/positive safe integer/);
  });
});

function* countOperations(
  onOperation: () => void,
  count: number,
): Generator<
  {
    readonly phase: string;
    readonly operationsCompleted: number;
    readonly phaseOperationsCompleted: number;
  },
  number,
  void
> {
  for (let index = 1; index <= count; index += 1) {
    onOperation();
    yield {
      phase: 'test',
      operationsCompleted: index,
      phaseOperationsCompleted: index,
    };
  }
  return count;
}

function* taskWithCleanup(onCleanup: () => void): Generator<
  {
    readonly phase: string;
    readonly operationsCompleted: number;
    readonly phaseOperationsCompleted: number;
  },
  number,
  void
> {
  try {
    yield { phase: 'test', operationsCompleted: 1, phaseOperationsCompleted: 1 };
    yield { phase: 'test', operationsCompleted: 2, phaseOperationsCompleted: 2 };
    return 2;
  } finally {
    onCleanup();
  }
}
