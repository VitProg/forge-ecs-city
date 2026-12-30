import { describe, expect, it } from 'vitest';
import { createCitySimulation } from './city-simulation';
import { junctionPathsConflict, type JunctionIntent } from './traffic-policy';

describe('city simulation', () => {
  it('uses the ECS as the authoritative source and stays deterministic for a seed', () => {
    const left = createCitySimulation({ seed: 423, residentCount: 16, busCapacity: 5 });
    const right = createCitySimulation({ seed: 423, residentCount: 16, busCapacity: 5 });

    for (let tick = 0; tick < 240; tick++) {
      left.step();
      right.step();
    }

    expect(left.readFrame()).toEqual(right.readFrame());
    expect(left.readFrame().entities.filter((entity) => entity.kind === 'resident')).toHaveLength(
      16,
    );
    left.dispose();
    right.dispose();
  });

  it('connects every block entrance to every curbside platform on both map presets', () => {
    for (const stopCount of [4, 6] as const) {
      const simulation = createCitySimulation({ seed: 19, residentCount: 1, stopCount });
      const adjacency = new Map<string, string[]>();

      for (const edge of simulation.map.edges) {
        if (edge.mode !== 'walk') {
          continue;
        }

        adjacency.set(edge.from, [...(adjacency.get(edge.from) ?? []), edge.to]);
      }

      for (const block of simulation.map.blocks) {
        const reachable = new Set([block.entranceNodeId]);
        const queue = [block.entranceNodeId];

        while (queue.length > 0) {
          const current = queue.shift();

          if (!current) {
            continue;
          }

          for (const next of adjacency.get(current) ?? []) {
            if (!reachable.has(next)) {
              reachable.add(next);
              queue.push(next);
            }
          }
        }

        expect(simulation.map.stops.every((stop) => reachable.has(stop.platformNodeId))).toBe(true);
      }

      simulation.dispose();
    }
  });

  it('keeps walkers around junctions and aligns stops before their crosswalks', () => {
    for (const stopCount of [4, 6] as const) {
      const simulation = createCitySimulation({ seed: 8, residentCount: 1, stopCount });
      const map = simulation.map;
      const nodeById = new Map(map.nodes.map((node) => [node.id, node]));

      expect(map.crosswalks).toHaveLength(80);
      expect(
        map.edges
          .filter((edge) => edge.mode === 'walk')
          .every((edge) => {
            const from = nodeById.get(edge.from)?.position;
            const to = nodeById.get(edge.to)?.position;
            return from !== undefined && to !== undefined && (from.x === to.x || from.y === to.y);
          }),
      ).toBe(true);
      expect(
        map.nodes.every(
          (node) =>
            node.kind !== 'crossing' ||
            !map.nodes.some(
              (junction) =>
                junction.kind === 'road' &&
                junction.position.x === node.position.x &&
                junction.position.y === node.position.y,
            ),
        ),
      ).toBe(true);

      for (const stop of map.stops) {
        const crosswalk = map.crosswalks.find((entry) => entry.id === stop.crosswalkId);
        const platformNode = nodeById.get(stop.platformNodeId);
        const nextStop = map.stops[(stop.routeIndex + 1) % map.stops.length];
        const busEdge = map.edges.find(
          (edge) =>
            edge.mode === 'bus' && edge.from === stop.nodeId && edge.to === nextStop?.nodeId,
        );
        const routePoints = [stop.position, ...(busEdge?.via ?? []), nextStop?.position];
        const crosswalkMidpoint = crosswalk
          ? {
              x: (crosswalk.from.x + crosswalk.to.x) / 2,
              y: (crosswalk.from.y + crosswalk.to.y) / 2,
            }
          : { x: 0, y: 0 };
        const curbGap = crosswalk
          ? Math.min(
              Math.hypot(
                stop.platformPosition.x - crosswalk.from.x,
                stop.platformPosition.y - crosswalk.from.y,
              ),
              Math.hypot(
                stop.platformPosition.x - crosswalk.to.x,
                stop.platformPosition.y - crosswalk.to.y,
              ),
            )
          : 0;

        expect(crosswalk).toBeDefined();
        expect(crosswalk?.width).toBe(2.8);
        expect(platformNode?.position).toEqual(stop.platformPosition);
        expect(
          Math.hypot(
            stop.platformPosition.x - stop.position.x,
            stop.platformPosition.y - stop.position.y,
          ),
        ).toBeCloseTo(1.6);
        expect(stop.crosswalkId).toBeDefined();
        expect(
          Math.hypot(stop.position.x - crosswalkMidpoint.x, stop.position.y - crosswalkMidpoint.y),
        ).toBeGreaterThanOrEqual(1.8);
        expect(curbGap).toBeGreaterThanOrEqual(1.8);
        expect(curbGap).toBeLessThan(10);
        expect(
          routePoints.slice(1).every((point, index) => {
            const previous = routePoints[index];
            return (
              point !== undefined &&
              previous !== undefined &&
              (point.x === previous.x || point.y === previous.y)
            );
          }),
        ).toBe(true);
      }

      simulation.dispose();
    }
  });

  it('moves a seeded car through the road graph while a lone pedestrian crosses', () => {
    const simulation = createCitySimulation({
      seed: 236,
      residentCount: 1,
      busCount: 0,
      carCount: 1,
      stopCount: 4,
    });
    let sawCurbWait = false;
    let sawPedestrianCrossing = false;
    let sawVehicleYield = false;
    let sawVehicleResume = false;
    let previousCarEdge = simulation
      .readFrame()
      .entities.find((entity) => entity.kind === 'car')?.roadEdgeId;
    let sawRoadEdgeChange = false;

    for (let tick = 0; tick < 1_800; tick++) {
      simulation.step();
      const frame = simulation.readFrame();
      const resident = frame.entities.find((entity) => entity.kind === 'resident');
      const car = frame.entities.find((entity) => entity.kind === 'car');
      sawCurbWait ||= resident?.stage === 'curb-wait';
      sawPedestrianCrossing ||= resident?.stage === 'crossing';
      sawVehicleYield ||= car?.state === 'yielding';
      sawVehicleResume ||= sawVehicleYield && car?.state === 'driving';

      if (car?.roadEdgeId && previousCarEdge !== car.roadEdgeId) {
        sawRoadEdgeChange = true;
        previousCarEdge = car.roadEdgeId;
      }
    }

    expect(sawCurbWait).toBe(true);
    expect(sawPedestrianCrossing).toBe(true);
    expect(sawVehicleYield).toBe(true);
    expect(sawVehicleResume).toBe(true);
    expect(sawRoadEdgeChange).toBe(true);
    simulation.dispose();
  }, 20_000);

  it('uses repeatable seeded road turns without immediate U-turns', () => {
    const first = createCitySimulation({ seed: 812, residentCount: 1, busCount: 0, carCount: 2 });
    const repeated = createCitySimulation({
      seed: 812,
      residentCount: 1,
      busCount: 0,
      carCount: 2,
    });
    const differentSeed = createCitySimulation({
      seed: 813,
      residentCount: 1,
      busCount: 0,
      carCount: 2,
    });
    const seenEdges = new Set<string>();
    let distinctSeedSignature = false;

    for (let tick = 0; tick < 240; tick++) {
      first.step();
      repeated.step();
      differentSeed.step();
      const firstCars = first.readFrame().entities.filter((entity) => entity.kind === 'car');
      const repeatedCars = repeated.readFrame().entities.filter((entity) => entity.kind === 'car');
      const otherCars = differentSeed
        .readFrame()
        .entities.filter((entity) => entity.kind === 'car');
      const edgeSignature = (cars: typeof firstCars): string =>
        cars.map((car) => `${car.roadEdgeId}/${car.nextRoadEdgeId}`).join('|');

      expect(edgeSignature(firstCars)).toBe(edgeSignature(repeatedCars));
      distinctSeedSignature ||= edgeSignature(firstCars) !== edgeSignature(otherCars);

      for (const car of firstCars) {
        if (car.roadEdgeId) {
          seenEdges.add(car.roadEdgeId);
        }
        const currentEdge = first.readFrame().map.edges.find((edge) => edge.id === car.roadEdgeId);
        const nextEdge = first.readFrame().map.edges.find((edge) => edge.id === car.nextRoadEdgeId);

        if (!currentEdge || !nextEdge) {
          continue;
        }

        const nonReverseExits = first
          .readFrame()
          .map.edges.filter(
            (edge) =>
              edge.mode === 'road' && edge.from === currentEdge.to && edge.to !== currentEdge.from,
          );

        if (nonReverseExits.length > 0) {
          expect(nextEdge.to).not.toBe(currentEdge.from);
        }
      }
    }

    expect(seenEdges.size).toBeGreaterThan(2);
    expect(distinctSeedSignature).toBe(true);
    first.dispose();
    repeated.dispose();
    differentSeed.dispose();
  }, 20_000);

  it('reserves a shared junction for two cars and a bus until each rear clears', () => {
    const simulation = createCitySimulation({
      seed: 230,
      residentCount: 1,
      busCount: 1,
      busCapacity: 2,
      carCount: 2,
      stopCount: 4,
    });
    const enteredIds = new Set<number>();
    const clearedIds = new Set<number>();
    let sawCarReservation = false;
    let sawBusReservation = false;

    for (let tick = 0; tick < 600; tick++) {
      simulation.step();
      const insideVehicles = simulation
        .readFrame()
        .entities.filter(
          (entity) =>
            (entity.kind === 'bus' || entity.kind === 'car') &&
            entity.insideJunction &&
            entity.junctionId &&
            entity.junctionApproach &&
            entity.junctionExit,
        );
      const insideIds = new Set(insideVehicles.map((entity) => entity.id));

      for (const entity of insideVehicles) {
        enteredIds.add(entity.id);
        sawCarReservation ||= entity.kind === 'car';
        sawBusReservation ||= entity.kind === 'bus';
      }
      for (const id of enteredIds) {
        if (!insideIds.has(id)) {
          clearedIds.add(id);
        }
      }

      for (let leftIndex = 0; leftIndex < insideVehicles.length; leftIndex++) {
        const left = insideVehicles[leftIndex];

        if (!left?.junctionId || !left.junctionApproach || !left.junctionExit) {
          continue;
        }

        for (let rightIndex = leftIndex + 1; rightIndex < insideVehicles.length; rightIndex++) {
          const right = insideVehicles[rightIndex];

          if (
            !right?.junctionId ||
            !right.junctionApproach ||
            !right.junctionExit ||
            left.junctionId !== right.junctionId
          ) {
            continue;
          }

          expect(
            junctionPathsConflict(
              {
                vehicleId: String(left.id),
                arrivalTick: 0,
                approachDirection: left.junctionApproach,
                exitDirection: left.junctionExit,
                stopped: false,
                inside: true,
              },
              {
                vehicleId: String(right.id),
                arrivalTick: 0,
                approachDirection: right.junctionApproach,
                exitDirection: right.junctionExit,
                stopped: false,
                inside: true,
              },
            ),
          ).toBe(false);
        }
      }
    }

    expect(sawCarReservation).toBe(true);
    expect(sawBusReservation).toBe(true);
    expect(clearedIds.size).toBeGreaterThan(0);
    simulation.dispose();
  }, 20_000);

  it('changes the initial trip assignment when the seed changes', () => {
    const first = createCitySimulation({ seed: 423, residentCount: 16 });
    const second = createCitySimulation({ seed: 424, residentCount: 16 });
    const signature = (simulation: ReturnType<typeof createCitySimulation>): string =>
      simulation
        .readFrame()
        .entities.filter((entity) => entity.kind === 'resident')
        .map((entity) => `${entity.stopId}/${entity.destinationId}`)
        .join('|');

    expect(signature(first)).not.toBe(signature(second));
    first.dispose();
    second.dispose();
  });

  it('runs the four-by-four city with mixed travel modes, buses, crossings, and cars', () => {
    const simulation = createCitySimulation({
      seed: 230,
      residentCount: 200,
      busCount: 3,
      busCapacity: 18,
      carCount: 50,
      stopCount: 6,
    });
    simulation.step();
    const initialFrame = simulation.readFrame();

    expect(initialFrame.map.blocks).toHaveLength(16);
    expect(initialFrame.map.crosswalks).toHaveLength(80);
    expect(initialFrame.map.edges.filter((edge) => edge.mode === 'road')).toHaveLength(80);
    const nodeKinds = new Map(initialFrame.map.nodes.map((node) => [node.id, node.kind]));
    const pedestrianEdges = initialFrame.map.edges.filter((edge) => edge.mode === 'walk');
    expect(
      pedestrianEdges.every(
        (edge) => nodeKinds.get(edge.from) !== 'road' && nodeKinds.get(edge.to) !== 'road',
      ),
    ).toBe(true);
    expect(
      initialFrame.map.stops.every((stop) => nodeKinds.get(stop.platformNodeId) === 'sidewalk'),
    ).toBe(true);
    expect(initialFrame.stats.buses).toBe(3);
    expect(initialFrame.stats.cars).toBe(50);
    expect(
      initialFrame.entities.some(
        (entity) => entity.kind === 'resident' && entity.travelMode === 'walk',
      ),
    ).toBe(true);
    expect(
      initialFrame.entities.some(
        (entity) => entity.kind === 'resident' && entity.travelMode === 'bus',
      ),
    ).toBe(true);
    let sawPassengerBoard = false;
    let sawTrafficStop = false;
    let sawJunctionReservation = false;
    const enteredJunctions = new Set<number>();
    const clearedJunctions = new Set<number>();

    for (let tick = 0; tick < 240; tick++) {
      simulation.step();
      const frame = simulation.readFrame();
      const buses = frame.entities.filter((entity) => entity.kind === 'bus');
      const cars = frame.entities.filter((entity) => entity.kind === 'car');

      expect(buses.every((bus) => (bus.passengerCount ?? 0) <= (bus.capacity ?? 0))).toBe(true);
      expect(cars).toHaveLength(50);
      expect(frame.stats.onboardResidents).toBe(
        buses.reduce((sum, bus) => sum + (bus.passengerCount ?? 0), 0),
      );
      sawPassengerBoard ||= frame.stats.onboardResidents > 0;
      sawTrafficStop ||= cars.some((car) => car.state === 'stopped');
      expect(frame.stats.unreachableResidents).toBe(0);

      const insideVehicles = frame.entities.filter(
        (entity) =>
          (entity.kind === 'bus' || entity.kind === 'car') &&
          entity.insideJunction &&
          entity.junctionId &&
          entity.junctionApproach &&
          entity.junctionExit,
      );
      const insideIds = new Set(insideVehicles.map((entity) => entity.id));

      for (const entity of insideVehicles) {
        enteredJunctions.add(entity.id);
      }
      for (const id of enteredJunctions) {
        if (!insideIds.has(id)) {
          clearedJunctions.add(id);
        }
      }
      sawJunctionReservation ||= insideVehicles.length > 0;

      for (let leftIndex = 0; leftIndex < insideVehicles.length; leftIndex++) {
        const left = insideVehicles[leftIndex];

        if (!left?.junctionId || !left.junctionApproach || !left.junctionExit) {
          continue;
        }

        for (let rightIndex = leftIndex + 1; rightIndex < insideVehicles.length; rightIndex++) {
          const right = insideVehicles[rightIndex];

          if (
            !right?.junctionId ||
            !right.junctionApproach ||
            !right.junctionExit ||
            left.junctionId !== right.junctionId
          ) {
            continue;
          }

          const leftIntent: JunctionIntent = {
            vehicleId: String(left.id),
            arrivalTick: 0,
            approachDirection: left.junctionApproach,
            exitDirection: left.junctionExit,
            stopped: false,
            inside: true,
          };
          const rightIntent: JunctionIntent = {
            vehicleId: String(right.id),
            arrivalTick: 0,
            approachDirection: right.junctionApproach,
            exitDirection: right.junctionExit,
            stopped: false,
            inside: true,
          };

          expect(junctionPathsConflict(leftIntent, rightIntent)).toBe(false);
        }
      }
    }

    expect(sawPassengerBoard).toBe(true);
    expect(sawTrafficStop).toBe(true);
    expect(sawJunctionReservation).toBe(true);
    expect(clearedJunctions.size).toBeGreaterThan(0);
    simulation.dispose();
  }, 30_000);

  it('completes a real transit trip from queue through destination', () => {
    const simulation = createCitySimulation({
      seed: 230,
      residentCount: 16,
      busCount: 1,
      busCapacity: 16,
      stopCount: 4,
    });

    for (let tick = 0; tick < 4_800; tick++) {
      simulation.step();
    }

    const transitResident = simulation
      .readFrame()
      .entities.find(
        (entity) =>
          entity.kind === 'resident' &&
          (entity.transitBoardings ?? 0) > 0 &&
          (entity.transitAlightings ?? 0) > 0 &&
          (entity.completedTransitTrips ?? 0) > 0,
      );

    expect(simulation.readFrame().stats.completedTransitTrips).toBeGreaterThan(0);
    expect(transitResident).toBeDefined();
    expect(transitResident?.completedTransitTrips).toBeGreaterThan(0);
    simulation.dispose();
  }, 20_000);

  it('keeps occupancy bounded and never emits a passenger twice', () => {
    const simulation = createCitySimulation({ seed: 17, residentCount: 16, busCapacity: 4 });

    for (let tick = 0; tick < 900; tick++) {
      simulation.step();
      const frame = simulation.readFrame();
      const residents = frame.entities.filter((entity) => entity.kind === 'resident');
      const buses = frame.entities.filter((entity) => entity.kind === 'bus');

      expect(new Set(residents.map((resident) => resident.id)).size).toBe(residents.length);
      expect(buses.every((bus) => (bus.passengerCount ?? 0) <= (bus.capacity ?? 0))).toBe(true);
      expect(frame.stats.onboardResidents).toBe(
        buses.reduce((sum, bus) => sum + (bus.passengerCount ?? 0), 0),
      );
    }

    simulation.dispose();
  });

  it('boards passengers in stable FIFO order at each stop', () => {
    const simulation = createCitySimulation({ seed: 33, residentCount: 24, busCapacity: 3 });

    for (let tick = 0; tick < 1600; tick++) {
      simulation.step();
      const residents = simulation
        .readFrame()
        .entities.filter((entity) => entity.kind === 'resident');
      const waitingByStop = new Map<string, number[]>();

      for (const resident of residents) {
        if (
          resident.stage !== 'waiting' ||
          !resident.stopId ||
          resident.queueSequence === undefined
        ) {
          continue;
        }
        const waiting = waitingByStop.get(resident.stopId) ?? [];
        waiting.push(resident.queueSequence);
        waitingByStop.set(resident.stopId, waiting);
      }

      for (const resident of residents) {
        if (
          resident.stage !== 'riding' ||
          !resident.stopId ||
          resident.queueSequence === undefined
        ) {
          continue;
        }
        const waiting = waitingByStop.get(resident.stopId) ?? [];
        expect(waiting.every((sequence) => sequence > resident.queueSequence!)).toBe(true);
      }
    }

    simulation.dispose();
  }, 20_000);
  it('completes trips and supports repeat journeys', () => {
    const simulation = createCitySimulation({ seed: 81, residentCount: 8, busCapacity: 8 });

    for (let tick = 0; tick < 12_000; tick++) {
      simulation.step();
    }

    const frame = simulation.readFrame();
    expect(frame.stats.completedTrips).toBeGreaterThan(8);
    const residents = frame.entities.filter((entity) => entity.kind === 'resident');
    expect(residents).toHaveLength(8);
    expect(residents.every((resident) => (resident.completedTrips ?? 0) > 0)).toBe(true);
    simulation.dispose();
  }, 20_000);

  it('keeps fractional time, supports pause, and resets the complete world', () => {
    const simulation = createCitySimulation({ seed: 12, residentCount: 6 });

    expect(simulation.advance(0.01, 1)).toBe(0);
    expect(simulation.advance(0.02, 0)).toBe(0);
    expect(simulation.advance(0.03, 0.25)).toBe(0);
    expect(simulation.readFrame().stats.tick).toBe(0);
    expect(simulation.advance(0.2, 1)).toBeGreaterThan(0);
    simulation.reset({ residentCount: 16, busCount: 3, carCount: 50, stopCount: 6, seed: 99 });
    expect(simulation.readFrame().stats.buses).toBe(3);
    expect(simulation.readFrame().stats.cars).toBe(50);
    expect(simulation.readFrame().map.stops).toHaveLength(6);
    for (let tick = 0; tick < 120; tick++) {
      simulation.step();
    }
    simulation.reset({ residentCount: 3, busCount: 1, carCount: 0, stopCount: 4, seed: 100 });
    expect(simulation.readFrame().stats.tick).toBe(0);
    expect(simulation.readFrame().stats.residents).toBe(3);
    expect(simulation.readFrame().stats.completedTrips).toBe(0);
    expect(simulation.readFrame().stats.completedTransitTrips).toBe(0);
    expect(simulation.readFrame().stats.cars).toBe(0);
    expect(simulation.readFrame().map.stops).toHaveLength(4);
    simulation.dispose();
  });
});
