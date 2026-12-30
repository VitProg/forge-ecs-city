import { describe, expect, it } from 'vitest';
import { createCitySimulation } from './city-simulation';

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

  it('runs the four-by-four city with mixed travel modes, three buses, signals, and cars', () => {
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
    expect(initialFrame.map.signals).toHaveLength(6);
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

    for (let tick = 0; tick < 600; tick++) {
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
    }

    expect(sawPassengerBoard).toBe(true);
    expect(sawTrafficStop).toBe(true);
    simulation.dispose();
  }, 20_000);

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
  });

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
  });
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
