import { describe, expect, it } from 'vitest';

import { segmentWorldTransform, transformSegmentLocalX } from './segment-transform';

describe('world segment transform', () => {
  it.each([
    { name: 'north-east', from: { x: 1, z: 2 }, to: { x: 6, z: 7 } },
    { name: 'north-west', from: { x: 6, z: 2 }, to: { x: 1, z: 7 } },
    { name: 'south-east', from: { x: 1, z: 7 }, to: { x: 6, z: 2 } },
    { name: 'south-west', from: { x: 6, z: 7 }, to: { x: 1, z: 2 } },
  ])('maps local endpoints back to the $name world endpoints', ({ from, to }) => {
    const transform = segmentWorldTransform(from, to);
    const halfLength = transform.length / 2;
    const first = transformSegmentLocalX(transform, -halfLength);
    const second = transformSegmentLocalX(transform, halfLength);
    expect(first.x).toBeCloseTo(from.x, 10);
    expect(first.z).toBeCloseTo(from.z, 10);
    expect(second.x).toBeCloseTo(to.x, 10);
    expect(second.z).toBeCloseTo(to.z, 10);
  });
});
