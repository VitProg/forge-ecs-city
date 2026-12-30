export const STOP_SHELTER_LAYOUT = {
  sidewalkWidth: 0.5,
  platformLength: 1.7,
  platformDepth: 1.9,
  platformOutwardOffset: 0.65,
  shelterLength: 1.58,
  shelterDepth: 0.54,
  shelterOutwardOffset: 0.65,
  clearPassageMargin: 0.1,
  roofHeight: 2.18,
} as const;

/** Measures the continuous sidewalk clearance beside the shelter footprint. */
export function stopShelterClearance(): number {
  return (
    STOP_SHELTER_LAYOUT.shelterOutwardOffset -
    STOP_SHELTER_LAYOUT.shelterDepth / 2 -
    STOP_SHELTER_LAYOUT.sidewalkWidth / 2
  );
}
