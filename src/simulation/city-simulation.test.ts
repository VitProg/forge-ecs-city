import { describe, expect, it } from 'vitest';
import type { World } from '@forge-ecs/core';
import { createCitySimulation, createCitySimulationGenerator } from './city-simulation';
import { vehicleOverlapsCrosswalk } from '../features/traffic/utils/crosswalk-geometry';
import {
  junctionPathsConflict,
  type JunctionIntent,
} from '../features/traffic/policies/traffic-policy';
import { createFixedCityMap } from '../features/city-map/setup/fixed-city-map';
import { createCityStaticVisualLayout } from '../features/city-map/static-visual-layout';
import { createCityRoadSurfaceLayout } from '../features/city-map/road-surface-layout';
import { createCityParkVisualLayout } from '../features/city-map/park-visual-layout';
import { createCityCrosswalkVisualLayout } from '../features/city-map/crosswalk-visual-layout';
import { createCityGroundVisualLayout } from '../features/city-map/ground-visual-layout';

describe('city simulation', () => {
  it('omits per-frame actor records on demand and exposes matching tap-time ECS poses', () => {
    const simulation = createCitySimulation({
      seed: 314,
      citySize: 4,
      stopCount: 4,
      residentCount: 3,
      busCount: 1,
      carCount: 2,
    });
    const sparseFrame = simulation.readFrame({ includeEntityRecords: false });
    expect(sparseFrame.entities).toHaveLength(0);

    const fullFrame = simulation.readFrame();
    const visibleActors = fullFrame.entities.filter((entity) => entity.visible !== false);
    const pickableActors = simulation.readPickableActors(fullFrame.alpha);
    expect(pickableActors).toHaveLength(visibleActors.length);
    for (let index = 0; index < visibleActors.length; index += 1) {
      const record = visibleActors[index];
      const pickable = pickableActors[index];
      expect(record).toBeDefined();
      expect(pickable).toBeDefined();
      if (!record || !pickable) {
        continue;
      }
      expect(pickable.id).toBe(record.id);
      expect(pickable.kind).toBe(record.kind);
      expect(pickable.x).toBeCloseTo(
        record.previous.x + (record.current.x - record.previous.x) * fullFrame.alpha,
      );
      expect(pickable.z).toBeCloseTo(
        record.previous.z + (record.current.z - record.previous.z) * fullFrame.alpha,
      );
    }
    for (const stop of fullFrame.stops) {
      const expectedWaiting = fullFrame.entities.filter(
        (entity) =>
          entity.kind === 'resident' && entity.stage === 'waiting' && entity.stopId === stop.stopId,
      ).length;
      expect(stop.waitingCount).toBe(expectedWaiting);
    }
    const firstStop = fullFrame.stops[0];
    if (firstStop) {
      simulation.selectEntity('stop', firstStop.id);
      const selectedStopFrame = simulation.readFrame({ includeEntityRecords: false });
      expect(selectedStopFrame.selectedStop?.id).toBe(firstStop.id);
      for (const heading of selectedStopFrame.selectedStop?.busHeadings ?? []) {
        const bus = fullFrame.entities.find(
          (entity) => entity.kind === 'bus' && entity.id === heading.id,
        );
        expect(heading.rotationY).toBeCloseTo(bus?.current.rotationY ?? Number.NaN);
      }
    }
    expect(() => simulation.readPickableActors(1.1)).toThrow(/alpha/);
    simulation.dispose();
  });

  it('cancels a staged replacement without disposing the active runtime', () => {
    const active = createCitySimulation({
      seed: 11,
      citySize: 4,
      stopCount: 4,
      residentCount: 1,
      busCount: 1,
      carCount: 0,
    });
    const activeMap = active.map;
    const replacementMap = createFixedCityMap(6, 6, 22);
    const builder = createCitySimulationGenerator(
      { seed: 22, citySize: 6, stopCount: 6, residentCount: 10, busCount: 2, carCount: 2 },
      replacementMap,
    );

    const first = builder.next();
    expect(first.done).toBe(false);
    expect(active.map).toBe(activeMap);
    builder.return(undefined as never);
    expect(active.readFrame().map).toBe(activeMap);
    active.step();
    active.dispose();
  });

  it('accepts completed maps on creation and reset without replacing the live map on mismatch', () => {
    const config = {
      seed: 11,
      citySize: 4 as const,
      stopCount: 4 as const,
      residentCount: 1,
      busCount: 0,
      carCount: 0,
    };
    const initialMap = createFixedCityMap(config.stopCount, config.citySize, config.seed);
    const replacementMap = createFixedCityMap(6, 6, 22);
    const simulation = createCitySimulation(config, initialMap);

    expect(simulation.map).toBe(initialMap);
    simulation.reset({ seed: 22, citySize: 6, stopCount: 6 }, replacementMap);
    expect(simulation.map).toBe(replacementMap);

    expect(() => simulation.reset({ seed: 22, citySize: 6, stopCount: 6 }, initialMap)).toThrow(
      /map size/i,
    );
    expect(simulation.map).toBe(replacementMap);
    simulation.dispose();
  });

  it('notifies ECS world observers only after complete runtime replacement and on dispose', () => {
    const simulation = createCitySimulation({
      seed: 11,
      citySize: 4,
      stopCount: 4,
      residentCount: 1,
      busCount: 0,
      carCount: 0,
    });
    const observedWorlds: Array<World | undefined> = [];
    const unsubscribe = simulation.onEcsWorldChanged((world) => observedWorlds.push(world));
    const initialWorld = observedWorlds[0];
    const replacementMap = createFixedCityMap(6, 6, 22);

    simulation.reset({ seed: 22, citySize: 6, stopCount: 6 }, replacementMap);

    const replacementWorld = observedWorlds[1];
    expect(initialWorld).toBeDefined();
    expect(replacementWorld).toBeDefined();
    expect(replacementWorld).not.toBe(initialWorld);
    expect(observedWorlds).toHaveLength(2);
    expect(() =>
      simulation.reset({ seed: 22, citySize: 6, stopCount: 6 }, createFixedCityMap(4, 4, 11)),
    ).toThrow(/map size/i);
    expect(observedWorlds).toHaveLength(2);

    simulation.dispose();

    expect(observedWorlds).toEqual([initialWorld, replacementWorld, undefined]);
    unsubscribe();
  });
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
  }, 20_000);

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

      // The merged two-cell park removes one road and its two crossings.
      expect(map.crosswalks).toHaveLength(78);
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
        expect(crosswalk?.width).toBe(0.9);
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

  it('keeps the bus on its right lane through the turn and alongside each curbside stop', () => {
    const simulation = createCitySimulation({
      seed: 230,
      residentCount: 1,
      busCount: 1,
      carCount: 0,
      stopCount: 4,
    });
    const bus = simulation.readFrame().entities.find((entity) => entity.kind === 'bus');
    const firstStop = simulation.map.stops[0];
    const secondStop = simulation.map.stops[1];

    expect(bus).toBeDefined();
    expect(firstStop).toBeDefined();
    expect(secondStop).toBeDefined();
    if (!bus || !firstStop || !secondStop) {
      simulation.dispose();
      return;
    }

    simulation.selectEntity('bus', bus.id);
    const initialFrame = simulation.readFrame();
    expect(bus.current.x).toBeCloseTo(firstStop.position.x, 3);
    expect(bus.current.z).toBeCloseTo(firstStop.position.y - 0.56, 2);
    const selectedBusRecord = initialFrame.entities.find(
      (entity) => entity.kind === 'bus' && entity.id === bus.id,
    );
    expect(initialFrame.selectedDebug?.status).toBe(selectedBusRecord?.state);
    expect(initialFrame.selectedDebug?.targetId).toBe(selectedBusRecord?.targetId);
    expect(initialFrame.selectedDebug?.reason).toBe(selectedBusRecord?.waitReason);
    expect(initialFrame.selectedDebug?.previous).toEqual(selectedBusRecord?.previous);
    expect(initialFrame.selectedDebug?.current).toEqual(selectedBusRecord?.current);
    expect(initialFrame.selectedDebug?.visible).toBe(true);
    expect(initialFrame.selectedDebug?.remainingPoints[0]?.y).toBeCloseTo(
      firstStop.position.y - 0.56,
      2,
    );

    let atSecondStop = false;
    for (let tick = 0; tick < 600; tick++) {
      simulation.step();
      const currentBus = simulation.readFrame().entities.find((entity) => entity.kind === 'bus');
      if (currentBus?.routeIndex === 1 && currentBus.state === 'at-stop') {
        atSecondStop = true;
        expect(currentBus.current.x).toBeCloseTo(secondStop.position.x - 0.56, 2);
        expect(currentBus.current.z).toBeCloseTo(secondStop.position.y, 2);
        break;
      }
    }

    expect(atSecondStop).toBe(true);
    simulation.dispose();
  }, 20_000);

  it('keeps cars on the right side for all four directed road headings', () => {
    const simulation = createCitySimulation({
      seed: 230,
      residentCount: 1,
      busCount: 0,
      carCount: 64,
      stopCount: 4,
    });
    const seenDirections = new Set<string>();

    for (const car of simulation.readFrame().entities.filter((entity) => entity.kind === 'car')) {
      const edge = simulation.map.edges.find((candidate) => candidate.id === car.roadEdgeId);
      const from = simulation.map.nodes.find((node) => node.id === edge?.from);
      const to = simulation.map.nodes.find((node) => node.id === edge?.to);
      expect(edge).toBeDefined();
      expect(from).toBeDefined();
      expect(to).toBeDefined();
      if (!from || !to) {
        continue;
      }

      const dx = to.position.x - from.position.x;
      const dy = to.position.y - from.position.y;
      const direction =
        Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'east' : 'west') : dy > 0 ? 'north' : 'south';
      expect(car.current.rotationY).toBeCloseTo(Math.atan2(-dy, dx), 6);
      const rightX = -dy;
      const rightZ = dx;
      const displacementX = car.current.x - from.position.x;
      const displacementZ = car.current.z - from.position.y;
      const signedSide = rightX * displacementX + rightZ * displacementZ;
      expect(signedSide).toBeGreaterThan(0);

      // The renderer maps city +y to world +z, and local +x is vehicle forward.
      // With world up +y, forward × up is the physical right vector.
      const forwardWorld = { x: dx, y: 0, z: dy };
      const worldUp = { x: 0, y: 1, z: 0 };
      const physicalRight = {
        x: forwardWorld.y * worldUp.z - forwardWorld.z * worldUp.y,
        z: forwardWorld.x * worldUp.y - forwardWorld.y * worldUp.x,
      };
      expect(rightX).toBeCloseTo(physicalRight.x, 6);
      expect(rightZ).toBeCloseTo(physicalRight.z, 6);
      seenDirections.add(direction);
    }

    expect(seenDirections).toEqual(new Set(['east', 'north', 'south', 'west']));
    simulation.dispose();
  });

  it('keeps same-lane car followers at a safe gap behind buses', () => {
    const simulation = createCitySimulation({
      seed: 230,
      residentCount: 1,
      busCount: 2,
      busCapacity: 2,
      carCount: 40,
      stopCount: 4,
    });
    const busHalfLength = 1.1;
    const carHalfLength = 0.8;
    const requiredCenterGap = busHalfLength + carHalfLength + 0.55;
    let carsFollowingBus = 0;
    let minimumSameLaneGap = Number.POSITIVE_INFINITY;

    for (let tick = 0; tick < 400; tick++) {
      simulation.step();
      const vehicles = simulation
        .readFrame()
        .entities.filter((entity) => entity.kind === 'bus' || entity.kind === 'car');
      const bus = vehicles.find((entity) => entity.kind === 'bus');
      const carCandidates = vehicles.filter((entity) => entity.kind === 'car');
      if (!bus) {
        continue;
      }

      const busDirection = {
        x: Math.cos(bus.current.rotationY),
        y: -Math.sin(bus.current.rotationY),
      };

      for (const car of carCandidates) {
        const carDirection = {
          x: Math.cos(car.current.rotationY),
          y: -Math.sin(car.current.rotationY),
        };
        const directionDot = busDirection.x * carDirection.x + busDirection.y * carDirection.y;
        if (directionDot < 0.8) {
          continue;
        }

        const delta = {
          x: car.current.x - bus.current.x,
          y: car.current.z - bus.current.z,
        };
        const busToCar = delta.x * busDirection.x + delta.y * busDirection.y;
        const lateralDistance = Math.abs(delta.x * busDirection.y - delta.y * busDirection.x);
        if (lateralDistance > 0.85 || Math.abs(busToCar) > 8 || Math.abs(busToCar) < 0.01) {
          continue;
        }

        minimumSameLaneGap = Math.min(minimumSameLaneGap, Math.abs(busToCar));
        if (busToCar < 0) {
          carsFollowingBus++;
        }
      }
    }

    expect(carsFollowingBus).toBeGreaterThan(0);
    expect(minimumSameLaneGap).toBeGreaterThanOrEqual(requiredCenterGap - 0.01);
    simulation.dispose();
  }, 20_000);

  it('rebuilds the selected city size on reset from four through eight blocks', () => {
    const simulation = createCitySimulation({
      seed: 23,
      residentCount: 1,
      busCount: 0,
      carCount: 0,
      stopCount: 4,
      citySize: 4,
    });
    const mapFour = simulation.map;
    expect(mapFour.citySize).toBe(4);

    simulation.reset({ citySize: 6 });
    const mapSix = simulation.map;
    expect(mapSix.citySize).toBe(6);
    expect(mapSix).not.toBe(mapFour);
    expect(mapSix.bounds.maxX).toBeGreaterThan(mapFour.bounds.maxX);

    simulation.reset({ citySize: 8 });
    const mapEight = simulation.map;
    expect(mapEight.citySize).toBe(8);
    expect(mapEight).not.toBe(mapSix);
    expect(mapEight.bounds.maxX).toBeGreaterThan(mapSix.bounds.maxX);
    simulation.dispose();
  });

  it('starts residents across sidewalk, stop, bus, and building states with live ECS counts', () => {
    const simulation = createCitySimulation({
      seed: 230,
      residentCount: 16,
      busCount: 2,
      busCapacity: 18,
      carCount: 0,
      stopCount: 4,
    });
    const frame = simulation.readFrame();
    const residents = frame.entities.filter((entity) => entity.kind === 'resident');
    const countForStage = (stage: string) =>
      residents.filter((resident) => resident.stage === stage).length;

    expect(residents).toHaveLength(16);
    expect(countForStage('walking-to-destination')).toBeGreaterThan(0);
    expect(countForStage('waiting')).toBeGreaterThan(0);
    expect(countForStage('riding')).toBeGreaterThan(0);
    expect(countForStage('inside-building')).toBeGreaterThan(0);
    expect(
      residents
        .filter((resident) => resident.stage === 'inside-building')
        .every((resident) => resident.visible === false),
    ).toBe(true);
    expect(frame.stats.waitingResidents).toBe(countForStage('waiting'));
    expect(frame.stats.onboardResidents).toBe(countForStage('riding'));
    const staticVisualCount = createCityStaticVisualLayout(simulation.map).length;
    const roadSurfaceCount = createCityRoadSurfaceLayout(simulation.map).length;
    const parkVisualCount = createCityParkVisualLayout(simulation.map).length;
    const crosswalkVisualCount = createCityCrosswalkVisualLayout(simulation.map).length;
    expect(createCityGroundVisualLayout(simulation.map).visual.width).toBeGreaterThan(0);
    expect(frame.stats.ecsEntities).toBe(
      simulation.map.nodes.length +
        1 +
        staticVisualCount +
        roadSurfaceCount +
        parkVisualCount +
        crosswalkVisualCount +
        frame.stats.residents +
        frame.stats.buses +
        frame.stats.cars,
    );
    simulation.dispose();
  });

  it('keeps walkers making forward progress without crowd oscillation', () => {
    const simulation = createCitySimulation({
      seed: 236,
      residentCount: 16,
      busCount: 0,
      busCapacity: 1,
      carCount: 0,
      stopCount: 4,
    });
    const initial = new Map(
      simulation
        .readFrame()
        .entities.filter((entity) => entity.kind === 'resident')
        .map((entity) => [entity.id, entity.current]),
    );
    let previousFrame = simulation.readFrame();
    for (let tick = 0; tick < 90; tick += 1) {
      simulation.step();
      const frame = simulation.readFrame();
      const previousById = new Map(previousFrame.entities.map((entity) => [entity.id, entity]));
      const pedestrians = frame.entities.filter(
        (entity) =>
          entity.kind === 'resident' && entity.visible !== false && entity.stage !== 'riding',
      );
      for (const pedestrian of pedestrians) {
        const previous = previousById.get(pedestrian.id);
        if (previous?.kind === 'resident') {
          const stepDistance = Math.hypot(
            pedestrian.current.x - previous.current.x,
            pedestrian.current.z - previous.current.z,
          );
          expect(stepDistance).toBeLessThan(0.2);
        }
      }
      for (let leftIndex = 0; leftIndex < pedestrians.length; leftIndex += 1) {
        const left = pedestrians[leftIndex];
        if (!left) continue;
        for (let rightIndex = leftIndex + 1; rightIndex < pedestrians.length; rightIndex += 1) {
          const right = pedestrians[rightIndex];
          if (!right) continue;
          const separation = Math.hypot(
            left.current.x - right.current.x,
            left.current.z - right.current.z,
          );
          expect(separation).toBeGreaterThanOrEqual(
            ((left.crowdRadius ?? 0.2) + (right.crowdRadius ?? 0.2) + 0.08) / 1.5 - 0.001,
          );
        }
      }
      previousFrame = frame;
    }
    const finalResidents = simulation
      .readFrame()
      .entities.filter(
        (entity) =>
          entity.kind === 'resident' && entity.visible !== false && entity.stage !== 'waiting',
      );
    const progressed = finalResidents.filter((resident) => {
      const start = initial.get(resident.id);
      return (
        start !== undefined &&
        Math.hypot(resident.current.x - start.x, resident.current.z - start.z) > 0.3
      );
    });
    expect(progressed.length).toBeGreaterThan(2);
    simulation.dispose();
  });

  it('keeps the seeded crosswalk scene live without overlapping occupied crossings', () => {
    const simulation = createCitySimulation({
      seed: 23,
      residentCount: 16,
      busCount: 2,
      busCapacity: 18,
      carCount: 15,
      stopCount: 4,
    });
    const initialCars = new Map(
      simulation
        .readFrame()
        .entities.filter((entity) => entity.kind === 'car')
        .map((entity) => [entity.id, entity.current]),
    );
    const waitingTicks = new Map<number, number>();
    let maximumClearRightWait = 0;

    for (let tick = 0; tick < 1_200; tick++) {
      simulation.step();
      const frame = simulation.readFrame();
      const activeJunctions = new Set(
        frame.crossings
          .filter((crossing) => crossing.phase === 'crossing')
          .map(
            (crossing) =>
              frame.map.crosswalks.find((entry) => entry.id === crossing.crosswalkId)
                ?.junctionNodeId,
          )
          .filter((junctionId): junctionId is string => junctionId !== undefined),
      );

      for (const crossing of frame.crossings) {
        if (crossing.phase !== 'crossing') {
          continue;
        }

        const crosswalk = frame.map.crosswalks.find((entry) => entry.id === crossing.crosswalkId);

        expect(crosswalk).toBeDefined();
        if (!crosswalk) {
          throw new Error('Missing occupied crossing');
        }
        for (const vehicle of frame.entities) {
          if (vehicle.kind !== 'car' && vehicle.kind !== 'bus') {
            continue;
          }
          expect(
            vehicleOverlapsCrosswalk(
              { x: vehicle.current.x, y: vehicle.current.z },
              { x: Math.cos(vehicle.current.rotationY), y: -Math.sin(vehicle.current.rotationY) },
              vehicle.kind === 'bus' ? 1.1 : 0.8,
              crosswalk,
            ),
            'vehicle ' + vehicle.id + ' over occupied ' + crosswalk.id,
          ).toBe(false);
        }
      }

      for (const car of frame.entities.filter((entity) => entity.kind === 'car')) {
        const edge = frame.map.edges.find((candidate) => candidate.id === car.roadEdgeId);
        const junctionId = edge?.to;

        if (
          car.state !== 'yielding' ||
          car.waitReason !== 'wait-right' ||
          !junctionId ||
          activeJunctions.has(junctionId)
        ) {
          waitingTicks.set(car.id, 0);
          continue;
        }

        const ticks = (waitingTicks.get(car.id) ?? 0) + 1;
        waitingTicks.set(car.id, ticks);
        maximumClearRightWait = Math.max(maximumClearRightWait, ticks);
      }
    }

    const finalFrame = simulation.readFrame();
    const carsMoved = finalFrame.entities
      .filter((entity) => entity.kind === 'car')
      .filter((entity) => {
        const initial = initialCars.get(entity.id);
        return (
          initial !== undefined &&
          Math.hypot(entity.current.x - initial.x, entity.current.z - initial.z) > 4
        );
      }).length;

    expect(carsMoved).toBeGreaterThan(10);
    // The configured emergency recovery budget is thirty simulation seconds at 30 Hz.
    expect(maximumClearRightWait).toBeLessThan(30 * 30);
    expect(finalFrame.stats.completedTrips).toBeGreaterThan(0);
    simulation.dispose();
  }, 20_000);

  it('retains the junction deadlock watchdog trigger under dense vehicle pressure', () => {
    const simulation = createCitySimulation({
      seed: 23,
      residentCount: 1,
      busCount: 0,
      carCount: 50,
      stopCount: 4,
    });
    let sawDeadlockRelease = false;

    for (let tick = 0; tick < 1_200; tick++) {
      simulation.step();
      sawDeadlockRelease ||= simulation
        .readFrame()
        .entities.some(
          (entity) => entity.kind === 'car' && entity.waitReason === 'deadlock-release',
        );
    }

    expect(sawDeadlockRelease).toBe(true);
    simulation.dispose();
  }, 60_000);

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

    expect(initialFrame.map.blocks).toHaveLength(15);
    expect(initialFrame.map.crosswalks).toHaveLength(78);
    expect(initialFrame.map.edges.filter((edge) => edge.mode === 'road')).toHaveLength(78);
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
      sawTrafficStop ||= cars.some((car) => {
        return (
          (car.state === 'stopped' || car.state === 'yielding') &&
          Math.hypot(car.current.x - car.previous.x, car.current.z - car.previous.z) < 0.0001
        );
      });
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
  }, 120_000);

  it('completes a real transit trip from queue through destination', () => {
    const simulation = createCitySimulation({
      seed: 230,
      residentCount: 16,
      busCount: 2,
      busCapacity: 16,
      carCount: 0,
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
  }, 20_000);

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
    expect(residents.filter((resident) => (resident.completedTrips ?? 0) === 0)).toEqual([]);
    simulation.dispose();
  }, 180_000);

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

it('creates all two hundred residents in the reported six-by-six busy city', () => {
  const simulation = createCitySimulation({
    seed: 23,
    residentCount: 200,
    busCount: 3,
    carCount: 50,
    stopCount: 6,
    citySize: 6,
  });
  const frame = simulation.readFrame();
  expect(frame.stats.residents).toBe(200);
  expect(frame.entities.filter((entity) => entity.kind === 'resident')).toHaveLength(200);
  expect(frame.entities.some((entity) => entity.kind === 'resident' && entity.visible)).toBe(true);
  simulation.dispose();
}, 30000);
