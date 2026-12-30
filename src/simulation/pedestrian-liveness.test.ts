import { expect, it } from 'vitest';
import { createCitySimulation } from './city-simulation';

it('keeps each walking resident progressing and clears real crossings in the reported city', () => {
  const simulation = createCitySimulation({
    seed: 23,
    residentCount: 16,
    busCount: 2,
    carCount: 15,
    stopCount: 4,
    citySize: 4,
  });
  const tracking = new Map<
    number,
    {
      idle: number;
      maximumIdle: number;
      crossing: number;
      maximumCrossing: number;
      curb: number;
      maximumCurb: number;
      distance: number;
    }
  >();
  const vehicleWaits = new Map<number, { idle: number; maximumIdle: number }>();
  let previous = simulation.readFrame();
  const initialWalkers = previous.entities
    .filter((entity) => entity.kind === 'resident' && entity.stage === 'walking-to-destination')
    .map((entity) => entity.id);
  for (let tick = 0; tick < 1200; tick++) {
    simulation.step();
    const frame = simulation.readFrame();
    for (const resident of frame.entities) {
      if (resident.kind !== 'resident') {
        const beforeVehicle = previous.entities.find((entity) => entity.id === resident.id);
        if (beforeVehicle) {
          const moved = Math.hypot(
            resident.current.x - beforeVehicle.current.x,
            resident.current.z - beforeVehicle.current.z,
          );
          const state = vehicleWaits.get(resident.id) ?? { idle: 0, maximumIdle: 0 };
          state.idle = moved < 0.0001 ? state.idle + 1 : 0;
          state.maximumIdle = Math.max(state.maximumIdle, state.idle);
          vehicleWaits.set(resident.id, state);
        }
        continue;
      }
      const before = previous.entities.find((entity) => entity.id === resident.id);
      if (!before) {
        continue;
      }
      const moved = Math.hypot(
        resident.current.x - before.current.x,
        resident.current.z - before.current.z,
      );
      const walking =
        resident.stage === 'walking-to-stop' || resident.stage === 'walking-to-destination';
      const state = tracking.get(resident.id) ?? {
        idle: 0,
        maximumIdle: 0,
        crossing: 0,
        maximumCrossing: 0,
        curb: 0,
        maximumCurb: 0,
        distance: 0,
      };
      state.idle = walking && moved < 0.0001 ? state.idle + 1 : 0;
      state.maximumIdle = Math.max(state.maximumIdle, state.idle);
      state.crossing = resident.stage === 'crossing' ? state.crossing + 1 : 0;
      state.maximumCrossing = Math.max(state.maximumCrossing, state.crossing);
      state.curb = resident.stage === 'curb-wait' ? state.curb + 1 : 0;
      state.maximumCurb = Math.max(state.maximumCurb, state.curb);
      if (walking || resident.stage === 'crossing') {
        state.distance += moved;
      }
      tracking.set(resident.id, state);
    }
    previous = frame;
  }
  for (const [id, state] of tracking) {
    expect(state.maximumIdle, 'walking resident ' + id).toBeLessThan(150);
    expect(state.maximumCrossing, 'crossing resident ' + id).toBeLessThan(180);
    expect(state.maximumCurb, 'waiting resident ' + id).toBeLessThan(960);
  }
  for (const [id, state] of vehicleWaits) {
    expect(state.maximumIdle, 'vehicle ' + id).toBeLessThan(960);
  }
  for (const id of initialWalkers) {
    expect(tracking.get(id)?.distance ?? 0, 'initial walker ' + id).toBeGreaterThan(2);
  }
  expect(simulation.readFrame().stats.completedTrips).toBeGreaterThan(0);
  simulation.dispose();
}, 60000);
