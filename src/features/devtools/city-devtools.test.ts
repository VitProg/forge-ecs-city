import { component, createWorld } from '@forge-ecs/core';
import { Container3D } from '@pixi/3d';
import { discoverPixiProviders } from '@forge-ecs/devtools-pixi';
import { createPixi3DFeature, Pixi3DRenderContexts } from '@forge-ecs/pixi-3d';
import { describe, expect, it, vi } from 'vitest';
import * as pixiDevtools from '@forge-ecs/devtools-pixi';

vi.mock('@forge-ecs/devtools-pixi', { spy: true });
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
  it('uses the live catalog without manual lists and discovers late definitions', () => {
    const world = createWorld();
    const Before = component(() => ({ value: 0 }), { name: 'Before connection' });
    world.types.component(Before);
    world.systems.addUpdate({ name: 'Catalog test system', update() {} }, 37);
    world.initialize();
    const attach = vi.mocked(pixiDevtools.attachDevtools);
    const host = createCityDevtoolsHost(world);
    try {
      const connection = attach.mock.results[0]!.value;
      expect(attach.mock.calls[0]![0]).toBe(world);
      expect(Object.keys((attach.mock.calls[0] as unknown as [unknown, object])[1])).toEqual([
        'label',
        'observeCore',
        'entityLabel',
      ]);
      const request = (op: string) => {
        const response = connection.request({ v: 1, id: op, op, worldId: host.worldId() });
        expect(response.ok).toBe(true);
        return JSON.stringify(response.data);
      };
      expect(request('listDescriptors')).toContain('Before connection');
      const Late = component(() => ({ value: 1 }), { name: 'After connection' });
      world.types.component(Late);
      expect(request('listDescriptors')).toContain('After connection');
      const response = connection.request({
        v: 1,
        id: 'systems',
        op: 'listSystems',
        worldId: host.worldId(),
      });
      expect(response.ok).toBe(true);
      const systems = response.data.items;
      expect(systems).toHaveLength(1);
      expect(systems[0]).toMatchObject({ label: 'Catalog test system', order: 37 });
    } finally {
      host.dispose();
      world.dispose();
      attach.mockRestore();
    }
  });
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
