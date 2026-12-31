import { component, createWorld } from '@forge-ecs/core';
import { Container3D } from '@pixi/3d';
import { discoverPixiProviders } from '@forge-ecs/devtools-pixi';
import { createPixi3DFeature, Pixi3DRenderContexts } from '@forge-ecs/pixi-3d';
import { describe, expect, it } from 'vitest';
import { createCityDevtoolsHost } from './city-devtools';

function createWorldWithPixiContext() {
  const Position = component(() => ({ x: 0, y: 0 }));
  const parent = new Container3D();
  const world = createWorld();

  world.features.add(
    createPixi3DFeature({
      parent,
      position: Position,
      plane: 'xz',
    }),
  );
  world.initialize();

  return { world, parent };
}

describe('City DevTools host', () => {
  it('discovers rendering contexts and safely replaces, clears, and disposes worlds', () => {
    const first = createWorldWithPixiContext();
    const second = createWorldWithPixiContext();
    const host = createCityDevtoolsHost(first.world);
    const firstContexts = first.world.tryGetResource(Pixi3DRenderContexts);

    try {
      const firstWorldId = host.worldId();
      expect(firstWorldId).toBeTypeOf('string');
      expect(host.replaceWorld(first.world)).toBe(firstWorldId);
      expect(discoverPixiProviders(first.world, firstWorldId!).length).toBe(1);
      expect(firstContexts?.[0]?.active).toBe(true);

      first.world.reset();
      expect(host.worldId()).toBe(firstWorldId);
      expect(firstContexts?.[0]?.active).toBe(true);
      expect(discoverPixiProviders(first.world, firstWorldId!).length).toBe(1);

      const secondWorldId = host.replaceWorld(second.world);
      expect(secondWorldId).toBeTypeOf('string');
      expect(host.worldId()).toBe(secondWorldId);
      expect(discoverPixiProviders(second.world, secondWorldId!).length).toBe(1);

      expect(host.replaceWorld(undefined)).toBeUndefined();
      expect(host.worldId()).toBeUndefined();

      host.dispose();
      expect(() => host.replaceWorld(first.world)).toThrow('City DevTools host has been disposed.');

      first.world.dispose();
      expect(firstContexts?.[0]?.active).toBe(false);
    } finally {
      host.dispose();
      first.world.dispose();
      second.world.dispose();
      first.parent.destroy({ children: true });
      second.parent.destroy({ children: true });
    }
  });
});
