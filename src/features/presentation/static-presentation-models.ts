import type { Entity } from '@forge-ecs/core';
import { Position } from '@forge-ecs/movement';
import { CityPresentationView } from './components/city-presentation-view';
import type { CityPresentationModel } from './components/city-presentation-view';
import { CityStaticVisual } from '../city-map/components/static-visual-data';
import type { CityStaticVisualData } from '../city-map/components/static-visual-data';
import type { CityModelResources } from '../../render/prefabs';
import {
  createHousePrefab,
  createOfficePrefab,
  createStreetlightPrefab,
  createTreePrefab,
} from '../../render/prefabs';

/** Creates a model for a map-authored static visual. */
export function createStaticPresentationModel(
  visual: CityStaticVisualData,
  resources: CityModelResources,
): CityPresentationModel {
  if (visual.kind === 'tree')
    return { kind: 'tree', prefab: createTreePrefab(resources, visual.scale) };
  if (visual.kind === 'office') {
    return {
      kind: 'office',
      prefab: createOfficePrefab(resources, {
        role: visual.role,
        width: visual.width,
        depth: visual.depth,
        height: visual.height,
        wallColor: visual.wallColor,
      }),
    };
  }
  if (visual.kind === 'streetlight')
    return { kind: 'streetlight', prefab: createStreetlightPrefab(resources) };
  const door =
    visual.doorX !== undefined && visual.doorZ !== undefined
      ? { x: visual.doorX, z: visual.doorZ, rotationY: visual.doorRotationY ?? 0 }
      : undefined;
  return {
    kind: 'house',
    prefab: createHousePrefab(resources, {
      width: visual.width,
      depth: visual.depth,
      height: visual.height,
      wallColor: visual.wallColor,
      ...(door ? { door } : {}),
    }),
  };
}

/** Applies the map-authored static visual pose to its owned prefab. */
export function syncStaticPresentationPose(entity: Entity): void {
  const model = entity.tryGet(CityPresentationView)?.model;
  if (
    !model ||
    (model.kind !== 'house' &&
      model.kind !== 'office' &&
      model.kind !== 'tree' &&
      model.kind !== 'streetlight')
  )
    return;
  const position = entity.read(Position);
  const visual = entity.read(CityStaticVisual);
  model.prefab.root.position.set(position.x, 0, position.y);
  model.prefab.root.rotation.y =
    visual.kind === 'house' || visual.kind === 'office' || visual.kind === 'streetlight'
      ? visual.rotationY
      : 0;
  model.prefab.root.visible = true;
}
