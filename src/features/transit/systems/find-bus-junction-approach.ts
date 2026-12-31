import type { CityMap, Point2 } from '../../../shared/contracts';
import type { SimulationContext } from '../../contracts/context';
import type { CardinalDirection } from '../../traffic/policies/traffic-policy';

export interface BusJunctionApproach {
  readonly nodeId: string;
  readonly distance: number;
  readonly routeDistance: number;
  readonly approachDirection: CardinalDirection;
  readonly exitDirection: CardinalDirection;
}

export interface BusRouteGeometry {
  getCachedBusRoutePoints(
    context: SimulationContext,
    map: CityMap,
    routeIndex: number,
  ): readonly Point2[];
  getPolylineLength(points: readonly Point2[]): number;
  getBusRoutePoints(map: CityMap, routeIndex: number): readonly Point2[];
}

/** Locates the closest junction ahead on a bus's smoothed route. */
export function findBusJunctionApproach(
  context: SimulationContext,
  map: CityMap,
  bus: Readonly<{ routeIndex: number; edgeProgress: number }>,
  geometry: BusRouteGeometry,
  maximumDistance = 2.5,
): BusJunctionApproach | undefined {
  const points = geometry.getCachedBusRoutePoints(context, map, bus.routeIndex);
  const routeDistance = geometry.getPolylineLength(points) * bus.edgeProgress;
  const rawPoints = geometry.getBusRoutePoints(map, bus.routeIndex);
  let closest: BusJunctionApproach | undefined;

  for (let index = 1; index < rawPoints.length - 1; index++) {
    const previous = rawPoints[index - 1];
    const junction = rawPoints[index];
    const next = rawPoints[index + 1];

    if (!previous || !junction || !next) {
      continue;
    }

    const roadNode = context.roadNodesByPosition.get(`${junction.x},${junction.y}`);

    if (!roadNode) {
      continue;
    }

    let distanceFromStart = 0;
    let nearestRouteDistance = 0;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (let pointIndex = 0; pointIndex < points.length; pointIndex++) {
      const sample = points[pointIndex];
      if (!sample) {
        continue;
      }
      const candidateDistance = distance(sample, junction);
      if (candidateDistance < nearestDistance) {
        nearestDistance = candidateDistance;
        nearestRouteDistance = distanceFromStart;
      }
      const following = points[pointIndex + 1];
      if (following) {
        distanceFromStart += distance(sample, following);
      }
    }

    const distanceToJunction = nearestRouteDistance + nearestDistance - routeDistance;

    if (
      nearestDistance > 1.8 ||
      distanceToJunction < 0 ||
      distanceToJunction > maximumDistance ||
      (closest && closest.distance <= distanceToJunction)
    ) {
      continue;
    }

    closest = {
      nodeId: roadNode.id,
      distance: distanceToJunction,
      routeDistance: nearestRouteDistance,
      approachDirection: directionBetweenPoints(previous, junction),
      exitDirection: directionBetweenPoints(junction, next),
    };
  }

  return closest;
}

function directionBetweenPoints(from: Point2, to: Point2): CardinalDirection {
  const deltaX = to.x - from.x;
  const deltaY = to.y - from.y;

  if (Math.abs(deltaX) > Math.abs(deltaY)) {
    return deltaX > 0 ? 'east' : 'west';
  }

  return deltaY > 0 ? 'north' : 'south';
}

function distance(left: Point2, right: Point2): number {
  const deltaX = right.x - left.x;
  const deltaY = right.y - left.y;
  return Math.sqrt(deltaX * deltaX + deltaY * deltaY);
}
