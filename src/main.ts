import '@pixi/3d';
import './styles/app.css';

import { createCityRenderer } from './render/createCityRenderer';
import { createCitySimulation } from './simulation/city-simulation';
import type { CityRenderFrame, RenderEntityRecord } from './shared/contracts';
import { createAppShell } from './ui/createAppShell';

const root = document.querySelector<HTMLElement>('#app');
if (!root) {
  throw new Error('The app root element is missing.');
}

const shell = createAppShell(root);
const simulation = createCitySimulation({
  seed: 23,
  residentCount: 16,
  busCount: 2,
  carCount: 15,
  stopCount: 4,
});
const UI_INTERVAL_SECONDS = 0.18;
let renderer: Awaited<ReturnType<typeof createCityRenderer>> | undefined;
let running = true;
let speed = Number(shell.speedSelect.value);
let lastTimestamp = performance.now();
let uiElapsed = 0;
let animationFrame = 0;
let selectedKey = '';
let inspectedStopId: string | undefined;
type CityPreset = 'trip' | 'city' | 'custom';

let currentPreset: CityPreset = 'trip';
let currentConfig = {
  seed: 23,
  residentCount: 16,
  busCount: 2,
  carCount: 15,
  stopCount: 4 as 4 | 6,
};

const renderStats = (frame: CityRenderFrame): void => {
  const { stats } = frame;
  const busLabel = stats.buses === 1 ? 'bus' : 'buses';
  root.querySelector<HTMLElement>('#city-title')!.textContent =
    `${frame.map.stops.length} stops. ${stats.buses} ${busLabel}. A day in motion.`;
  shell.stats.innerHTML = `
    <div><strong>${stats.residents}</strong><span>residents</span></div>
    <div><strong>${stats.waitingResidents}</strong><span>in line</span></div>
    <div><strong>${stats.onboardResidents}</strong><span>on bus</span></div>
    <div><strong>${stats.completedTrips}</strong><span>arrived</span></div>
    <div><strong>${stats.cars}</strong><span>cars</span></div>
  `;
};

const entityLabel = (entity: RenderEntityRecord): string => {
  const subject = entity.kind === 'bus' ? `Bus ${entity.id}` : `Resident ${entity.id}`;
  const detail = entity.stage ? entity.stage.replaceAll('-', ' ') : (entity.state ?? '');
  return `${subject}${detail ? ` · ${detail}` : ''}`;
};

const renderInspector = (frame: CityRenderFrame): void => {
  if (inspectedStopId) {
    const stop = frame.map.stops.find((record) => record.id === inspectedStopId);
    if (stop) {
      const crossing = frame.crossings.find((record) => record.crosswalkId === stop.crosswalkId);
      shell.inspector.innerHTML = `
        <div class="inspector-name"><b>${stop.name}</b><span>bus stop</span></div>
        <dl><div><dt>Route order</dt><dd>${stop.routeIndex + 1} of ${frame.map.stops.length}</dd></div>
          <div><dt>Waiting line</dt><dd>${frame.entities.filter((entity) => entity.kind === 'resident' && entity.stage === 'waiting' && entity.stopId === stop.id).length} residents</dd></div>
          <div><dt>Platform node</dt><dd>${stop.platformNodeId}</dd></div>
          ${crossing ? `<div><dt>Crosswalk</dt><dd>${crossing.phase} · ${crossing.waitingCount} waiting · ${crossing.crossingCount} crossing</dd></div>` : ''}</dl>
      `;
      return;
    }
  }
  const choices = frame.entities.filter((entity) => entity.kind !== 'car');
  const nextKey = shell.selection.value;
  if (nextKey !== selectedKey) {
    selectedKey = nextKey;
  }
  const currentOptions = [...shell.selection.options].map((option) => option.value);
  const nextOptions = choices.map((entity) => `${entity.kind}:${entity.id}`);
  if (currentOptions.join(',') !== nextOptions.join(',')) {
    shell.selection.innerHTML = choices
      .map(
        (entity) => `<option value="${entity.kind}:${entity.id}">${entityLabel(entity)}</option>`,
      )
      .join('');
    if (nextOptions.includes(selectedKey)) {
      shell.selection.value = selectedKey;
    } else if (choices[0]) {
      shell.selection.value = `${choices[0].kind}:${choices[0].id}`;
      selectedKey = shell.selection.value;
    }
  }
  for (let index = 0; index < choices.length; index += 1) {
    const option = shell.selection.options[index];
    const entity = choices[index];
    if (option && entity) {
      option.textContent = entityLabel(entity);
    }
  }

  const [kind, rawId] = shell.selection.value.split(':');
  const selected = choices.find((entity) => entity.kind === kind && String(entity.id) === rawId);
  if (!selected) {
    shell.inspector.innerHTML = '<p class="empty-state">No entities available.</p>';
    return;
  }
  if (selected.kind === 'resident') {
    simulation.selectResident(selected.id);
  }
  const target = selected.destinationId ?? selected.targetId ?? selected.stopId ?? '—';
  shell.inspector.innerHTML = `
    <div class="inspector-name"><b>${entityLabel(selected)}</b><span>${selected.kind}</span></div>
    <dl>
      <div><dt>Trip stage</dt><dd>${selected.stage ?? selected.state ?? '—'}</dd></div>
      ${selected.stage === 'curb-wait' ? '<div><dt>Right of way</dt><dd>Waiting for a safe gap</dd></div>' : ''}
      ${selected.kind !== 'resident' && selected.state === 'yielding' ? '<div><dt>Right of way</dt><dd>Yielding</dd></div>' : ''}
      <div><dt>Travel mode</dt><dd>${selected.travelMode ?? '—'}</dd></div>
      <div><dt>Target</dt><dd>${target}</dd></div>
      <div><dt>Route point</dt><dd>${selected.routeIndex ?? '—'}</dd></div>
      <div><dt>Queue order</dt><dd>${selected.queueSequence ?? '—'}</dd></div>
      <div><dt>Occupancy</dt><dd>${selected.passengerCount ?? 0}${selected.capacity ? ` / ${selected.capacity}` : ''}</dd></div>
    </dl>
  `;
};

const renderStops = (frame: CityRenderFrame): void => {
  const stopList = root.querySelector<HTMLElement>('#stop-list');
  if (!stopList) {
    return;
  }
  const existingButtons = [...stopList.querySelectorAll<HTMLButtonElement>('.stop-chip')];
  const stopsMatch =
    existingButtons.length === frame.map.stops.length &&
    existingButtons.every((button, index) => button.dataset.stop === frame.map.stops[index]?.id);
  if (!stopsMatch) {
    stopList.innerHTML = frame.map.stops
      .map((stop) => `<button type="button" class="stop-chip" data-stop="${stop.id}"></button>`)
      .join('');
    stopList.querySelectorAll<HTMLButtonElement>('.stop-chip').forEach((button) => {
      button.addEventListener('click', () => {
        const currentFrame = simulation.readFrame();
        const stop = currentFrame.map.stops.find((record) => record.id === button.dataset.stop);
        if (!stop) {
          return;
        }
        inspectedStopId = stop.id;
        renderInspector(currentFrame);
      });
    });
  }

  for (const stop of frame.map.stops) {
    const button = stopList.querySelector<HTMLButtonElement>(`[data-stop="${stop.id}"]`);
    if (!button) {
      continue;
    }
    const waitingCount = frame.entities.filter(
      (entity) =>
        entity.kind === 'resident' && entity.stage === 'waiting' && entity.stopId === stop.id,
    ).length;
    button.innerHTML = `${stop.name}<span>${waitingCount} waiting · Stop ${stop.routeIndex + 1}</span>`;
  }
};

void createCityRenderer(shell.viewport)
  .then((createdRenderer) => {
    renderer = createdRenderer;
    shell.status.textContent = '3D scene ready';
    const frame = simulation.readFrame();
    renderer.render(frame);
    renderStats(frame);
    renderInspector(frame);
    renderStops(frame);

    const tick = (timestamp: number): void => {
      const elapsed = Math.max(0, Math.min(0.1, (timestamp - lastTimestamp) / 1000));
      lastTimestamp = timestamp;
      if (running) {
        simulation.advance(elapsed, speed);
      }
      const currentFrame = simulation.readFrame();
      renderer?.render(currentFrame);
      uiElapsed += elapsed;
      if (uiElapsed >= UI_INTERVAL_SECONDS) {
        renderStats(currentFrame);
        renderInspector(currentFrame);
        renderStops(currentFrame);
        uiElapsed = 0;
      }
      animationFrame = requestAnimationFrame(tick);
    };
    animationFrame = requestAnimationFrame(tick);
  })
  .catch((error: unknown) => {
    shell.status.textContent = 'Renderer unavailable';
    shell.viewport.innerHTML = `<div class="render-error">${error instanceof Error ? error.message : 'Unknown startup error'}</div>`;
  });

shell.pauseButton.addEventListener('click', () => {
  running = !running;
  shell.pauseButton.textContent = running ? 'Pause' : 'Resume';
});
shell.stepButton.addEventListener('click', () => {
  running = false;
  shell.pauseButton.textContent = 'Resume';
  simulation.step();
});
shell.resetButton.addEventListener('click', () => {
  simulation.reset(currentConfig);
  renderer?.fitCity();
});
shell.fitButton.addEventListener('click', () => renderer?.fitCity());
shell.streetButton.addEventListener('click', () => renderer?.streetView());
shell.presetSelect.addEventListener('change', () => {
  const preset: CityPreset =
    shell.presetSelect.value === 'city'
      ? 'city'
      : shell.presetSelect.value === 'custom'
        ? 'custom'
        : 'trip';
  if (preset === 'custom') {
    return;
  }
  applyPreset(preset);
  renderer?.fitCity();
});
shell.applyConfigButton.addEventListener('click', () => {
  const seed = shell.seedInput.valueAsNumber;
  const residentCount = shell.residentCountInput.valueAsNumber;
  const busCount = shell.busCountInput.valueAsNumber;
  const carCount = shell.carCountInput.valueAsNumber;
  const stopCount = Number(shell.stopCountSelect.value) as 4 | 6;
  const inputs = [
    shell.seedInput,
    shell.residentCountInput,
    shell.busCountInput,
    shell.carCountInput,
  ];
  if (
    ![seed, residentCount, busCount, carCount, stopCount].every(Number.isFinite) ||
    inputs.some((input) => !input.validity.valid)
  ) {
    inputs.find((input) => !input.validity.valid)?.reportValidity();
    return;
  }

  currentPreset = 'custom';
  shell.presetSelect.value = currentPreset;
  currentConfig = {
    seed,
    residentCount,
    busCount,
    carCount,
    stopCount,
  };
  inspectedStopId = undefined;
  selectedKey = '';
  simulation.reset(currentConfig);
  renderer?.fitCity();
});
shell.speedSelect.addEventListener('change', () => {
  speed = Number(shell.speedSelect.value);
});
shell.selection.addEventListener('change', () => {
  inspectedStopId = undefined;
  selectedKey = shell.selection.value;
  renderInspector(simulation.readFrame());
});

window.addEventListener(
  'pagehide',
  () => {
    cancelAnimationFrame(animationFrame);
    simulation.dispose();
    renderer?.destroy();
  },
  { once: true },
);

/** Resets the simulation to one of the showcased city sizes. */
function applyPreset(preset: 'trip' | 'city'): void {
  currentPreset = preset;
  shell.presetSelect.value = preset;
  inspectedStopId = undefined;
  selectedKey = '';
  currentConfig =
    preset === 'city'
      ? { seed: 23, residentCount: 200, busCount: 3, carCount: 50, stopCount: 6 }
      : { seed: 23, residentCount: 16, busCount: 2, carCount: 15, stopCount: 4 };
  shell.seedInput.value = String(currentConfig.seed);
  shell.residentCountInput.value = String(currentConfig.residentCount);
  shell.busCountInput.value = String(currentConfig.busCount);
  shell.carCountInput.value = String(currentConfig.carCount);
  shell.stopCountSelect.value = String(currentConfig.stopCount);
  simulation.reset(currentConfig);
}
