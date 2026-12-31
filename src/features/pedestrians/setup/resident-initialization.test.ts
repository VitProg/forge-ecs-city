import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../../city-map/setup/fixed-city-map';
import { createInitialResidentPlacements } from './resident-initialization';

describe('initial resident placement', () => {
  it('is seeded, keeps visible bodies separated, and respects bus capacity', () => {
    const map = createFixedCityMap(6, 6, 71);
    const placements = createInitialResidentPlacements(map, 60, 991, {
      busCount: 2,
      busCapacity: 3,
    });
    const repeated = createInitialResidentPlacements(map, 60, 991, {
      busCount: 2,
      busCapacity: 3,
    });

    expect(placements).toEqual(repeated);
    expect(placements).toHaveLength(60);
    expect(placements.filter((placement) => placement.stage === 'riding')).toHaveLength(6);
    expect(placements.filter((placement) => placement.stage === 'waiting')).toHaveLength(12);
    expect(placements.filter((placement) => placement.stage === 'inside-building')).toHaveLength(9);

    const visible = placements.filter(
      (placement) => placement.stage === 'walking' || placement.stage === 'waiting',
    );
    for (let left = 0; left < visible.length; left++) {
      for (let right = left + 1; right < visible.length; right++) {
        const distance = Math.hypot(
          visible[left]!.position.x - visible[right]!.position.x,
          visible[left]!.position.y - visible[right]!.position.y,
        );
        expect(distance).toBeGreaterThanOrEqual(
          (visible[left]!.radius + visible[right]!.radius + 0.079) / 1.5,
        );
      }
    }
    for (const placement of placements) {
      expect(map.nodes.some((node) => node.id === placement.currentNodeId)).toBe(true);
      expect(map.nodes.some((node) => node.id === placement.targetNodeId)).toBe(true);
    }
  });

  it('moves unavailable transit placements into walking and excludes parks as dwell locations', () => {
    const map = createFixedCityMap(4, 4, 8);
    const placements = createInitialResidentPlacements(map, 40, 4, {
      busCount: 0,
      busCapacity: 0,
    });

    expect(
      placements.every(
        (placement) => placement.stage !== 'waiting' && placement.stage !== 'riding',
      ),
    ).toBe(true);
    for (const placement of placements.filter((entry) => entry.stage === 'inside-building')) {
      const block = map.blocks.find((candidate) => candidate.id === placement.buildingBlockId);
      expect(block?.kind).not.toBe('park');
      expect(placement.dwellSeconds).toBeGreaterThan(0);
    }
  });
});
