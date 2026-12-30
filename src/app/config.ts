import type { CitySimulationConfig } from '../shared/contracts';

/** Fully resolved runtime settings for one city simulation world. */
export interface RuntimeConfig {
  seed: number;
  residentCount: number;
  busCount: number;
  busCapacity: number;
  fixedStepSeconds: number;
  residentWalkSpeed: number;
  busSpeed: number;
  stopDwellSeconds: number;
  carCount: number;
  stopCount: 4 | 6;
  citySize: 4 | 6 | 8;
}

/** Default simulation settings before caller overrides are applied. */
export const DEFAULT_CONFIG: RuntimeConfig = {
  seed: 1,
  residentCount: 16,
  busCount: 2,
  busCapacity: 8,
  fixedStepSeconds: 1 / 30,
  residentWalkSpeed: 1.5,
  busSpeed: 5,
  stopDwellSeconds: 1.25,
  carCount: 15,
  stopCount: 6,
  citySize: 4,
};

/** Merges defaults and validates the supported simulation configuration ranges. */
export function normalizeConfig(config: CitySimulationConfig): RuntimeConfig {
  const normalized: RuntimeConfig = {
    ...DEFAULT_CONFIG,
    ...config,
  };

  for (const [key, value] of Object.entries(normalized)) {
    if (!Number.isFinite(value)) {
      throw new RangeError(`${key} must be finite`);
    }
  }

  if (
    normalized.residentCount < 1 ||
    normalized.busCount < 0 ||
    normalized.busCapacity < 1 ||
    normalized.fixedStepSeconds <= 0 ||
    normalized.residentWalkSpeed <= 0 ||
    normalized.busSpeed <= 0 ||
    normalized.stopDwellSeconds < 0 ||
    normalized.carCount < 0 ||
    (normalized.stopCount !== 4 && normalized.stopCount !== 6) ||
    (normalized.citySize !== 4 && normalized.citySize !== 6 && normalized.citySize !== 8)
  ) {
    throw new RangeError('City simulation settings are outside supported ranges');
  }

  normalized.residentCount = Math.floor(normalized.residentCount);
  normalized.busCount = Math.floor(normalized.busCount);
  normalized.busCapacity = Math.floor(normalized.busCapacity);
  normalized.carCount = Math.floor(normalized.carCount);
  normalized.seed = normalized.seed >>> 0;
  return normalized;
}
