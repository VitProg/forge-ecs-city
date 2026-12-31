import { createFeature } from '@forge-ecs/core';
import { NodeData } from './components/node-data';
import { CityStaticVisual } from './components/static-visual-data';

/** Registers the descriptors owned by this City domain. */
export const CityMapFeature = createFeature({
  registerTypes(ecs) {
    ecs.types.component(NodeData);
    ecs.types.component(CityStaticVisual);
  },
});
