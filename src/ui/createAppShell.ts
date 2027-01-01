export interface AppShell {
  readonly viewport: HTMLElement;
  readonly status: HTMLElement;
  readonly stats: HTMLElement;
  readonly worldInfo: HTMLElement;
  readonly inspector: HTMLElement;
  readonly inspectorPanel: HTMLElement;
  readonly inspectorCloseButton: HTMLButtonElement;
  readonly pauseButton: HTMLButtonElement;
  readonly stepButton: HTMLButtonElement;
  readonly resetButton: HTMLButtonElement;
  readonly fitButton: HTMLButtonElement;
  readonly streetButton: HTMLButtonElement;
  readonly presetSelect: HTMLSelectElement;
  readonly seedInput: HTMLInputElement;
  readonly residentCountInput: HTMLInputElement;
  readonly busCountInput: HTMLInputElement;
  readonly carCountInput: HTMLInputElement;
  readonly stopCountSelect: HTMLSelectElement;
  readonly citySizeSelect: HTMLSelectElement;
  readonly applyConfigButton: HTMLButtonElement;
  readonly cancelGenerationButton: HTMLButtonElement;
  readonly generationProgress: HTMLProgressElement;
  readonly generationStatus: HTMLElement;
  readonly generationPanel: HTMLElement;
  readonly speedSelect: HTMLSelectElement;
}

export interface AppShellOptions {
  readonly embedded?: boolean;
}

/** Creates the responsive city controls and inspection panel. */
export function createAppShell(root: HTMLElement, options: AppShellOptions = {}): AppShell {
  const logoUrl = `${import.meta.env.BASE_URL}brand/logo.svg`;
  root.innerHTML = `
    <div class="app-frame${options.embedded ? ' app-frame--embedded' : ''}">
      <header class="topbar">
        <a class="brand" href="https://forge-ecs.dev/" aria-label="ForgeECS home">
          ${options.embedded ? '' : `<img class="brand-logo" src="${logoUrl}" alt="ForgeECS" />`}
          <span>City</span>
        </a>
        <span class="topbar-note">A small city, one trip at a time</span>
      </header>
      <main class="city-layout">
        <section class="scene-card">
          <div class="scene-head">
            <div><span class="eyebrow">LIVE CITY</span><h1 id="city-title">Four stops. One bus. A day in motion.</h1></div>
            <span class="render-status" id="render-status">Starting 3D renderer…</span>
          </div>
          <div class="viewport" id="viewport" aria-label="Interactive 3D city"></div>
          <div class="scene-hint">Drag to orbit · Shift-drag to pan · Pinch or scroll to zoom</div>
          <div class="scene-bottom-row">
            <section class="panel-block">
              <div class="panel-title"><span class="eyebrow">CITY PULSE</span></div>
              <div class="stats-grid" id="stats-panel"></div>
            </section>
            <section class="panel-block">
              <div class="panel-title"><span class="eyebrow">WORLD INFO</span></div>
              <div class="stats-grid" id="world-info-panel"></div>
            </section>
          </div>
        </section>
        <aside class="side-panel">
          <section class="panel-block">
            <div class="panel-title"><span class="eyebrow">TRIP CONTROL</span><span class="live-tag"><i></i> SIMULATING</span></div>
            <label class="field-label" for="preset-select">City preset</label>
            <select id="preset-select" class="select-control">
              <option value="trip" selected>One complete trip</option>
              <option value="city">Busy city · 200 residents</option>
              <option value="custom">Custom counts</option>
            </select>
            <div class="config-grid">
              <label>Seed<input id="seed-input" type="number" min="0" max="4294967295" value="23" /></label>
              <label>Residents<input id="resident-count-input" type="number" min="1" max="2000" value="16" /></label>
              <label>Buses<input id="bus-count-input" type="number" min="1" max="12" value="2" /></label>
              <label>Cars<input id="car-count-input" type="number" min="0" max="500" value="15" /></label>
              <label>Stops<select id="stop-count-select"><option value="4">4</option><option value="6">6</option></select></label>
              <label>City size<select id="city-size-select"><option value="4">4 × 4</option><option value="6">6 × 6</option><option value="8">8 × 8</option></select></label>
            </div>
            <button class="button-secondary apply-config" id="apply-config-button" type="button">Apply city setup</button>
            <div class="generation-panel" id="generation-panel" hidden>
              <div class="generation-status" id="generation-status" role="status" aria-live="polite"></div>
              <progress id="generation-progress" max="100" value="0" aria-label="Map generation progress"></progress>
              <button class="button-secondary" id="cancel-generation-button" type="button">Cancel setup</button>
            </div>
            <div class="control-row">
              <button class="button-primary" id="pause-button" type="button">Pause</button>
              <button class="button-secondary" id="step-button" type="button">Step</button>
              <button class="button-secondary" id="reset-button" type="button">Reset</button>
              <button class="button-secondary" id="fit-button" type="button">Fit city</button>
              <button class="button-secondary" id="street-button" type="button">Street view</button>
            </div>
            <label class="field-label" for="speed-select">Simulation speed</label>
            <select id="speed-select" class="select-control">
              <option value="0.25">0.25×</option><option value="1" selected>1×</option>
              <option value="2">2×</option><option value="4">4×</option>
            </select>
          </section>
          <section class="panel-block inspector-block" hidden>
            <div class="panel-title"><span class="eyebrow">INSPECTOR</span><button class="inspector-close" id="inspector-close" type="button" aria-label="Close inspector">×</button></div>
            <div class="inspector-content" id="inspector-content"></div>
          </section>
          <p class="panel-footnote">Stops and waiting counts</p>
          <div class="stop-list" id="stop-list"></div>
        </aside>
      </main>
      <footer class="site-footer"><span>FORGE<span>ECS</span> CITY</span><span>Simulation by ForgeECS · 3D by PixiJS</span></footer>
    </div>
  `;

  const query = <T extends HTMLElement>(selector: string): T => {
    const element = root.querySelector<T>(selector);
    if (!element) {
      throw new Error(`Missing city UI element: ${selector}`);
    }
    return element;
  };

  return {
    viewport: query<HTMLElement>('#viewport'),
    status: query<HTMLElement>('#render-status'),
    stats: query<HTMLElement>('#stats-panel'),
    worldInfo: query<HTMLElement>('#world-info-panel'),
    inspector: query<HTMLElement>('#inspector-content'),
    inspectorPanel: query<HTMLElement>('.inspector-block'),
    inspectorCloseButton: query<HTMLButtonElement>('#inspector-close'),
    pauseButton: query<HTMLButtonElement>('#pause-button'),
    stepButton: query<HTMLButtonElement>('#step-button'),
    resetButton: query<HTMLButtonElement>('#reset-button'),
    fitButton: query<HTMLButtonElement>('#fit-button'),
    streetButton: query<HTMLButtonElement>('#street-button'),
    presetSelect: query<HTMLSelectElement>('#preset-select'),
    seedInput: query<HTMLInputElement>('#seed-input'),
    residentCountInput: query<HTMLInputElement>('#resident-count-input'),
    busCountInput: query<HTMLInputElement>('#bus-count-input'),
    carCountInput: query<HTMLInputElement>('#car-count-input'),
    stopCountSelect: query<HTMLSelectElement>('#stop-count-select'),
    citySizeSelect: query<HTMLSelectElement>('#city-size-select'),
    applyConfigButton: query<HTMLButtonElement>('#apply-config-button'),
    cancelGenerationButton: query<HTMLButtonElement>('#cancel-generation-button'),
    generationProgress: query<HTMLProgressElement>('#generation-progress'),
    generationStatus: query<HTMLElement>('#generation-status'),
    generationPanel: query<HTMLElement>('#generation-panel'),
    speedSelect: query<HTMLSelectElement>('#speed-select'),
  };
}
