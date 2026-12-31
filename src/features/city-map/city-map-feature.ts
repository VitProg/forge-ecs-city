import { createFeature } from '@forge-ecs/core';
import { NodeData } from './components/node-data';
import { CityStaticVisual } from './components/static-visual-data';
import { CityStopVisual } from './components/city-stop-visual';

/** Registers the descriptors owned by this City domain. */
export const CityMapFeature = createFeature({
  registerTypes(ecs) {
    ecs.types.component(NodeData);
    ecs.types.component(CityStaticVisual);
    ecs.types.component(CityStopVisual);
  },
});
