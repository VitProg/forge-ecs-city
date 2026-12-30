import { expect, it } from 'vitest';
import { createCitySimulation } from './city-simulation';

it('clears individual pedestrian stalls in the reported busy six-by-six city', () => {
  const simulation = createCitySimulation({
    seed: 23,
    residentCount: 200,
    busCount: 3,
    carCount: 50,
    stopCount: 6,
    citySize: 6,
  });
  const tracking = new Map<number, { idle: number; maximumIdle: number }>();
  let previous = simulation.readFrame();
  try {
    expect(previous.stats.residents).toBe(200);
    for (let tick = 0; tick < 2400; tick++) {
      simulation.step();
      const frame = simulation.readFrame();
      const before = new Map(
        previous.entities.map((entity) => {
          return [entity.id, entity] as const;
        }),
      );
      for (const entity of frame.entities) {
        if (entity.kind !== 'resident') {
          continue;
        }
        const old = before.get(entity.id);
        const state = tracking.get(entity.id) ?? { idle: 0, maximumIdle: 0 };
        const walking =
          entity.stage === 'walking-to-stop' ||
          entity.stage === 'walking-to-destination' ||
          entity.stage === 'crossing';
        const moved = old
          ? Math.hypot(entity.current.x - old.current.x, entity.current.z - old.current.z)
          : 1;
        state.idle = walking && moved < 0.0001 ? state.idle + 1 : 0;
        state.maximumIdle = Math.max(state.maximumIdle, state.idle);
        tracking.set(entity.id, state);
      }
      previous = frame;
    }
    const stalled = [...tracking]
      .filter(([, state]) => {
        return state.maximumIdle > 960;
      })
      .map(([id, state]) => {
        const entity = previous.entities.find((candidate) => {
          return candidate.id === id;
        });
        return {
          id,
          ...state,
          stage: entity?.stage,
          position: entity?.current,
          target: entity?.targetId,
        };
      });
    expect(stalled).toEqual([]);
  } finally {
    simulation.dispose();
  }
}, 600000);
