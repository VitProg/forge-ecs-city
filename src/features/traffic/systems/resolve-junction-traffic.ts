import type { Entity } from '@forge-ecs/core';
import type { SimulationContext } from '../../contracts/context';
import type { CityMap } from '../../../shared/contracts';
import { BusData } from '../../transit/components/bus-data';
import { CarData } from '../components/car-data';
import {
  arbitrateJunction,
  getPriorityYieldReason,
  junctionPathsConflict,
  type CardinalDirection,
  type JunctionIntent,
} from '../../../simulation/traffic-policy';

type RoadEdge = CityMap['edges'][number];
type Crosswalk = CityMap['crosswalks'][number];
type VehicleKind = 'car' | 'bus';
type JunctionDecision = 'yield' | 'enter' | 'inside';
const CAR_STOP_LINE_EPSILON = 0.001;
const BUS_APPROACH_STOP_MARGIN = 0.05;

interface BusJunctionApproach {
  readonly nodeId: string;
  readonly distance: number;
  readonly routeDistance: number;
  readonly approachDirection: CardinalDirection;
  readonly exitDirection: CardinalDirection;
}

/** Geometry and occupancy queries supplied by the owning simulation runtime. */
export interface JunctionTrafficPolicy {
  getCarDistanceToJunction(context: SimulationContext, map: CityMap, car: Entity): number;
  getStopLineDistance(
    context: SimulationContext,
    map: CityMap,
    nodeId: string,
    vehicleKind: VehicleKind,
  ): number;
  directionOfRoadEdge(
    map: CityMap,
    edge: Pick<RoadEdge, 'from' | 'to'>,
    context: SimulationContext,
  ): CardinalDirection;
  findBusJunctionApproach(
    context: SimulationContext,
    map: CityMap,
    bus: Readonly<Pick<ReturnType<typeof BusData.create>, 'routeIndex' | 'edgeProgress'>>,
    maximumDistance: number,
  ): BusJunctionApproach | undefined;
  vehicleRouteCrossesCrosswalk(
    context: SimulationContext,
    map: CityMap,
    vehicleId: number,
    crosswalk: Crosswalk,
  ): boolean;
  hasDownstreamRoom(context: SimulationContext, map: CityMap, vehicleId: string): boolean;
}

/** Resolves vehicle intents while preserving crosswalk, priority, and recovery rules. */
export function resolveJunctionTraffic(
  context: SimulationContext,
  map: CityMap,
  policy: JunctionTrafficPolicy,
): Map<string, JunctionDecision> {
  const edgeById = context.roadEdgesById;
  const intentsByJunction = new Map<string, JunctionIntent[]>();

  for (const entity of context.carEntities) {
    if (!entity.isAlive) {
      continue;
    }
    const data = entity.ref(CarData);

    if ((data.insideJunction || data.reservationGranted) && data.reservationNodeId) {
      addJunctionIntent(intentsByJunction, data.reservationNodeId, {
        vehicleId: String(entity.id),
        arrivalTick: data.arrivalTick < 0 ? context.tick : data.arrivalTick,
        approachDirection: data.reservationApproach,
        exitDirection: data.reservationExit,
        stopped: false,
        inside: true,
      });
      continue;
    }

    const edge = edgeById.get(data.roadEdgeId);
    const nextEdge = edgeById.get(data.nextRoadEdgeId);

    if (!edge || !nextEdge) {
      continue;
    }

    const distanceToJunction = policy.getCarDistanceToJunction(context, map, entity);

    if (
      distanceToJunction <=
      policy.getStopLineDistance(context, map, edge.to, 'car') + CAR_STOP_LINE_EPSILON
    ) {
      if (data.arrivalTick < 0) {
        data.arrivalTick = context.tick;
      }
      addJunctionIntent(intentsByJunction, edge.to, {
        vehicleId: String(entity.id),
        arrivalTick: data.arrivalTick,
        approachDirection: policy.directionOfRoadEdge(map, edge, context),
        exitDirection: policy.directionOfRoadEdge(map, nextEdge, context),
        stopped: data.stopped,
        inside: false,
      });
    } else {
      data.arrivalTick = -1;
      data.stallSinceTick = -1;
    }
  }

  for (const entity of context.busEntities) {
    if (!entity.isAlive) {
      continue;
    }
    const data = entity.ref(BusData);

    if ((data.insideJunction || data.reservationGranted) && data.reservationNodeId) {
      addJunctionIntent(intentsByJunction, data.reservationNodeId, {
        vehicleId: String(entity.id),
        arrivalTick: data.arrivalTick < 0 ? context.tick : data.arrivalTick,
        approachDirection: data.reservationApproach,
        exitDirection: data.reservationExit,
        stopped: false,
        inside: true,
      });
      continue;
    }

    const approach = policy.findBusJunctionApproach(context, map, data, 3.5);

    if (
      !approach ||
      data.atStop ||
      approach.distance >
        policy.getStopLineDistance(context, map, approach.nodeId, 'bus') +
          BUS_APPROACH_STOP_MARGIN ||
      approach.distance < 0
    ) {
      data.arrivalTick = -1;
      data.stallSinceTick = -1;
      continue;
    }

    if (data.arrivalTick < 0) {
      data.arrivalTick = context.tick;
    }
    addJunctionIntent(intentsByJunction, approach.nodeId, {
      vehicleId: String(entity.id),
      arrivalTick: data.arrivalTick,
      approachDirection: approach.approachDirection,
      exitDirection: approach.exitDirection,
      stopped: data.yielding,
      inside: false,
    });
  }

  const decisions = new Map<string, JunctionDecision>();
  context.downstreamBlocked.clear();
  context.junctionWaitReasons.clear();

  for (const intents of intentsByJunction.values()) {
    const junctionId = intents[0]?.inside
      ? (context.carEntities
          .find((entity) => String(entity.id) === intents[0]?.vehicleId)
          ?.read(CarData).reservationNodeId ??
        context.busEntities
          .find((entity) => String(entity.id) === intents[0]?.vehicleId)
          ?.read(BusData).reservationNodeId)
      : findJunctionForIntents(context, map, intents, policy);

    const safeIntents = intents.filter((intent) => {
      if (intent.inside) {
        return true;
      }

      if (
        context.activeCrosswalks.some(
          (crosswalk) =>
            crosswalk.junctionNodeId === junctionId &&
            policy.vehicleRouteCrossesCrosswalk(context, map, Number(intent.vehicleId), crosswalk),
        )
      ) {
        context.junctionWaitReasons.set(intent.vehicleId, 'pedestrian');
        return false;
      }
      const downstreamRoom = policy.hasDownstreamRoom(context, map, intent.vehicleId);

      if (!downstreamRoom) {
        context.downstreamBlocked.add(intent.vehicleId);
        context.junctionWaitReasons.set(intent.vehicleId, 'downstream');
      }

      return downstreamRoom;
    });
    const arbitration = arbitrateJunction(safeIntents);
    const oldestStalled = safeIntents
      .filter((intent) => {
        const stallSinceTick = getVehicleStallSinceTick(context, intent.vehicleId);
        return (
          !intent.inside &&
          (context.waitWatchdog.isRecovering(Number(intent.vehicleId)) ||
            (stallSinceTick >= 0 && context.tick - stallSinceTick >= 90))
        );
      })
      .sort((left, right) => {
        const leftStallTick = getVehicleStallSinceTick(context, left.vehicleId);
        const rightStallTick = getVehicleStallSinceTick(context, right.vehicleId);
        return (
          Number(context.waitWatchdog.isRecovering(Number(right.vehicleId))) -
            Number(context.waitWatchdog.isRecovering(Number(left.vehicleId))) ||
          leftStallTick - rightStallTick ||
          left.arrivalTick - right.arrivalTick ||
          left.vehicleId.localeCompare(right.vehicleId)
        );
      })[0];

    for (const intent of intents) {
      decisions.set(intent.vehicleId, 'yield');
    }

    if (oldestStalled) {
      for (const decision of arbitration) {
        if (decision.action === 'inside') {
          decisions.set(decision.vehicleId, 'inside');
        }
      }
      const insideIntents = safeIntents.filter((intent) => intent.inside);

      if (!insideIntents.some((inside) => junctionPathsConflict(oldestStalled, inside))) {
        decisions.set(oldestStalled.vehicleId, 'enter');
        markDeadlockRelease(context, oldestStalled.vehicleId);
      }
    } else {
      for (const decision of arbitration) {
        decisions.set(decision.vehicleId, decision.action);
      }
    }

    for (const intent of intents) {
      if (
        decisions.get(intent.vehicleId) !== 'yield' ||
        context.junctionWaitReasons.has(intent.vehicleId)
      ) {
        continue;
      }
      const occupied = safeIntents.some(
        (other) => other.inside && junctionPathsConflict(intent, other),
      );
      const priority = occupied
        ? undefined
        : safeIntents
            .map((other) => getPriorityYieldReason(intent, other))
            .find((reason) => reason !== undefined);
      context.junctionWaitReasons.set(
        intent.vehicleId,
        occupied ? 'junction-occupied' : (priority ?? 'junction-occupied'),
      );
    }
  }

  return decisions;
}

function addJunctionIntent(
  intentsByJunction: Map<string, JunctionIntent[]>,
  junctionId: string,
  intent: JunctionIntent,
): void {
  const intents = intentsByJunction.get(junctionId) ?? [];
  intents.push(intent);
  intentsByJunction.set(junctionId, intents);
}

function findJunctionForIntents(
  context: SimulationContext,
  map: CityMap,
  intents: readonly JunctionIntent[],
  policy: JunctionTrafficPolicy,
): string | undefined {
  const first = intents[0];

  if (!first) {
    return undefined;
  }

  const vehicleId = Number(first.vehicleId);
  const car = context.carEntities.find((entity) => entity.id === vehicleId);

  if (car) {
    const data = car.read(CarData);
    const edge = context.roadEdgesById.get(data.roadEdgeId);
    return data.insideJunction || data.reservationGranted ? data.reservationNodeId : edge?.to;
  }

  const bus = context.busEntities.find((entity) => entity.id === vehicleId);

  if (bus) {
    const data = bus.read(BusData);

    if (data.insideJunction || data.reservationGranted) {
      return data.reservationNodeId;
    }

    return policy.findBusJunctionApproach(context, map, data, 3.5)?.nodeId;
  }

  return undefined;
}

function getVehicleStallSinceTick(context: SimulationContext, vehicleId: string): number {
  const numericId = Number(vehicleId);
  const car = context.carEntities.find((entity) => entity.id === numericId);

  if (car) {
    return car.read(CarData).stallSinceTick;
  }

  const bus = context.busEntities.find((entity) => entity.id === numericId);
  return bus?.read(BusData).stallSinceTick ?? -1;
}

function markDeadlockRelease(context: SimulationContext, vehicleId: string): void {
  const numericId = Number(vehicleId);
  const car = context.carEntities.find((entity) => entity.id === numericId);

  if (car) {
    car.ref(CarData).deadlockReleaseTick = context.tick;
    return;
  }

  const bus = context.busEntities.find((entity) => entity.id === numericId);

  if (bus) {
    bus.ref(BusData).deadlockReleaseTick = context.tick;
  }
}
