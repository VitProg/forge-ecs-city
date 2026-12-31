export interface FrameProfileSample {
  readonly rafDeltaMs: number;
  readonly updateMs: number;
  readonly simulationMs: number;
  readonly readFrameMs: number;
  readonly renderMs: number;
  readonly uiMs: number;
}

export interface FrameProfileMetric {
  readonly averageMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

export interface FrameProfileSnapshot {
  readonly rafDeltaMs: FrameProfileMetric;
  readonly updateMs: FrameProfileMetric;
  readonly simulationMs: FrameProfileMetric;
  readonly readFrameMs: FrameProfileMetric;
  readonly renderMs: FrameProfileMetric;
  readonly uiMs: FrameProfileMetric;
  readonly visibility: DocumentVisibilityState;
  readonly simulationRunning: boolean;
}

type MetricName = keyof FrameProfileSample;

const METRIC_NAMES: readonly MetricName[] = [
  'rafDeltaMs',
  'updateMs',
  'simulationMs',
  'readFrameMs',
  'renderMs',
  'uiMs',
];

/** Fixed-capacity frame timing samples for opt-in runtime diagnostics. */
export class FrameProfileSampler {
  private readonly samples: Readonly<Record<MetricName, Float64Array>>;
  private nextIndex = 0;
  private sampleCount = 0;

  constructor(private readonly capacity = 120) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError('Frame profile capacity must be a positive safe integer.');
    }
    this.samples = {
      rafDeltaMs: new Float64Array(capacity),
      updateMs: new Float64Array(capacity),
      simulationMs: new Float64Array(capacity),
      readFrameMs: new Float64Array(capacity),
      renderMs: new Float64Array(capacity),
      uiMs: new Float64Array(capacity),
    };
  }

  record(sample: FrameProfileSample): void {
    for (const name of METRIC_NAMES) {
      this.samples[name][this.nextIndex] = sample[name];
    }
    this.nextIndex = (this.nextIndex + 1) % this.capacity;
    this.sampleCount = Math.min(this.capacity, this.sampleCount + 1);
  }

  snapshot(visibility: DocumentVisibilityState, simulationRunning: boolean): FrameProfileSnapshot {
    return {
      rafDeltaMs: this.summarize('rafDeltaMs'),
      updateMs: this.summarize('updateMs'),
      simulationMs: this.summarize('simulationMs'),
      readFrameMs: this.summarize('readFrameMs'),
      renderMs: this.summarize('renderMs'),
      uiMs: this.summarize('uiMs'),
      visibility,
      simulationRunning,
    };
  }

  private summarize(name: MetricName): FrameProfileMetric {
    if (this.sampleCount === 0) {
      return { averageMs: 0, p95Ms: 0, maxMs: 0 };
    }
    const values = Array.from(this.samples[name].subarray(0, this.sampleCount));
    values.sort((left, right) => left - right);
    const sum = values.reduce((total, value) => total + value, 0);
    const percentileIndex = Math.max(0, Math.ceil(values.length * 0.95) - 1);
    return {
      averageMs: sum / values.length,
      p95Ms: values[percentileIndex] ?? 0,
      maxMs: values[values.length - 1] ?? 0,
    };
  }
}
