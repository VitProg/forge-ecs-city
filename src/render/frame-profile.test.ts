import { describe, expect, it } from 'vitest';

import { FrameProfileSampler } from './frame-profile';

describe('frame profile sampler', () => {
  it('keeps bounded rolling samples and reports p95 and max values', () => {
    const sampler = new FrameProfileSampler(3);
    const record = (rafDeltaMs: number, renderMs: number): void => {
      sampler.record({
        rafDeltaMs,
        updateMs: 1,
        simulationMs: 2,
        readFrameMs: 3,
        renderMs,
        uiMs: 4,
      });
    };

    record(10, 4);
    record(20, 7);
    record(30, 11);
    record(40, 13);
    const snapshot = sampler.snapshot('visible', false);

    expect(snapshot.rafDeltaMs).toEqual({ averageMs: 30, p95Ms: 40, maxMs: 40 });
    expect(snapshot.renderMs).toEqual({ averageMs: 10.333333333333334, p95Ms: 13, maxMs: 13 });
    expect(snapshot).toMatchObject({ visibility: 'visible', simulationRunning: false });
  });
});
