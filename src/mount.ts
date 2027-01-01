import '@pixi/3d';
import './styles/app.css';

import { createCityRenderer } from './render/createCityRenderer';
import type { CityPresentationStage, SceneSelection } from './render/createCityRenderer';
import { uniqueRoadSegments } from './render/road-layout';
import { createCitySimulationGenerator } from './simulation/city-simulation';
import { createGenerationTaskController } from './features/generation/generation-task-controller';
import { createCityMapGenerationContext } from './features/generation/city-map-generation-feature';
import { createCityDevtoolsHost } from './features/devtools/city-devtools';
import { FrameProfileSampler } from './render/frame-profile';
import type {
  CityRenderFrame,
  CitySimulation,
  RenderEntityKind,
  SelectedDebugRecord,
} from './shared/contracts';
import { createAppShell } from './ui/createAppShell';

export interface CityDemo {
  readonly ready: Promise<void>;
  dispose(): void;
}
/** Mounts a City scene with generation, rendering and DevTools owned by this lifecycle. */
export function mountDemo(host: HTMLElement, options: { embedded?: boolean } = {}): CityDemo {
  const root = document.createElement('div');
  root.className = 'forge-city-demo';
  host.appendChild(root);
  const listeners = new AbortController();
  const cityDevtools = createCityDevtoolsHost();
  let detachSimulationWorldListener: (() => void) | undefined;
  let appDisposed = false;

  const embedded = options.embedded ?? false;
  const shell = createAppShell(root, { embedded });
  const cityTitle = root.querySelector<HTMLElement>('#city-title');
  const stopList = root.querySelector<HTMLElement>('#stop-list');
  const UI_INTERVAL_SECONDS = 0.18;
  const profileEnabled = new URLSearchParams(window.location.search).get('profile') === '1';
  const frameProfileSampler = profileEnabled ? new FrameProfileSampler() : undefined;
  let lastProfileSnapshotTimestamp = 0;
  let renderer: Awaited<ReturnType<typeof createCityRenderer>> | undefined;
  let simulation: CitySimulation | undefined;
  const mapGeneration = createCityMapGenerationContext({
    maxOperationsPerFrame: 4096,
    timeBudgetMs: 2,
    now: () => performance.now(),
  });
  const simulationGeneration = createGenerationTaskController<CitySimulation>({
    maxOperationsPerAdvance: 4096,
    timeBudgetMs: 2,
    now: () => performance.now(),
  });
  let running = true;
  let speed = Number(shell.speedSelect.value);
  let lastTimestamp = performance.now();
  let uiElapsed = 0;
  let animationFrame = 0;
  let selectedEntity: SceneSelection | undefined;
  let inspectorSelectionDirty = false;
  let activePresentationStage: CityPresentationStage | undefined;
  let nextPresentationGenerationId = 0;
  let latestPresentationGenerationId = 0;
  type CityPreset = 'trip' | 'city' | 'custom';
  let lastStatsHtml = '';
  let lastWorldInfoHtml = '';
  let lastInspectorHtml = '';
  let lastStopsHtml = '';
  let cachedMap: CityRenderFrame['map'] | undefined;
  let cachedWorldMetrics:
    | { readonly roadSegments: number; readonly walkNodes: number; readonly physicalBlocks: number }
    | undefined;

  const updateHtml = (element: HTMLElement, html: string, previous: string): string => {
    if (html !== previous) {
      element.innerHTML = html;
      return html;
    }
    return previous;
  };

  const setInspector = (html: string, hidden: boolean): void => {
    if (shell.inspectorPanel.hidden !== hidden) {
      shell.inspectorPanel.hidden = hidden;
    }
    lastInspectorHtml = updateHtml(shell.inspector, html, lastInspectorHtml);
  };

  let currentPreset: CityPreset = 'trip';
  let currentConfig = {
    seed: 23,
    residentCount: 16,
    busCount: 2,
    carCount: 15,
    stopCount: 4 as 4 | 6,
    citySize: 4 as 4 | 6 | 8,
  };
  let pendingConfig: typeof currentConfig | undefined;
  let pendingPreset: CityPreset | undefined;
  let pendingSimulationBuild:
    | {
        readonly config: typeof currentConfig;
        readonly preset: CityPreset;
        readonly map: CityRenderFrame['map'];
        readonly stage: CityPresentationStage;
      }
    | undefined;
  let pendingPresentationBuild:
    | {
        readonly config: typeof currentConfig;
        readonly preset: CityPreset;
        readonly simulation: CitySimulation;
        readonly stage: CityPresentationStage;
      }
    | undefined;
  let pendingGeneratedCity:
    | {
        readonly config: typeof currentConfig;
        readonly preset: CityPreset;
        readonly map: CityRenderFrame['map'];
      }
    | undefined;
  shell.citySizeSelect.value = String(currentConfig.citySize);
  startMapSetup(currentConfig, currentPreset);

  const renderStats = (frame: CityRenderFrame): void => {
    const { stats } = frame;
    const busLabel = stats.buses === 1 ? 'bus' : 'buses';
    const title = `${frame.map.stops.length} stops. ${stats.buses} ${busLabel}. A day in motion.`;
    if (cityTitle?.textContent !== title) {
      cityTitle!.textContent = title;
    }
    const html = `
    <div><strong>${stats.residents}</strong><span>residents</span></div>
    <div><strong>${stats.waitingResidents}</strong><span>in line</span></div>
    <div><strong>${stats.onboardResidents}</strong><span>on bus</span></div>
    <div><strong>${stats.completedTrips}</strong><span>arrived</span></div>
    <div><strong>${stats.cars}</strong><span>cars</span></div>
  `;
    lastStatsHtml = updateHtml(shell.stats, html, lastStatsHtml);
  };

  const renderWorldInfo = (frame: CityRenderFrame): void => {
    const meshStats = renderer?.getSceneMeshStats();
    if (cachedMap !== frame.map || !cachedWorldMetrics) {
      const walkNodeIds = new Set<string>();
      for (const edge of frame.map.edges) {
        if (edge.mode === 'walk') {
          walkNodeIds.add(edge.from);
          walkNodeIds.add(edge.to);
        }
      }
      const mergedSourceIds = new Set(frame.map.blocks.flatMap((block) => block.mergedFrom ?? []));
      const physicalBlocks = frame.map.blocks.filter(
        (block) => block.mergedFrom?.length || !mergedSourceIds.has(block.id),
      ).length;
      cachedMap = frame.map;
      cachedWorldMetrics = {
        roadSegments: uniqueRoadSegments(frame.map).length,
        walkNodes: walkNodeIds.size,
        physicalBlocks,
      };
    }
    const worldMetrics = cachedWorldMetrics;
    const ecsEntities = frame.stats.ecsEntities;
    const html = `
    <div><strong>${ecsEntities ?? '—'}</strong><span>ECS entities</span></div>
    <div><strong>${meshStats?.sceneMeshes ?? '—'}</strong><span>3D mesh objects</span></div>
    <div><strong>${meshStats?.visibleMeshes ?? '—'}</strong><span>Visible 3D meshes</span></div>
    <div><strong>${worldMetrics.roadSegments}</strong><span>Road segments</span></div>
    <div><strong>${worldMetrics.walkNodes}</strong><span>Walk graph nodes</span></div>
    <div><strong>${worldMetrics.physicalBlocks}</strong><span>City blocks</span></div>
    <div><strong>${frame.map.stops.length}</strong><span>Stops</span></div>
  `;
    lastWorldInfoHtml = updateHtml(shell.worldInfo, html, lastWorldInfoHtml);
  };

  const entityLabel = (entity: SelectedDebugRecord): string => {
    const subject =
      entity.kind === 'bus'
        ? `Bus ${entity.id}`
        : entity.kind === 'car'
          ? `Car ${entity.id}`
          : `Resident ${entity.id}`;
    const detail = entity.status ? statusLabel(entity.status) : '';
    return `${subject}${detail ? ` · ${detail}` : ''}`;
  };

  const statusLabel = (status: string): string => {
    const labels: Readonly<Record<string, string>> = {
      choosing: 'Choosing a trip',
      'walking-to-stop': 'Walking to stop',
      'curb-wait': 'Waiting at crossing',
      crossing: 'Crossing',
      waiting: 'In line',
      riding: 'On bus',
      'walking-to-destination': 'Walking to destination',
      'inside-building': 'Inside building',
      arrived: 'Arrived',
      unreachable: 'Route unavailable',
      yielding: 'Yielding',
      'wait-right': 'Yielding to approaching traffic on the right',
      oncoming: 'Yielding to oncoming traffic while turning left',
      'junction-occupied': 'Waiting for a conflicting vehicle to clear the junction',
      following: 'Waiting behind a vehicle on this lane',
      pedestrian: 'Yielding at a pedestrian crossing',
      downstream: 'Road ahead is blocked',
      'deadlock-release': 'Released to clear a traffic deadlock',
    };
    return labels[status] ?? status.replaceAll('-', ' ');
  };

  const renderInspector = (frame: CityRenderFrame): void => {
    if (selectedEntity && !isSimulationEntityKind(selectedEntity.kind)) {
      setInspector(
        `
      <div class="inspector-name"><b>${selectedEntity.kind}</b><span>map model</span></div>
      <dl>
        <div><dt>ECS ID</dt><dd>${selectedEntity.id}</dd></div>
        <div><dt>Components</dt><dd>${selectedEntity.components?.join(', ') ?? '—'}</dd></div>
      </dl>
    `,
        false,
      );
      return;
    }
    if (selectedEntity?.kind === 'stop') {
      const stop = frame.selectedStop?.id === selectedEntity.id ? frame.selectedStop : undefined;
      if (!stop) {
        selectedEntity = undefined;
        setInspector('', true);
        return;
      }
      const headingForBus = (id: number): string => {
        const bus = stop.busHeadings.find((candidate) => candidate.id === id);
        if (!bus) {
          return '—';
        }
        const degrees = Math.round((bus.rotationY * 180) / Math.PI);
        return `${((degrees % 360) + 360) % 360}°`;
      };
      const busRows = (ids: readonly number[], status: string): string =>
        ids.length === 0
          ? `<span class="empty-state">No buses ${status}</span>`
          : ids
              .map((id) => `<span>Bus ${id} · heading ${headingForBus(id)} · ${status}</span>`)
              .join('');
      setInspector(
        `
      <div class="inspector-name"><b>${stop.name}</b><span>bus stop</span></div>
      <dl>
        <div><dt>Stop ID</dt><dd>${stop.stopId}</dd></div>
        <div><dt>ECS ID</dt><dd>${stop.id}</dd></div>
        <div><dt>Waiting line</dt><dd>${stop.waitingCount}</dd></div>
        <div class="inspector-stop-buses"><dt>At platform</dt><dd>${busRows(stop.busesAtStop, 'at the platform')}</dd></div>
        <div class="inspector-stop-buses"><dt>Approaching</dt><dd>${busRows(stop.approachingBusIds, 'approaching this stop')}</dd></div>
        <div><dt>Position</dt><dd>${stop.position.x.toFixed(1)}, ${stop.position.z.toFixed(1)}</dd></div>
        <div><dt>Platform</dt><dd>${stop.platformPosition.x.toFixed(1)}, ${stop.platformPosition.z.toFixed(1)}</dd></div>
      </dl>
    `,
        false,
      );
      return;
    }
    const selected = selectedEntity
      ? frame.selectedDebug?.kind === selectedEntity.kind &&
        frame.selectedDebug.id === selectedEntity.id
        ? frame.selectedDebug
        : undefined
      : undefined;
    if (!selected) {
      selectedEntity = undefined;
      setInspector('', true);
      return;
    }
    const target = selected.targetId ?? selected.destinationId ?? selected.stopId ?? '—';
    const waitReason = selected.reason;
    setInspector(
      `
    <div class="inspector-name"><b>${entityLabel(selected)}</b><span>${selected.kind}</span></div>
    <dl>
      <div><dt>State</dt><dd>${statusLabel(selected.status || '—')}</dd></div>
      ${waitReason ? `<div><dt>Waiting for</dt><dd>${statusLabel(waitReason)}</dd></div>` : ''}
      <div><dt>Travel mode</dt><dd>${selected.travelMode ?? '—'}</dd></div>
      <div><dt>Target</dt><dd>${target}</dd></div>
      ${selected.reason ? `<div><dt>Reason</dt><dd>${statusLabel(selected.reason)}</dd></div>` : ''}
      <div><dt>Route point</dt><dd>${selected.routeIndex ?? '—'}</dd></div>
      <div><dt>Queue order</dt><dd>${selected.queueSequence ?? '—'}</dd></div>
      <div><dt>Occupancy</dt><dd>${selected.passengerCount ?? 0}${selected.capacity ? ` / ${selected.capacity}` : ''}</dd></div>
      ${selected.visible && selected.remainingPoints.length ? `<div class="inspector-route"><dt>Remaining path</dt><dd>${selected.remainingPoints.map((point) => `(${point.x.toFixed(1)}, ${point.y.toFixed(1)})`).join(' → ')}</dd></div>` : ''}
    </dl>
  `,
      false,
    );
  };

  const isSimulationEntityKind = (kind: SceneSelection['kind']): kind is RenderEntityKind =>
    kind === 'resident' || kind === 'car' || kind === 'bus' || kind === 'stop';

  const renderStops = (frame: CityRenderFrame): void => {
    if (!stopList) {
      return;
    }
    const existingButtons = Array.from(stopList.children) as HTMLElement[];
    const stopsMatch =
      existingButtons.length === frame.map.stops.length &&
      existingButtons.every((button, index) => button.dataset.stop === frame.map.stops[index]?.id);
    if (!stopsMatch) {
      stopList.innerHTML = frame.map.stops
        .map((stop) => `<div class="stop-chip" data-stop="${stop.id}"></div>`)
        .join('');
      lastStopsHtml = '';
    }

    let html = '';
    for (const stop of frame.map.stops) {
      const waitingCount =
        frame.stops.find((candidate) => candidate.stopId === stop.id)?.waitingCount ?? 0;
      html += `${stop.name}<span>${waitingCount} waiting · Stop ${stop.routeIndex + 1}</span>`;
    }
    if (html !== lastStopsHtml) {
      const buttons = Array.from(stopList.children) as HTMLElement[];
      for (let index = 0; index < frame.map.stops.length; index += 1) {
        const button = buttons[index];
        const stop = frame.map.stops[index];
        if (button && stop) {
          const waitingCount =
            frame.stops.find((candidate) => candidate.stopId === stop.id)?.waitingCount ?? 0;
          const buttonHtml = `${stop.name}<span>${waitingCount} waiting · Stop ${stop.routeIndex + 1}</span>`;
          if (button.innerHTML !== buttonHtml) {
            button.innerHTML = buttonHtml;
          }
        }
      }
      lastStopsHtml = html;
    }
  };

  const activateGeneratedCity = (
    config: typeof currentConfig,
    preset: CityPreset,
    generatedMap: CityRenderFrame['map'],
  ): void => {
    const activeRenderer = renderer;

    if (!activeRenderer) {
      pendingGeneratedCity = { config, preset, map: generatedMap };
      shell.status.textContent = 'Waiting for 3D renderer';
      shell.generationStatus.textContent = 'Waiting for 3D renderer…';
      return;
    }

    const stage = activeRenderer.beginMapStage(generatedMap, ++nextPresentationGenerationId);
    latestPresentationGenerationId = stage.generationId;
    pendingSimulationBuild = { config, preset, map: generatedMap, stage };
    simulationGeneration.start(
      createCitySimulationGenerator(config, generatedMap, stage.presentationFeature),
    );
    shell.generationPanel.hidden = false;
    shell.cancelGenerationButton.disabled = false;
    shell.generationProgress.removeAttribute('value');
    shell.generationStatus.textContent = 'Creating ECS entities…';
    shell.status.textContent = 'Creating city entities';
  };

  const publishGeneratedCity = (
    config: typeof currentConfig,
    preset: CityPreset,
    nextSimulation: CitySimulation,
    stage: CityPresentationStage,
  ): void => {
    const activeRenderer = renderer;
    if (!activeRenderer || stage.generationId !== latestPresentationGenerationId) {
      nextSimulation.dispose();
      stage.dispose();
      return;
    }

    const previousSimulation = simulation;
    const previousPresentationStage = activePresentationStage;
    stage.activate();
    const previousWorldListener = detachSimulationWorldListener;
    detachSimulationWorldListener = nextSimulation.onEcsWorldChanged((world) => {
      cityDevtools.replaceWorld(world);
    });
    simulation = nextSimulation;
    previousWorldListener?.();
    previousSimulation?.dispose();
    previousPresentationStage?.dispose();
    activePresentationStage = stage;
    currentConfig = config;
    currentPreset = preset;
    shell.presetSelect.value = preset;
    shell.generationPanel.hidden = true;
    shell.cancelGenerationButton.disabled = false;
    shell.status.textContent = '3D scene ready';
    selectedEntity = undefined;
    cachedMap = undefined;
    cachedWorldMetrics = undefined;
    lastStopsHtml = '';
    const frame = nextSimulation.readFrame({ includeEntityRecords: false });

    activeRenderer.render(frame, undefined);
    renderStats(frame);
    renderWorldInfo(frame);
    renderInspector(frame);
    renderStops(frame);
    activeRenderer.fitCity();
  };

  const ready = createCityRenderer(shell.viewport, { profile: profileEnabled })
    .then((createdRenderer) => {
      if (appDisposed) {
        createdRenderer.destroy();
        return;
      }
      renderer = createdRenderer;
      renderer.setEntityPickHandler((entity) => {
        selectedEntity = entity ? { ...entity } : undefined;
        simulation?.selectEntity(
          selectedEntity && isSimulationEntityKind(selectedEntity.kind)
            ? selectedEntity.kind
            : undefined,
          selectedEntity && isSimulationEntityKind(selectedEntity.kind)
            ? selectedEntity.id
            : undefined,
        );
        inspectorSelectionDirty = true;
      });
      const pending = pendingGeneratedCity;

      if (pending) {
        pendingGeneratedCity = undefined;
        activateGeneratedCity(pending.config, pending.preset, pending.map);
      }
      shell.status.textContent = simulation ? '3D scene ready' : 'Generating city map';

      const tick = (timestamp: number): void => {
        if (appDisposed) return;
        const rawFrameDeltaMs = Math.max(0, timestamp - lastTimestamp);
        const elapsed = Math.min(0.1, rawFrameDeltaMs / 1000);
        lastTimestamp = timestamp;
        let updateMs = 0;
        let simulationMs = 0;
        let readFrameMs = 0;
        let renderMs = 0;
        const updateStartedAt = profileEnabled ? performance.now() : 0;
        advanceMapSetup();
        advanceSimulationBuild();
        advancePresentationBuild();
        if (profileEnabled) {
          updateMs = performance.now() - updateStartedAt;
        }
        const simulationStartedAt = profileEnabled ? performance.now() : 0;
        if (simulation && running) {
          simulation.advance(elapsed, speed);
        }
        if (profileEnabled) {
          simulationMs = performance.now() - simulationStartedAt;
        }
        const readFrameStartedAt = profileEnabled ? performance.now() : 0;
        const currentFrame = simulation?.readFrame({ includeEntityRecords: false });
        if (profileEnabled) {
          readFrameMs = performance.now() - readFrameStartedAt;
        }
        const renderStartedAt = profileEnabled ? performance.now() : 0;
        if (currentFrame) {
          renderer?.render(currentFrame, selectedEntity);
        }
        if (profileEnabled) {
          renderMs = performance.now() - renderStartedAt;
        }
        const uiStartedAt = profileEnabled ? performance.now() : 0;
        if (currentFrame && inspectorSelectionDirty) {
          inspectorSelectionDirty = false;
          renderInspector(currentFrame);
        }
        uiElapsed += elapsed;
        if (currentFrame && uiElapsed >= UI_INTERVAL_SECONDS) {
          renderStats(currentFrame);
          renderWorldInfo(currentFrame);
          renderInspector(currentFrame);
          renderStops(currentFrame);
          uiElapsed = 0;
        }
        if (frameProfileSampler) {
          const uiMs = performance.now() - uiStartedAt;
          frameProfileSampler.record({
            rafDeltaMs: rawFrameDeltaMs,
            updateMs,
            simulationMs,
            readFrameMs,
            renderMs,
            uiMs,
          });
          if (timestamp - lastProfileSnapshotTimestamp >= 1000) {
            renderer?.updateProfile(
              frameProfileSampler.snapshot(document.visibilityState, running),
            );
            lastProfileSnapshotTimestamp = timestamp;
          }
        }
        animationFrame = requestAnimationFrame(tick);
      };
      animationFrame = requestAnimationFrame(tick);
    })
    .catch((error: unknown) => {
      const cancelled = appDisposed;
      disposeApp();
      if (!cancelled) throw error;
    });

  shell.pauseButton.addEventListener(
    'click',
    () => {
      running = !running;
      shell.pauseButton.textContent = running ? 'Pause' : 'Resume';
    },
    { signal: listeners.signal },
  );
  shell.stepButton.addEventListener(
    'click',
    () => {
      if (!simulation) {
        return;
      }
      running = false;
      shell.pauseButton.textContent = 'Resume';
      simulation.step();
    },
    { signal: listeners.signal },
  );
  shell.resetButton.addEventListener(
    'click',
    () => {
      startMapSetup(currentConfig, currentPreset);
    },
    { signal: listeners.signal },
  );
  shell.cancelGenerationButton.addEventListener(
    'click',
    () => {
      const cancelledMap = mapGeneration.cancel();
      const cancelledSimulation = simulationGeneration.cancel();
      if (
        cancelledMap ||
        cancelledSimulation ||
        pendingGeneratedCity ||
        pendingSimulationBuild ||
        pendingPresentationBuild
      ) {
        discardPendingPresentation();
        pendingConfig = undefined;
        pendingPreset = undefined;
        pendingGeneratedCity = undefined;
        restoreConfigControls();
        shell.generationPanel.hidden = true;
        shell.status.textContent = simulation ? '3D scene ready' : 'Setup cancelled';
      }
    },
    { signal: listeners.signal },
  );
  shell.inspectorCloseButton.addEventListener(
    'click',
    () => {
      if (!simulation) {
        return;
      }
      selectedEntity = undefined;
      simulation.selectEntity(undefined);
      const frame = simulation.readFrame({ includeEntityRecords: false });
      renderInspector(frame);
      renderer?.render(frame, undefined);
    },
    { signal: listeners.signal },
  );
  shell.fitButton.addEventListener('click', () => renderer?.fitCity(), {
    signal: listeners.signal,
  });
  shell.streetButton.addEventListener('click', () => renderer?.streetView(), {
    signal: listeners.signal,
  });
  shell.presetSelect.addEventListener(
    'change',
    () => {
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
    },
    { signal: listeners.signal },
  );
  shell.applyConfigButton.addEventListener(
    'click',
    () => {
      const seed = shell.seedInput.valueAsNumber;
      const residentCount = shell.residentCountInput.valueAsNumber;
      const busCount = shell.busCountInput.valueAsNumber;
      const carCount = shell.carCountInput.valueAsNumber;
      const stopCount = Number(shell.stopCountSelect.value) as 4 | 6;
      const citySize = Number(shell.citySizeSelect.value) as 4 | 6 | 8;
      const inputs = [
        shell.seedInput,
        shell.residentCountInput,
        shell.busCountInput,
        shell.carCountInput,
      ];
      if (
        ![seed, residentCount, busCount, carCount, stopCount, citySize].every(Number.isFinite) ||
        inputs.some((input) => !input.validity.valid)
      ) {
        inputs.find((input) => !input.validity.valid)?.reportValidity();
        return;
      }

      const nextConfig: typeof currentConfig = {
        seed,
        residentCount,
        busCount,
        carCount,
        stopCount,
        citySize,
      };
      startMapSetup(nextConfig, 'custom');
    },
    { signal: listeners.signal },
  );
  shell.speedSelect.addEventListener(
    'change',
    () => {
      speed = Number(shell.speedSelect.value);
    },
    { signal: listeners.signal },
  );
  const disposeApp = (): void => {
    if (appDisposed) {
      return;
    }
    appDisposed = true;
    listeners.abort();
    cancelAnimationFrame(animationFrame);
    mapGeneration.cancel();
    simulationGeneration.cancel();
    discardPendingPresentation();
    detachSimulationWorldListener?.();
    detachSimulationWorldListener = undefined;
    simulation?.dispose();
    activePresentationStage?.dispose();
    activePresentationStage = undefined;
    cityDevtools.dispose();
    renderer?.destroy();
    root.remove();
  };

  /** Resets the simulation to one of the showcased city sizes. */
  function applyPreset(preset: 'trip' | 'city'): void {
    const nextConfig: typeof currentConfig =
      preset === 'city'
        ? { seed: 23, residentCount: 200, busCount: 3, carCount: 50, stopCount: 6, citySize: 6 }
        : { seed: 23, residentCount: 16, busCount: 2, carCount: 15, stopCount: 4, citySize: 4 };
    shell.seedInput.value = String(nextConfig.seed);
    shell.residentCountInput.value = String(nextConfig.residentCount);
    shell.busCountInput.value = String(nextConfig.busCount);
    shell.carCountInput.value = String(nextConfig.carCount);
    shell.stopCountSelect.value = String(nextConfig.stopCount);
    shell.citySizeSelect.value = String(nextConfig.citySize);
    startMapSetup(nextConfig, preset);
  }

  /** Starts or replaces a browser map task while the current simulation stays usable. */
  function startMapSetup(config: typeof currentConfig, preset: CityPreset): void {
    simulationGeneration.cancel();
    discardPendingPresentation();
    pendingGeneratedCity = undefined;
    pendingConfig = { ...config };
    pendingPreset = preset;
    mapGeneration.start({
      stopCount: config.stopCount,
      citySize: config.citySize,
      seed: config.seed,
    });
    shell.generationPanel.hidden = false;
    shell.cancelGenerationButton.disabled = false;
    shell.generationProgress.removeAttribute('value');
    shell.generationStatus.textContent = 'Preparing map layout…';
    shell.status.textContent = 'Generating city map';
  }

  /** Disposes a cancelled candidate without disturbing the current active scene. */
  function discardPendingPresentation(): void {
    const pendingBuild = pendingSimulationBuild;
    pendingSimulationBuild = undefined;
    pendingBuild?.stage.dispose();

    const pendingPresentation = pendingPresentationBuild;
    pendingPresentationBuild = undefined;
    pendingPresentation?.simulation.dispose();
    pendingPresentation?.stage.dispose();
  }

  /** Advances staged ECS entity creation while the current runtime remains active. */
  function advanceSimulationBuild(): void {
    const pending = pendingSimulationBuild;
    if (!pending) {
      return;
    }
    const progress = simulationGeneration.advance();
    if (progress.status === 'running') {
      shell.generationStatus.textContent = `${progress.phase ?? 'Creating ECS entities'} · ${progress.operationsCompleted} operations`;
      return;
    }
    if (progress.status === 'failed') {
      pendingSimulationBuild = undefined;
      pending.stage.dispose();
      shell.generationStatus.textContent = `Entity setup failed: ${progress.error ?? 'Unknown error'}`;
      return;
    }
    if (progress.status !== 'completed') {
      return;
    }
    const nextSimulation = simulationGeneration.takeResult();
    pendingSimulationBuild = undefined;
    if (!nextSimulation) {
      pending.stage.dispose();
      return;
    }
    pendingPresentationBuild = {
      config: pending.config,
      preset: pending.preset,
      simulation: nextSimulation,
      stage: pending.stage,
    };
    shell.generationStatus.textContent = 'Preparing static scene…';
  }

  /** Advances hidden ECS-owned roots until the staged map can be shown whole. */
  function advancePresentationBuild(): void {
    const pending = pendingPresentationBuild;
    if (!pending) {
      return;
    }
    if (pending.stage.generationId !== latestPresentationGenerationId) {
      pendingPresentationBuild = undefined;
      pending.simulation.dispose();
      pending.stage.dispose();
      return;
    }

    pending.simulation.readFrame({ includeEntityRecords: false });
    const readiness = pending.stage.getReadiness();
    if (readiness.status === 'disposed') {
      pendingPresentationBuild = undefined;
      pending.simulation.dispose();
      return;
    }
    shell.generationProgress.max = Math.max(1, readiness.totalRoots);
    shell.generationProgress.value = readiness.readyRoots;
    shell.generationStatus.textContent =
      readiness.status === 'ready'
        ? 'Activating complete scene…'
        : `Creating static views · ${readiness.readyRoots} / ${readiness.totalRoots}`;
    if (readiness.status !== 'ready') {
      return;
    }

    pendingPresentationBuild = undefined;
    publishGeneratedCity(pending.config, pending.preset, pending.simulation, pending.stage);
  }

  /** Advances map work independently of the simulation pause control. */
  function advanceMapSetup(): void {
    if (!pendingConfig || !pendingPreset) {
      return;
    }
    const progress = mapGeneration.advance();
    if (progress.status === 'running') {
      shell.generationStatus.textContent = `${progress.phase ?? 'Preparing'} · ${progress.operationsCompleted} operations`;
      return;
    }
    if (progress.status === 'failed') {
      pendingConfig = undefined;
      pendingPreset = undefined;
      shell.generationStatus.textContent = `Generation failed: ${progress.error ?? 'Unknown error'}`;
      return;
    }
    if (progress.status !== 'completed') {
      return;
    }

    const generatedMap = mapGeneration.takeResult();
    const config = pendingConfig;
    const preset = pendingPreset;
    pendingConfig = undefined;
    pendingPreset = undefined;
    if (!generatedMap) {
      return;
    }

    activateGeneratedCity(config, preset, generatedMap);
  }

  /** Restores controls to the last successfully applied setup after cancellation. */
  function restoreConfigControls(): void {
    shell.presetSelect.value = currentPreset;
    shell.seedInput.value = String(currentConfig.seed);
    shell.residentCountInput.value = String(currentConfig.residentCount);
    shell.busCountInput.value = String(currentConfig.busCount);
    shell.carCountInput.value = String(currentConfig.carCount);
    shell.stopCountSelect.value = String(currentConfig.stopCount);
    shell.citySizeSelect.value = String(currentConfig.citySize);
  }

  return { ready, dispose: disposeApp };
}
