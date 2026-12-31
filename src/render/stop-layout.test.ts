import { describe, expect, it } from 'vitest';

import { createFixedCityMap } from '../features/city-map/setup/fixed-city-map';
import { stopShelterClearance, STOP_SHELTER_LAYOUT } from './stop-layout';

describe('bus stop shelter layout', () => {
  it('keeps a clear half-unit sidewalk passage beside the shelter', () => {
    expect(stopShelterClearance()).toBeGreaterThanOrEqual(STOP_SHELTER_LAYOUT.clearPassageMargin);
  });

  it('keeps the shelter within a widened paved boarding apron', () => {
    expect(STOP_SHELTER_LAYOUT.platformDepth / 2).toBeGreaterThan(
      STOP_SHELTER_LAYOUT.shelterOutwardOffset + STOP_SHELTER_LAYOUT.shelterDepth / 2,
    );
    expect(STOP_SHELTER_LAYOUT.platformLength).toBeGreaterThanOrEqual(
      STOP_SHELTER_LAYOUT.shelterLength,
    );
  });

  it.each([4, 6] as const)(
    'keeps every %s-stop platform beside a real road and before its zebra crossing',
    (stopCount) => {
      const map = createFixedCityMap(stopCount);
      const nodeById = new Map(map.nodes.map((node) => [node.id, node]));

      const mergedConnectorCount = map.blocks.filter((block) => block.mergedFrom?.length).length;
      expect(map.crosswalks).toHaveLength(80 - 2 * mergedConnectorCount);
      for (const stop of map.stops) {
        const platformNode = nodeById.get(stop.platformNodeId);
        const crosswalk = map.crosswalks.find((record) => record.id === stop.crosswalkId);
        const route = map.edges.find((edge) => edge.mode === 'bus' && edge.from === stop.nodeId);
        const nextPoint =
          route?.via?.[0] ?? map.nodes.find((node) => node.id === route?.to)?.position;
        expect(platformNode?.kind).toBe('sidewalk');
        expect(platformNode?.position).toEqual(stop.platformPosition);
        expect(crosswalk).toBeDefined();
        expect(nextPoint).toBeDefined();
        if (!crosswalk || !nextPoint) {
          continue;
        }

        const centerX = (crosswalk.from.x + crosswalk.to.x) / 2;
        const centerY = (crosswalk.from.y + crosswalk.to.y) / 2;
        const routeX = nextPoint.x - stop.position.x;
        const routeY = nextPoint.y - stop.position.y;
        const routeLength = Math.hypot(routeX, routeY);
        const tangentX = routeX / routeLength;
        const tangentY = routeY / routeLength;
        const crossingDeltaX = centerX - stop.position.x;
        const crossingDeltaY = centerY - stop.position.y;
        const aheadDistance = crossingDeltaX * tangentX + crossingDeltaY * tangentY;
        const lateralDistance = Math.abs(crossingDeltaX * tangentY - crossingDeltaY * tangentX);
        const curbOffset = Math.hypot(
          stop.platformPosition.x - stop.position.x,
          stop.platformPosition.y - stop.position.y,
        );

        expect(curbOffset).toBeCloseTo(1.6, 8);
        expect(curbOffset).toBeGreaterThan(1.3);
        expect(aheadDistance).toBeGreaterThanOrEqual(
          STOP_SHELTER_LAYOUT.shelterLength / 2 + STOP_SHELTER_LAYOUT.clearPassageMargin,
        );
        expect(lateralDistance).toBeLessThan(0.001);
      }
    },
  );
});
