import type { SimulationContext } from '../../contracts/context';
import type { CityMap, Point2 } from '../../../shared/contracts';
import { getBusRoutePoints } from './bus-route-geometry';
import { getPolylineLength } from '../../traffic/utils/vehicle-route-geometry';

/** Reads cached bus-lane geometry or builds the route fallback for one segment. */
export function getCachedBusRoutePoints(
  context: SimulationContext,
  map: CityMap,
  routeIndex: number,
): readonly Point2[] {
  return context.busRoutePoints[routeIndex] ?? getBusRoutePoints(map, routeIndex);
}

/** Returns total length of the directed bus route in the current city. */
export function getRouteLength(context: SimulationContext, map: CityMap): number {
  let total = 0;
  for (let index = 0; index < map.stops.length; index++) {
    total += getPolylineLength(getCachedBusRoutePoints(context, map, index));
  }
  return total;
}
