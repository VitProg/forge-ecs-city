import { describe, expect, it } from 'vitest';

import { createBuildingWindowLayout } from './building-windows';

describe('building facade window layout', () => {
  it('preserves window count, local positions, and dimensions for a City house', () => {
    const windows = createBuildingWindowLayout({ width: 1.72, depth: 1.72, height: 2.3 });

    expect(windows).toHaveLength(16);
    expect(windows[0]?.position.x).toBeCloseTo(-1.72 / 6);
    expect(windows[0]?.position).toMatchObject({ y: 0.58, z: 1.72 / 2 + 0.035 });
    expect(windows[0]?.scale).toEqual({ x: 0.3, y: 0.4, z: 0.07 });
    expect(windows[1]?.position).toMatchObject({ y: 0.58, z: -1.72 / 2 - 0.035 });
    expect(windows[2]?.position.x).toBeCloseTo(1.72 / 2 + 0.035);
    expect(windows[2]?.position.z).toBeCloseTo(-1.72 / 6);
    expect(windows[2]?.scale).toEqual({ x: 0.07, y: 0.4, z: 0.3 });
    expect(windows[3]?.position.x).toBeCloseTo(-1.72 / 2 - 0.035);
    expect(windows[3]?.position.z).toBeCloseTo(-1.72 / 6);
  });

  it('keeps tall office facade windows batched with the original count formula', () => {
    const windows = createBuildingWindowLayout({ width: 2.23, depth: 2.05, height: 9.25 });
    const floorCount = Math.max(1, Math.floor((9.25 - 0.35) / 0.78));
    const columnCount = Math.max(1, Math.min(3, Math.floor(2.23 / 0.78)));

    expect(windows).toHaveLength(floorCount * columnCount * 4);
    expect(windows[0]?.position.y).toBe(0.58);
    expect(windows.at(-1)?.position.y).toBe(0.58 + (floorCount - 1) * 0.78);
  });
});
