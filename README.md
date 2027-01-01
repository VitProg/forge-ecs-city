# ForgeECS City

ForgeECS City is an interactive 3D transit simulation built with the published ForgeECS packages, PixiJS, and PixiJS 3D. A deterministic city map connects homes, workplaces, parks, sidewalks, crossings, bus stops, and roads. Residents choose between walking and riding the bus, wait in FIFO lines, board within vehicle capacity, and walk to their destinations after alighting.

The procedural map supports 4 × 4, 6 × 6, and 8 × 8 block layouts. It includes housing and downtown buildings, parks, a road grid, marked pedestrian crossings, and a loop bus route. Seeded layouts merge neighboring cells into 2 × 1 and 2 × 2 parks while removing their connector roads and walk edges. The park counts by footprint are 4 × 4 → 2 / 1 / 0, 6 × 6 → 4 / 2 / 1, and 8 × 8 → 6 / 4 / 2 for 1 × 1 / 2 × 1 / 2 × 2 blocks. Park paths and tree groups scale with their footprint, with two benches in every park. Sidewalks stay connected across straight road seams and closed outer L corners, breaking only at actual road approaches. Streetlights sit beyond the sidewalk edge and point toward the road, clear of stops and crossings. The first-trip preset uses a 4 × 4 map, 4 stops, 2 buses, 16 residents, and 15 cars. The busy-city preset uses a 6 × 6 map, 6 stops, 3 buses, 200 residents, and 50 cars. Custom controls support map size, seed, resident, bus, car, and stop counts. Four and six stops are supported at each map size.

Cars use five deterministic pastel paint colors. Residents use stable dark clothing colors and a small seed-based width variation. Initial residents are distributed across sidewalks, stop queues, buses, and building interiors. Home and work visits use a simulation-time indoor dwell, after which residents return at a safe entrance; park visitors remain visible. Nearby pedestrians take deterministic sidesteps within the sidewalk corridor when space is available and wait when no collision-free position is available. Queue overflow remains on the sidewalk. The inspector is hidden until a visible resident, bus, car, or stop is clicked in the scene. For stops it shows the waiting line and buses at or approaching the platform, with their current headings. It shows available route information for moving entities, with a cyan path overlay for the selected actual path. CityPulse and WorldInfo appear below the scene. WorldInfo separates live ECS entity count from total and visible 3D mesh counts, and shows road segment, walk graph node, physical block, and stop counts. It does not show estimated drawcalls or triangles. The scene displays render FPS measured against wall-clock time, including while the simulation is paused.

ECS entities do not map one-to-one to render meshes. A house is one ECS entity, while its renderer-owned prefab may contain separate wall, roof, and window meshes. Road-surface segments are visual ECS entities. Other prefab geometry and model details remain renderer-owned, so WorldInfo's entity and mesh counts measure different things.

Junctions have no traffic lights. Cars and buses use right-hand priority, left turns give way to oncoming straight traffic, and vehicles yield to pedestrians at crossings. Pedestrians look around for 0.9 simulation seconds before crossing. Each vehicle checks its actual lane and turning path against the specific zebra, allowing unrelated traffic to continue. Entry also requires space on the selected exit lane for both cars and buses. After 30 simulation seconds without route progress, an emergency priority window releases stale waiting; a resident waiting for a bus can continue on foot. Active crossing occupancy and physical following clearance remain authoritative.

## Controls

- Pause or resume the simulation, advance one fixed step, or reset the current preset.
- Choose simulation speed at 0.25×, 1×, 2×, or 4×.
- Drag to orbit, Shift-drag to pan, and pinch or scroll to zoom. Pan translates the camera and target together in the camera screen plane without changing the orbit angles.
- Use **Fit city** for the full map or **Street view** for the street-level composition.
- Click a resident, bus, car, or stop in the scene to inspect it. Close the inspector or reset to clear selection. Stop cards show waiting counts.

## Development

Requirements are Node.js 24 or later and pnpm.

```sh
pnpm install
pnpm dev
```

Quality checks:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

The isolated production builds verify their base paths and local assets:

```sh
pnpm build:primary  # /demos/city/ -> dist-primary/
pnpm build:pages    # /forge-ecs-city/ -> dist-pages/
```

The CI workflow runs checks and uploads a Pages artifact without deploying it. A separate GitHub Pages workflow builds `dist-pages` and deploys it to GitHub Pages on pushes to `main` or a manual dispatch from `main`.

For the self-hosted static Nginx image and existing `web` Docker network, see [deploy/README.md](deploy/README.md). The root `Dockerfile` packages the `dist-primary/` artifact at `/demos/city/`, and `compose.yml` does not expose a host port.

CPU profiling and optimization results are documented in [Performance measurements (Russian)](docs/PERFORMANCE.ru.md).

## Technology and ECS architecture

- [ForgeECS Core](https://www.npmjs.com/package/@forge-ecs/core) provides the ECS world and feature lifecycle.
- [Movement](https://www.npmjs.com/package/@forge-ecs/movement) and [Path Following](https://www.npmjs.com/package/@forge-ecs/path-following) provide shared movement components and path advancement. City retains its route, junction, crossing, and transit policies.
- [Spatial](https://www.npmjs.com/package/@forge-ecs/spatial), [Crowd](https://www.npmjs.com/package/@forge-ecs/crowd), and [Utility AI](https://www.npmjs.com/package/@forge-ecs/utility-ai) support resident neighborhood queries, local separation, and travel choices.
- [PixiJS](https://pixijs.com/) and the published [`@forge-ecs/pixi-3d`](https://www.npmjs.com/package/@forge-ecs/pixi-3d) bridge render City ECS entities. City keeps its own models and city-specific presentation behavior.
- [`@forge-ecs/devtools`](https://www.npmjs.com/package/@forge-ecs/devtools) and [`@forge-ecs/devtools-pixi`](https://www.npmjs.com/package/@forge-ecs/devtools-pixi) attach to the actual live City world, including the public embedded demo. Event history, state history, and system profiling are opt-in.

The source is organized by feature under `src/features/`. Map, generation, movement, pedestrians, traffic, transit, presentation, and DevTools each have their own domain boundary. `src/simulation/city-simulation.ts` is a small facade, `src/simulation/runtime/create-city-runtime.ts` assembles the actual world, and `src/simulation/projections/city-render-projections.ts` owns render and picking reads. See the [City architecture overview](docs/CITY_ARCHITECTURE.md) for the module map and frame-read contract.

The browser requests a sparse frame without per-entity render records. The no-argument `readFrame()` API keeps those records for headless consumers. The fixed-map generator remains a large file under the City Map feature, and the presentation feature remains large as well. This describes the current source boundaries and does not claim that every file is small or that the whole worktree is clean.

## License

MIT. Author: VitProg. See [LICENSE](LICENSE).

## Native website integration

The standalone application and website share `mountDemo(host, { embedded: true })`.
The returned handle exposes `ready: Promise<void>` and an idempotent `dispose()`.
Call `dispose()` on route exit, including while startup is pending. It releases
the world, DevTools connection, renderer, animation loop and control listeners.

Build the native browser module with `corepack pnpm build:native`. Serve the
complete `dist-native/` directory, load `scene.css`, then dynamically import
`scene.js` and call its exported `mountDemo`. Its CSS is scoped to the scene.
The documentation site's `site:demos` command builds pinned source revisions
and includes both standalone pages and native modules in the static site output.
