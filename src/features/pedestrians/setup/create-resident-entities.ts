import type { Entity, World } from '@forge-ecs/core';
import { CrowdBody } from '@forge-ecs/crowd';
import { Position, PreviousPosition } from '@forge-ecs/movement';
import type { RuntimeConfig } from '../../../app/config';
import { ResidentData } from '../components/resident-data';
import { TravelUtility } from '../components/travel-utility';
import { ResidentTag } from '../tags/resident-tag';
import type { ResidentPurpose, ResidentStage } from '../contracts';
import { WaitingAt } from '../../transit/relations/passenger-relations';
import {
  PedestrianQueueSlots,
  pedestrianCrowdBody,
  pedestrianRadius,
} from '../utils/pedestrian-crowd';
import {
  createInitialResidentPlacements,
  type InitialResidentPlacement,
} from './resident-initialization';
import { initialResidentWalkPosition, nearestStopIndex } from './resident-placement';
import { createWalkingRouteIndex } from '../utils/walking-route-index';
import type { PedestrianRuntime } from '../pedestrian-runtime';
import type { CityMap } from '../../../shared/contracts';
import {
  recordCityBuildOperation,
  type CityBuildProgressState,
} from '../../generation/city-build-progress';
import type { GenerationWorkProgress } from '../../generation/generation-task-controller';
import { seededSpeedMultiplier } from '../../generation/deterministic-random';

export interface InitialResidentRider {
  readonly resident: Entity;
  readonly busIndex: number;
}

export interface ResidentEntitySetup {
  readonly residentEntities: Entity[];
  readonly initialRiders: InitialResidentRider[];
  readonly initialQueueSlots: PedestrianQueueSlots;
  readonly initialPlacements: InitialResidentPlacement[];
  readonly walkRoutes: ReturnType<typeof createWalkingRouteIndex>;
}

export interface CreateResidentEntitiesOptions {
  readonly world: World;
  readonly map: CityMap;
  readonly settings: Pick<RuntimeConfig, 'seed' | 'residentCount' | 'busCount' | 'busCapacity'>;
  readonly nodeEntities: ReadonlyMap<string, Entity>;
  readonly walkEdgesByFrom: ReadonlyMap<string, CityMap['edges'][number][]>;
  readonly random: () => number;
  readonly choosePedestrianBlockEntrance: PedestrianRuntime['choosePedestrianBlockEntrance'];
  readonly progress: CityBuildProgressState;
}

/** Creates deterministic initial resident entities and preserves setup metadata for transit. */
export function* createResidentEntities(
  options: CreateResidentEntitiesOptions,
): Generator<GenerationWorkProgress, ResidentEntitySetup, void> {
  const {
    world: ecs,
    map,
    settings,
    nodeEntities,
    walkEdgesByFrom,
    random,
    choosePedestrianBlockEntrance,
    progress,
  } = options;
  const residentEntities: Entity[] = [];
  const homeBlocks = map.blocks.filter((block) => block.kind === 'housing');
  const workBlocks = map.blocks.filter((block) => block.kind === 'work');
  const parkBlocks = map.blocks.filter((block) => block.kind === 'park');
  const walkRoutes = createWalkingRouteIndex(map);
  const initialPlacements = createInitialResidentPlacements(
    map,
    settings.residentCount,
    settings.seed,
    {
      busCount: settings.busCount,
      busCapacity: settings.busCapacity,
    },
  );
  const initialPlacementByIndex = new Map(
    initialPlacements.map((placement) => [placement.residentIndex, placement]),
  );
  const initialRiders: InitialResidentRider[] = [];
  const initialQueueSlots = new PedestrianQueueSlots();

  for (let index = 0; index < settings.residentCount; index++) {
    const placement = initialPlacementByIndex.get(index);
    const homeBlock = homeBlocks[Math.floor(random() * homeBlocks.length)];
    const workBlock = workBlocks[Math.floor(random() * workBlocks.length)];
    const parkBlock = parkBlocks[Math.floor(random() * parkBlocks.length)];
    const randomTripIntent: ResidentPurpose = random() < 0.18 ? 'park' : 'work';
    const plannedNode = placement
      ? map.nodes.find((node) => node.id === placement.targetNodeId)
      : undefined;
    const plannedBlock = plannedNode
      ? map.blocks.find((block) =>
          (block.entranceNodeIds?.length ? block.entranceNodeIds : [block.entranceNodeId]).includes(
            plannedNode.id,
          ),
        )
      : undefined;
    const tripIntent: ResidentPurpose =
      (placement?.stage === 'walking' || placement?.stage === 'inside-building') && plannedBlock
        ? plannedBlock.kind === 'park'
          ? 'park'
          : plannedBlock.kind === 'work'
            ? 'work'
            : 'home'
        : randomTripIntent;
    const destinationBlock =
      placement?.stage === 'walking' || placement?.stage === 'inside-building'
        ? plannedBlock
        : tripIntent === 'park'
          ? parkBlock
          : workBlock;
    const homeNode = homeBlock
      ? map.nodes.find((node) => node.id === homeBlock.entranceNodeId)
      : undefined;
    const workNode = workBlock
      ? map.nodes.find((node) => node.id === workBlock.entranceNodeId)
      : undefined;
    const parkNode =
      parkBlock && homeNode
        ? choosePedestrianBlockEntrance(map, parkBlock, homeNode.id, walkRoutes)
        : undefined;
    const destinationNode = destinationBlock
      ? plannedNode && (placement?.stage === 'walking' || placement?.stage === 'inside-building')
        ? plannedNode
        : tripIntent === 'park'
          ? parkNode
          : map.nodes.find((node) => node.id === destinationBlock.entranceNodeId)
      : undefined;
    const placedOriginStopIndex =
      placement?.stage === 'waiting'
        ? (placement.stopIndex ?? -1)
        : placement?.stage === 'riding'
          ? (map.stops.find((stop) => stop.nodeId === placement.fromNodeId)?.routeIndex ?? -1)
          : placement
            ? nearestStopIndex(map, placement.currentNodeId, walkRoutes)
            : -1;
    const originStopIndex =
      placedOriginStopIndex >= 0
        ? placedOriginStopIndex
        : homeNode
          ? nearestStopIndex(map, homeNode.id, walkRoutes)
          : -1;
    const destinationStopIndex =
      placement?.stage === 'riding'
        ? (placement.stopIndex ?? -1)
        : destinationNode
          ? nearestStopIndex(map, destinationNode.id, walkRoutes)
          : -1;
    const originStop = map.stops[originStopIndex];

    if (
      !homeNode ||
      !workNode ||
      !parkNode ||
      !destinationNode ||
      !originStop ||
      destinationStopIndex < 0
    ) {
      yield* recordCityBuildOperation(progress, 'resident-skipped');
      continue;
    }

    const initialSpawn = placement
      ? { position: placement.position, currentNodeId: placement.currentNodeId }
      : initialResidentWalkPosition(map, walkEdgesByFrom, homeNode.id, 0);
    const homePosition = initialSpawn.position;
    const initialStage: ResidentStage =
      placement?.stage === 'waiting'
        ? 'waiting'
        : placement?.stage === 'riding'
          ? 'riding'
          : placement?.stage === 'inside-building'
            ? 'inside-building'
            : 'walking-to-destination';
    const initialPurpose =
      placement?.stage === 'inside-building' && plannedBlock
        ? plannedBlock.kind === 'work'
          ? 'work'
          : 'home'
        : 'home';
    const resident = ecs
      .newEntity()
      .set(Position, { x: homePosition.x, y: homePosition.y })
      .set(PreviousPosition, { x: homePosition.x, y: homePosition.y })
      .set(CrowdBody, {
        ...pedestrianCrowdBody(pedestrianRadius(settings.seed, index)),
        priority: 0,
      })
      .set(TravelUtility, { walkScore: 0, busScore: 0 })
      .set(ResidentData, {
        currentNodeId: initialSpawn.currentNodeId,
        nextWalkNodeId: placement?.stage === 'walking' ? (placement.toNodeId ?? '') : '',
        speedMultiplier: seededSpeedMultiplier(settings.seed, index, 0x4a19, 0.85, 1.15),
        rotationY: 0,
        previousRotationY: 0,
        homeNodeId: homeNode.id,
        workNodeId: workNode.id,
        parkNodeId: parkNode.id,
        destinationNodeId: destinationNode.id,
        originStopNodeId: originStop.platformNodeId,
        targetNodeId: placement?.targetNodeId ?? destinationNode.id,
        travelMode:
          placement?.stage === 'waiting' || placement?.stage === 'riding' ? 'bus' : 'walk',
        currentPurpose: initialPurpose,
        tripIntent,
        originStopIndex,
        destinationStopIndex,
        stage: initialStage,
        crosswalkId: '',
        curbWaitRemaining: 0,
        resumeStage: 'walking-to-stop',
        queueSequence: placement?.stage === 'waiting' ? index : -1,
        tripCount: 0,
        transitBoardings: placement?.stage === 'riding' ? 1 : 0,
        transitAlightings: 0,
        completedTransitTrips: 0,
        currentTripOnBus: placement?.stage === 'riding',
        currentTripAlighted: false,
        arrivalDelay: 0,
        stalledWalkSeconds: 0,
        recoveryFadeRemaining: 0,
        buildingDwellRemaining:
          placement?.stage === 'inside-building' ? (placement.dwellSeconds ?? 5) : 0,
      })
      .setTag(ResidentTag);

    residentEntities.push(resident);
    if (placement?.stage === 'waiting') {
      const stopEntity = nodeEntities.get(originStop.platformNodeId);
      if (stopEntity) {
        resident.link(WaitingAt, stopEntity);
        initialQueueSlots.acquire(originStop.id, resident.id);
      }
    } else if (placement?.stage === 'riding') {
      initialRiders.push({ resident, busIndex: placement.busIndex ?? 0 });
    }
    yield* recordCityBuildOperation(progress, 'resident-entities');
  }

  return { residentEntities, initialRiders, initialQueueSlots, initialPlacements, walkRoutes };
}
