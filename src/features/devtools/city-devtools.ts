import type { World } from '@forge-ecs/core';
import { attachDevtools, type PixiDevtoolsConnection } from '@forge-ecs/devtools-pixi';

/** Owns one enabled bridge and safely swaps its live City world registration. */
export interface CityDevtoolsHost {
  replaceWorld(world: World | undefined): string | undefined;
  worldId(): string | undefined;
  dispose(): void;
}

/** Creates the public-showcase DevTools connection without a development-only gate. */
export function createCityDevtoolsHost(initialWorld?: World): CityDevtoolsHost {
  let connection: PixiDevtoolsConnection | undefined;
  let currentWorld: World | undefined;
  let disposed = false;

  const replaceWorld = (world: World | undefined): string | undefined => {
    if (disposed) {
      throw new Error('City DevTools host has been disposed.');
    }
    if (world === currentWorld) {
      return world && connection ? connection.worldId(world) : undefined;
    }

    connection?.dispose();
    connection = undefined;
    currentWorld = undefined;

    if (!world) {
      return undefined;
    }

    const nextConnection = attachDevtools(world, {
      label: 'City simulation',
      observeCore: true,
    });
    connection = nextConnection;
    currentWorld = world;
    return nextConnection.worldId(world);
  };

  if (initialWorld) {
    replaceWorld(initialWorld);
  }

  return {
    replaceWorld,
    worldId: () => (currentWorld && connection ? connection.worldId(currentWorld) : undefined),
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      connection?.dispose();
      connection = undefined;
      currentWorld = undefined;
    },
  };
}
