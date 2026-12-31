import type { Mesh3D } from '@pixi/3d';
import type { CityCrosswalkVisualData } from '../../features/city-map/components/crosswalk-visual';
import {
  crosswalkStripeCount,
  crosswalkStripeRotation,
  ROAD_MARKING_LAYOUT,
} from '../road-markings';
import type { CityModelResources } from './resources';
import type { CityPrefab } from './types';

const STRIPE_COLOR = 0xf3efe4;

/** All stripe meshes owned by one City crosswalk prefab. */
export interface CrosswalkPrefabParts {
  readonly stripes: readonly Mesh3D[];
}

/** City-owned model for one complete crossing stripe group. */
export type CrosswalkPrefab = CityPrefab<CrosswalkPrefabParts>;

/** Creates the former renderer-owned zebra stripes under one crosswalk root. */
export function createCrosswalkPrefab(
  resources: CityModelResources,
  visual: CityCrosswalkVisualData,
): CrosswalkPrefab {
  const root = resources.createRoot();
  try {
    const stripeCount = crosswalkStripeCount(visual.crossingLength);
    const stripeLength = Math.min(ROAD_MARKING_LAYOUT.crosswalkStripeLength, visual.width);
    const stripeRotation = crosswalkStripeRotation(visual.orientation);
    const stripes = Array.from({ length: stripeCount }, (_, index) => {
      const mesh = resources.createMesh(
        root,
        resources.cube(),
        resources.material({ color: STRIPE_COLOR }),
        { castShadow: false, receiveShadow: false },
      );
      const distanceAlongCrossing = ((index + 1) * visual.crossingLength) / (stripeCount + 1);
      mesh.position.set(
        visual.directionX * distanceAlongCrossing,
        0.04,
        visual.directionZ * distanceAlongCrossing,
      );
      mesh.scale.set(stripeLength, 0.035, ROAD_MARKING_LAYOUT.crosswalkStripeThickness);
      mesh.rotation.y = stripeRotation;
      return mesh;
    });
    return resources.createPrefab(root, { stripes });
  } catch (error) {
    resources.discardRoot(root);
    throw error;
  }
}
