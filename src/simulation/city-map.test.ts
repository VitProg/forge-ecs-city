import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../features/city-map/setup/fixed-city-map';

describe('parameterized city map', () => {
  it.each([4, 6, 8] as const)('builds a connected %s-block pedestrian map', (citySize) => {
    const map = createFixedCityMap(6, citySize, 23);
    const walkEdges = map.edges.filter((edge) => edge.mode === 'walk');
    const reachable = new Set<string>();
    const pending = [map.stops[0]!.platformNodeId];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (reachable.has(current)) continue;
      reachable.add(current);
      for (const edge of walkEdges)
        if (edge.from === current && !reachable.has(edge.to)) pending.push(edge.to);
    }

    expect(map.citySize).toBe(citySize);
    const expectedBlockCount = citySize === 4 ? 15 : citySize === 6 ? 31 : 54;
    const expectedSingleParks = citySize === 4 ? 2 : citySize === 6 ? 4 : 6;
    const expectedPairs = citySize === 4 ? 1 : citySize === 6 ? 2 : 4;
    const expectedSquares = citySize === 4 ? 0 : citySize === 6 ? 1 : 2;
    const parkBlocks = map.blocks.filter((block) => block.kind === 'park');
    expect(map.blocks).toHaveLength(expectedBlockCount);
    expect(parkBlocks.filter((block) => !block.mergedFrom).length).toBe(expectedSingleParks);
    expect(parkBlocks.filter((block) => block.mergedFrom?.length === 2).length).toBe(expectedPairs);
    expect(parkBlocks.filter((block) => block.mergedFrom?.length === 4).length).toBe(
      expectedSquares,
    );
    expect(map.edges.filter((edge) => edge.mode === 'road')).toHaveLength(
      citySize * (citySize + 1) * 4 - expectedPairs * 2 - expectedSquares * 8,
    );
    expect(map.crosswalks).toHaveLength(
      citySize * (citySize + 1) * 4 - expectedPairs * 2 - expectedSquares * 8,
    );
    expect(
      parkBlocks
        .filter((block) => block.mergedFrom)
        .every(
          (block) =>
            block.kind === 'park' &&
            block.rotationY === 0 &&
            block.footprint.width === 12 &&
            block.footprint.depth === (block.mergedFrom?.length === 4 ? 12 : 4),
        ),
    ).toBe(true);
    expect(map.stops).toHaveLength(6);
    expect(
      map.blocks
        .flatMap((block) => block.entranceNodeIds ?? [block.entranceNodeId])
        .every((id) => reachable.has(id)),
    ).toBe(true);
    expect(parkBlocks.every((block) => (block.entranceNodeIds?.length ?? 0) >= 2)).toBe(true);
    expect(map.stops.every((stop) => reachable.has(stop.platformNodeId))).toBe(true);
    for (const merged of parkBlocks.filter((block) => block.mergedFrom)) {
      for (const sourceId of merged.mergedFrom!.slice(1)) {
        expect(map.nodes.some((node) => node.id === `entrance-${sourceId}`)).toBe(false);
      }
    }
    expect(map.bounds.maxX - map.bounds.minX).toBe((citySize + 1) * 8);
  });

  it.each([4, 6, 8] as const)('keeps six stops separated on a %s-block loop', (citySize) => {
    const map = createFixedCityMap(6, citySize, 23);
    expect(map.edges.filter((edge) => edge.mode === 'bus').every((edge) => edge.length >= 16)).toBe(
      true,
    );
  });

  it.each([4, 6, 8] as const)(
    'keeps merged footprints inside the bus loop for a %s-block city',
    (citySize) => {
      for (const stopCount of [4, 6] as const) {
        const map = createFixedCityMap(stopCount, citySize, 23);
        const routePoints = map.edges
          .filter((edge) => edge.mode === 'bus')
          .flatMap((edge) => {
            const from = map.nodes.find((node) => node.id === edge.from)!.position;
            const to = map.nodes.find((node) => node.id === edge.to)!.position;
            return [from, ...(edge.via ?? []), to];
          });
        for (const block of map.blocks.filter((record) => record.mergedFrom)) {
          const minX = block.center.x - block.footprint.width / 2;
          const maxX = block.center.x + block.footprint.width / 2;
          const minY = block.center.y - block.footprint.depth / 2;
          const maxY = block.center.y + block.footprint.depth / 2;
          expect(
            routePoints.some(
              (point) => point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY,
            ),
          ).toBe(false);
        }
      }
    },
  );

  it('rejects unsupported stop counts instead of silently changing them', () => {
    expect(() => createFixedCityMap(5, 4)).toThrow(RangeError);
  });

  it('keeps park layouts seeded, deterministic, and non-overlapping', () => {
    for (const citySize of [4, 6, 8] as const) {
      for (const seed of [0, 1, 2, 3, 23]) {
        const map = createFixedCityMap(4, citySize, seed);
        const repeated = createFixedCityMap(4, citySize, seed);
        const parkSources = map.blocks
          .filter((block) => block.kind === 'park')
          .flatMap((block) => block.mergedFrom ?? [block.id]);

        expect(new Set(parkSources).size).toBe(parkSources.length);
        expect(map.blocks.filter((block) => block.kind === 'park')).toEqual(
          repeated.blocks.filter((block) => block.kind === 'park'),
        );
      }
    }
  });
});

it.each([4, 6, 8] as const)(
  'keeps housing and workplaces when central parks occupy downtown in a %s-block city',
  (size) => {
    for (const seed of [0, 1, 2, 3, 23]) {
      const map = createFixedCityMap(6, size, seed);
      expect(map.blocks.some((block) => block.kind === 'housing')).toBe(true);
      expect(map.blocks.some((block) => block.kind === 'work')).toBe(true);
      expect(map.blocks.some((block) => block.kind === 'park')).toBe(true);
    }
  },
);
