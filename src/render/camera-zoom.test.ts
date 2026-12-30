import { describe, expect, it } from 'vitest';

import {
  MAX_CAMERA_DISTANCE,
  MIN_CAMERA_DISTANCE,
  pinchZoomDistance,
  wheelZoomDistance,
} from './camera-zoom';

describe('camera zoom limits', () => {
  it('lets wheel and pinch zoom reach the same closer minimum', () => {
    expect(wheelZoomDistance(10, -2000)).toBeCloseTo(MIN_CAMERA_DISTANCE, 10);
    expect(pinchZoomDistance(10, 1, 1000)).toBeCloseTo(MIN_CAMERA_DISTANCE, 10);
    expect(MIN_CAMERA_DISTANCE).toBeCloseTo(10 / 3, 10);
  });

  it('keeps the existing far distance limit for both gestures', () => {
    expect(wheelZoomDistance(100, 1000)).toBe(MAX_CAMERA_DISTANCE);
    expect(pinchZoomDistance(100, 1000, 1)).toBe(MAX_CAMERA_DISTANCE);
  });
});
