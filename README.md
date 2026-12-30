# ForgeECS City

ForgeECS City is an interactive 3D transit simulation built with the published ForgeECS packages, PixiJS, and PixiJS 3D. A deterministic city map connects homes, workplaces, parks, sidewalks, crossings, bus stops, and roads. Residents choose between walking and riding the bus, wait in FIFO lines, board within vehicle capacity, and walk to their destinations after alighting.

The map has a 4 × 4 block layout with varied housing and downtown buildings, two park spaces, a road grid, cars, marked pedestrian crossings, and a loop bus route. The first-trip preset uses 4 stops, 2 buses, 16 residents, and 15 cars. The busy-city preset uses 6 stops, 3 buses, 200 residents, and 50 cars. Custom controls support seed, resident, bus, car, and stop counts.

Junctions have no traffic lights. Cars and buses use right-hand priority, left turns give way to oncoming straight traffic, and vehicles yield to pedestrians at crossings. Pedestrians pause at the curb while they wait for a safe gap.

## Controls

- Pause or resume the simulation, advance one fixed step, or reset the current preset.
- Choose simulation speed at 0.25×, 1×, 2×, or 4×.
- Drag to orbit, Shift-drag to pan, and pinch or scroll to zoom.
- Use **Fit city** for the full map or **Street view** for the street-level composition.
- Select a resident or bus to inspect its state, travel mode, destination, route progress, queue order, and occupancy. Select a stop to inspect its platform and waiting line.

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

## Technology

- [ForgeECS Core](https://www.npmjs.com/package/@forge-ecs/core) for the ECS simulation.
- [ForgeECS Spatial](https://www.npmjs.com/package/@forge-ecs/spatial) for local neighborhood queries.
- [ForgeECS Utility AI](https://www.npmjs.com/package/@forge-ecs/utility-ai) for resident intent and travel-mode choices.
- [PixiJS](https://pixijs.com/) and [PixiJS 3D](https://pixijs.com/3d) for the interactive scene.

## License

MIT. Author: VitProg. See [LICENSE](LICENSE).
