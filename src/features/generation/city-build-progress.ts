import type { GenerationWorkProgress } from './generation-task-controller';

/** Mutable counters for one staged city runtime build. */
export interface CityBuildProgressState {
  operationsCompleted: number;
  phase: string;
  phaseOperationsCompleted: number;
}

/** Creates counters for a new runtime generation. */
export function createCityBuildProgressState(): CityBuildProgressState {
  return { operationsCompleted: 0, phase: 'runtime-setup', phaseOperationsCompleted: 0 };
}

/** Yields one completed unit while keeping phase and total counters in sync. */
export function* recordCityBuildOperation(
  state: CityBuildProgressState,
  phase: string,
): Generator<GenerationWorkProgress, void, void> {
  if (state.phase !== phase) {
    state.phase = phase;
    state.phaseOperationsCompleted = 0;
  }
  state.operationsCompleted += 1;
  state.phaseOperationsCompleted += 1;
  yield {
    phase: state.phase,
    operationsCompleted: state.operationsCompleted,
    phaseOperationsCompleted: state.phaseOperationsCompleted,
  };
}

/** Runs a staged generator to completion for synchronous runtime creation. */
export function drainGenerationGenerator<T>(
  generator: Generator<GenerationWorkProgress, T, void>,
): T {
  let step = generator.next();
  while (!step.done) {
    step = generator.next();
  }
  return step.value;
}
