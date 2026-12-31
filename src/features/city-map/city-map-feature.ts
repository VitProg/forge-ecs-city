import { createFeature } from '@forge-ecs/core';
import { NodeData } from './components/node-data';
import { CityStaticVisual } from './components/static-visual-data';
import { CityStopVisual } from './components/city-stop-visual';
import { CityRoadSurfaceVisual } from './components/road-surface-visual';
import { CityParkVisual } from './components/park-visual';
import { CityCrosswalkVisual } from './components/crosswalk-visual';
import { CityRoadJunctionVisual } from './components/road-junction-visual';
import { CityGroundVisual } from './components/ground-visual';
import { CityEntranceVisual } from './components/entrance-visual';

/** Registers the descriptors owned by this City domain. */
export const CityMapFeature = createFeature({
  registerTypes(ecs) {
    ecs.types.component(NodeData);
    ecs.types.component(CityStaticVisual);
    ecs.types.component(CityStopVisual);
    ecs.types.component(CityRoadSurfaceVisual);
    ecs.types.component(CityParkVisual);
    ecs.types.component(CityCrosswalkVisual);
    ecs.types.component(CityRoadJunctionVisual);
    ecs.types.component(CityGroundVisual);
    ecs.types.component(CityEntranceVisual);
  },
});
