import { describe, expect, it } from 'vitest';
import {
  CITY_SELECTION_MASK_OUTPUT,
  CITY_SELECTION_MASK_OUTPUT_NAME,
  CITY_SELECTION_DEPTH_BIAS,
  CityStaticSelectionSilhouettePass,
  shouldDrawCitySelectionSilhouette,
} from './static-selection-silhouette';

describe('City static selection silhouette', () => {
  it('uses the owner mask and scene depth in one view output', () => {
    const pass = new CityStaticSelectionSilhouettePass(1);

    expect(pass.requiredOutputs).toEqual([CITY_SELECTION_MASK_OUTPUT]);
    expect(CITY_SELECTION_MASK_OUTPUT.name).toBe(CITY_SELECTION_MASK_OUTPUT_NAME);

    pass.destroy();
  });

  it('extends only visible neighboring mask pixels and rejects foreground occluders', () => {
    expect(shouldDrawCitySelectionSilhouette(false, true, 12, 8)).toBe(true);
    expect(shouldDrawCitySelectionSilhouette(true, true, 8, 8)).toBe(false);
    expect(shouldDrawCitySelectionSilhouette(false, false, 8, 8)).toBe(false);
    expect(
      shouldDrawCitySelectionSilhouette(false, true, 7, 7 + CITY_SELECTION_DEPTH_BIAS + 0.1),
    ).toBe(false);
  });
});
