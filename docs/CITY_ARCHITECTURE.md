# City architecture

This page describes the current feature-first source layout after the City module integration. Typecheck and the selected 70-test regression set passed. The full test suite and a production build were not run for this checkpoint.

## State and package boundaries

The ECS world owns City simulation state. Pixi presents entities from that world through the shared ForgeECS integration. City keeps its own map, traffic, transit, pedestrian, model, and interaction decisions.

The current manifest pins Core 0.5.3, Movement 0.1.0, Path Following 0.1.1, Spatial 0.2.0, Crowd 0.1.0, Utility AI 0.2.0, Pixi 0.2.1, Pixi 3D 0.2.1, DevTools 0.1.3, and the Pixi DevTools adapter 0.1.0. PixiJS is 8.24.0 and `@pixi/3d` is 0.2.1.

## Feature-first source map

| Area             | Source boundary                                                                                                     | Responsibility                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Map              | [`src/features/city-map/`](../src/features/city-map/)                                                               | Map data, map components, static owners, stop references, and map setup                                 |
| Generation       | [`src/features/generation/`](../src/features/generation/)                                                           | Seeded choices, build progress, and frame-budgeted generation                                           |
| Movement         | [`src/features/movement/`](../src/features/movement/)                                                               | Registration and ordering for shared movement components and systems                                    |
| Pedestrians      | [`src/features/pedestrians/`](../src/features/pedestrians/)                                                         | Resident data, movement, route and travel choices, queues, crowd/spatial synchronization, and recovery  |
| Traffic          | [`src/features/traffic/`](../src/features/traffic/)                                                                 | Car data, route planning, lane and junction policies, crosswalk clearance, and traffic systems          |
| Transit          | [`src/features/transit/`](../src/features/transit/)                                                                 | Bus data, route geometry, passenger relations, stop processing, and bus systems                         |
| Presentation     | [`src/features/presentation/`](../src/features/presentation/)                                                       | ECS-backed Pixi views, static presentation, selection visuals, and renderer-facing state                |
| DevTools         | [`src/features/devtools/`](../src/features/devtools/)                                                               | Attachment to the active ECS world and renderer service registration                                    |
| Runtime assembly | [`src/simulation/runtime/create-city-runtime.ts`](../src/simulation/runtime/create-city-runtime.ts)                 | Creates the actual world, builds feature dependencies, and runs resident, bus, and car setup generators |
| Projection API   | [`src/simulation/projections/city-render-projections.ts`](../src/simulation/projections/city-render-projections.ts) | Render-frame, stop, selection, and pickable-actor projections                                           |

[`src/simulation/city-simulation.ts`](../src/simulation/city-simulation.ts) is the narrow facade that coordinates generator and lifecycle calls. Domain behavior is owned by feature modules. `src/main.ts` owns browser controls and scene lifecycle.

## Render reads and selection

`CitySimulation.readFrame()` without options keeps entity records for existing headless consumers. The browser runtime requests `readFrame({ includeEntityRecords: false })` so it receives aggregate data and selected projections without creating a full actor-record array each tick. Pointer picking reads interpolated visible actor poses through `readPickableActors(alpha)`.

Selection diagnostics and stop details are derived from the live ECS world. The projection preserves frame interpolation and clears a stale selected entity when its owner is no longer alive. DevTools attaches to the real City world, including the public embedded demo. Event history, state history, and system profiling remain opt-in.

## Remaining boundaries

The fixed map algorithm remains a 1,008-line generator in `src/features/city-map/setup/fixed-city-map.ts`. Its move under the City Map feature is a relocation, not a decomposition. `src/features/presentation/city-presentation-feature.ts` remains 1,231 lines and `src/simulation/projections/city-render-projections.ts` is 588 lines. These larger files still need their own bounded architecture review. The source is feature-first, but that does not mean every file is small or that the whole repository worktree is clean.

City-specific traffic and transit policies remain in their respective features. Shared route and movement packages provide reusable algorithms. The render-frame API remains because it is still used by the browser UI and headless consumers, with a sparse runtime option for the browser path.

## DevTools auto-discovery

City connects its live World through `attachDevtools(world, overrides)` from `@forge-ecs/devtools-pixi`. Overrides only supply the world label, Core observation, and entity labels. Descriptors, events, resources, state, and systems are discovered from the Core catalog; there are no parallel City registration lists. City update-system names are declared alongside their implementations, and execution order comes from actual ECS registrations. Pixi rendering providers remain discovered through world resources, including in production/embed. World replacement disposes the previous connection; reset keeps the active connection.
