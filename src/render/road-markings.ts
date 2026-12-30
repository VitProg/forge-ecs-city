export const ROAD_MARKING_LAYOUT = {
  laneJunctionTrim: 2.15,
  crosswalkStripeLength: 0.9,
  crosswalkStripeThickness: 0.16,
  crosswalkStripeSpacing: 0.44,
} as const;

/** Returns the visible lane-mark segment length after junction clearance. */
export function laneMarkLength(roadEdgeLength: number): number {
  return Math.max(0, roadEdgeLength - ROAD_MARKING_LAYOUT.laneJunctionTrim * 2);
}

/** Returns the number of short zebra bars that fit between curb nodes. */
export function crosswalkStripeCount(crossingLength: number): number {
  return Math.max(3, Math.floor(crossingLength / ROAD_MARKING_LAYOUT.crosswalkStripeSpacing));
}

/** Rotates the stripe's local x axis perpendicular to pedestrian travel. */
export function crosswalkStripeRotation(orientation: 'horizontal' | 'vertical'): number {
  return orientation === 'horizontal' ? Math.PI / 2 : 0;
}
