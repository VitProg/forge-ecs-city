import { Container3D } from '@pixi/3d';
import { all, type Entity, type World } from '@forge-ecs/core';
import { Pixi3DSelectionClearRequest, Pixi3DSelectionRequest } from '@forge-ecs/pixi-3d';
import { discoverPixiProviders } from '@forge-ecs/devtools-pixi';
import { Pixi3DRenderContexts } from '@forge-ecs/pixi-3d';
import { describe, expect, it, vi } from 'vitest';

import {
  createCityPresentationFeature,
  type CityPresentationSelection,
} from './city-presentation-feature';
import { CityPresentationView } from './components/city-presentation-view';
import { createCityModelResources } from '../../render/prefabs';
import { createFixedCityMap } from '../city-map/setup/fixed-city-map';
import {
  createCitySimulation,
  createCitySimulationGenerator,
} from '../../simulation/city-simulation';

describe('City presentation readiness', () => {
  it('shows and clears an ECS-owned outline for a selected static owner', () => {
    const map = createFixedCityMap(4, 4, 31);
    const resources = createCityModelResources();
    const root = new Container3D();
    let world: World | undefined;
    let selection: CityPresentationSelection | undefined;
    const presentation = createCityPresentationFeature({
      generationId: 31,
      map,
      parent: root,
      resources,
      getSeed: () => 31,
      getSelection: () => selection,
      onSelection: (next) => {
        selection = next;
      },
      consumeSelectionGesturePermission: () => true,
    });
    const simulation = createCitySimulation(
      { seed: 31, citySize: 4, stopCount: 4, residentCount: 1, busCount: 0, carCount: 0 },
      map,
      presentation.feature,
    );
    simulation.onEcsWorldChanged((activeWorld) => {
      world = activeWorld;
    });
    let passes = 0;
    while (presentation.getStaticReadiness().status !== 'ready' && passes < 100) {
      simulation.readFrame();
      passes += 1;
    }

    const renderContexts = world?.tryGetResource(Pixi3DRenderContexts);
    expect(renderContexts?.some((context) => context.active)).toBe(true);
    expect(discoverPixiProviders(world!, 'city-readiness-test')).toHaveLength(1);

    let target: Entity | undefined;
    world?.query(all(CityPresentationView)).forEachEntityComponents((entity, view) => {
      if (view.model?.kind === 'house') {
        target = entity;
      }
    });
    expect(target).toBeDefined();
    const targetView = target!.read(CityPresentationView);
    const meshes = targetView.selectionMeshes;
    expect(meshes?.length).toBeGreaterThan(0);
    const originalMaterial = meshes![0]!.material;
    const originalBaseColor = originalMaterial.baseColor;
    const model = targetView.model;
    expect(model?.kind).toBe('house');
    const windows = model?.kind === 'house' ? model.prefab.parts.windows : undefined;
    expect(windows).toBeDefined();
    const setWindowMaterial = vi.spyOn(windows!.batch, 'setMaterialAt');

    world?.sendEvent(Pixi3DSelectionRequest, { target: target!.gid });
    simulation.readFrame();
    expect(meshes![0]!.material).not.toBe(originalMaterial);
    expect(meshes![0]!.material.baseColor).not.toBe(originalBaseColor);
    expect(meshes![0]!.material.alpha).toBe(originalMaterial.alpha);
    expect(setWindowMaterial).toHaveBeenCalledTimes(windows!.batch.size);
    const windowTint =
      target!.read(CityPresentationView).selectionTintMaterials?.batchBindings[0]?.tinted;
    expect(windowTint).toBeDefined();
    const destroyWindowTint = vi.spyOn(windowTint!, 'destroy');

    world?.sendEvent(Pixi3DSelectionClearRequest, {});
    simulation.readFrame();
    expect(meshes![0]!.material).toBe(originalMaterial);
    expect(setWindowMaterial).toHaveBeenCalledTimes(windows!.batch.size * 2);
    expect(destroyWindowTint).toHaveBeenCalledOnce();

    simulation.dispose();
    presentation.dispose();
    resources.dispose();
    root.destroy({ children: true });
  });

  it('applies a direct ECS selection during one frame read without re-entering render', () => {
    const map = createFixedCityMap(4, 4, 19);
    const resources = createCityModelResources();
    const root = new Container3D();
    const simulationRef: { current?: ReturnType<typeof createCitySimulation> } = {};
    let world: World | undefined;
    const presentation = createCityPresentationFeature({
      generationId: 19,
      map,
      parent: root,
      resources,
      getSeed: () => 19,
      getSelection: () => undefined,
      onSelection: (selection) => {
        if (selection?.kind === 'resident') {
          simulationRef.current?.selectEntity(selection.kind, selection.id);
        }
      },
      consumeSelectionGesturePermission: () => true,
    });
    const simulation = createCitySimulation(
      { seed: 19, citySize: 4, stopCount: 4, residentCount: 1, busCount: 0, carCount: 0 },
      map,
      presentation.feature,
    );
    simulationRef.current = simulation;
    simulation.onEcsWorldChanged((activeWorld) => {
      world = activeWorld;
    });
    simulation.readFrame();

    let target: Entity | undefined;
    world?.query(all(CityPresentationView)).forEachEntityComponents((entity, view) => {
      if (view.model?.kind === 'resident') {
        target ??= entity;
      }
    });
    expect(target).toBeDefined();
    world?.sendEvent(Pixi3DSelectionRequest, { target: target!.gid });

    const frame = simulation.readFrame();
    expect(frame.selectedDebug).toMatchObject({ kind: 'resident', id: target!.id });

    simulation.dispose();
    presentation.dispose();
    resources.dispose();
    root.destroy({ children: true });
  });

  it('counts budgeted roots per pass, resets for a new world, and disposes with a cancelled stage', () => {
    const initialMap = createFixedCityMap(4, 4, 11);
    const resources = createCityModelResources();
    const root = new Container3D();
    const presentation = createCityPresentationFeature({
      generationId: 7,
      map: initialMap,
      parent: root,
      resources,
      getSeed: () => 11,
      getSelection: () => undefined,
      onSelection: () => undefined,
      consumeSelectionGesturePermission: () => true,
    });
    const simulation = createCitySimulation(
      { seed: 11, citySize: 4, stopCount: 4, residentCount: 1, busCount: 0, carCount: 0 },
      initialMap,
      presentation.feature,
    );

    simulation.readFrame();
    const firstPass = presentation.getStaticReadiness();
    expect(firstPass.generationId).toBe(7);
    expect(firstPass.status).toBe('pending');
    expect(firstPass.totalRoots).toBeGreaterThan(32);
    expect(firstPass.readyRoots).toBeLessThanOrEqual(32);
    expect(firstPass.pendingRoots).toBe(firstPass.totalRoots - firstPass.readyRoots);
    const pickableRoots = root.children.filter((child) => child.eventMode === 'static');
    expect(pickableRoots.length).toBeGreaterThan(0);
    expect(pickableRoots.length).toBeLessThanOrEqual(33);

    let passes = 0;
    while (presentation.getStaticReadiness().status === 'pending' && passes < 500) {
      simulation.readFrame();
      passes += 1;
    }
    expect(presentation.getStaticReadiness().status).toBe('ready');
    expect(presentation.getStaticReadiness().pendingRoots).toBe(0);

    const replacementMap = createFixedCityMap(6, 6, 22);
    simulation.reset(
      { seed: 22, citySize: 6, stopCount: 6, residentCount: 1, busCount: 0, carCount: 0 },
      replacementMap,
    );
    expect(presentation.getStaticReadiness()).toMatchObject({
      generationId: 7,
      status: 'pending',
      totalRoots: 0,
      readyRoots: 0,
      pendingRoots: 0,
    });
    simulation.readFrame();
    expect(presentation.getStaticReadiness().totalRoots).toBeGreaterThan(0);
    expect(presentation.getStaticReadiness().readyRoots).toBeLessThanOrEqual(32);

    simulation.dispose();
    presentation.dispose();
    expect(presentation.getStaticReadiness().status).toBe('disposed');
    resources.dispose();
    root.destroy({ children: true });

    const cancelledResources = createCityModelResources();
    const cancelledRoot = new Container3D();
    const cancelledPresentation = createCityPresentationFeature({
      generationId: 8,
      map: replacementMap,
      parent: cancelledRoot,
      resources: cancelledResources,
      getSeed: () => 22,
      getSelection: () => undefined,
      onSelection: () => undefined,
      consumeSelectionGesturePermission: () => true,
    });
    const builder = createCitySimulationGenerator(
      { seed: 22, citySize: 6, stopCount: 6, residentCount: 10, busCount: 1, carCount: 1 },
      replacementMap,
      cancelledPresentation.feature,
    );
    builder.next();
    builder.return(undefined as never);
    cancelledPresentation.dispose();
    expect(cancelledPresentation.getStaticReadiness().status).toBe('disposed');
    cancelledResources.dispose();
    cancelledRoot.destroy({ children: true });
  });
});
