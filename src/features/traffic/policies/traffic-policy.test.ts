import { describe, expect, it } from 'vitest';

import { referenceConstrainFollowerAdvance } from './test-fixtures/traffic-following-reference';

import {
  arbitrateJunction,
  getPriorityYieldReason,
  constrainFollowerAdvance,
  prepareTrafficPath,
  junctionPathsConflict,
  type JunctionIntent,
  type TrafficPoint,
} from './traffic-policy';
import {
  chooseNextRoadEdge,
  chooseRoadDestinationPlan,
  type RoadGraphEdge,
} from '../utils/traffic-route-planning';

describe('traffic policy', () => {
  it('avoids an immediate U-turn when another outgoing road exists', () => {
    const edges: RoadGraphEdge[] = [
      { id: 'back', from: 'junction', to: 'previous' },
      { id: 'east', from: 'junction', to: 'east-node' },
      { id: 'north', from: 'junction', to: 'north-node' },
    ];

    expect(chooseNextRoadEdge(edges, 'junction', 'previous', () => 0)?.id).toBe('east');
  });

  it('allows the reverse edge when it is the only outgoing option', () => {
    const edges: RoadGraphEdge[] = [{ id: 'back', from: 'junction', to: 'previous' }];

    expect(chooseNextRoadEdge(edges, 'junction', 'previous', () => 0)?.id).toBe('back');
  });

  it('uses the supplied seeded random sequence for repeatable branch choice', () => {
    const edges: RoadGraphEdge[] = [
      { id: 'east', from: 'junction', to: 'east-node' },
      { id: 'north', from: 'junction', to: 'north-node' },
      { id: 'west', from: 'junction', to: 'west-node' },
    ];
    const firstSamples = [0.1, 0.75];
    const secondSamples = [0.1, 0.75];
    const first = firstSamples.map(
      (sample) => chooseNextRoadEdge(edges, 'junction', undefined, () => sample)?.id,
    );
    const second = secondSamples.map(
      (sample) => chooseNextRoadEdge(edges, 'junction', undefined, () => sample)?.id,
    );

    expect(first).toEqual(['east', 'west']);
    expect(second).toEqual(first);
  });

  it('chooses a seeded reachable hop-distance goal and shortest directed route', () => {
    const current: RoadGraphEdge = { id: 'a-b', from: 'a', to: 'b' };
    const edges: RoadGraphEdge[] = [
      current,
      { id: 'b-a', from: 'b', to: 'a' },
      { id: 'b-c', from: 'b', to: 'c' },
      { id: 'c-b', from: 'c', to: 'b' },
      { id: 'c-d', from: 'c', to: 'd' },
      { id: 'd-c', from: 'd', to: 'c' },
      { id: 'd-e', from: 'd', to: 'e' },
    ];
    const shortest = chooseRoadDestinationPlan(edges, current, () => 0);
    const farthest = chooseRoadDestinationPlan(edges, current, () => 0.999);

    expect(shortest).toEqual({ goalNodeId: 'c', edgeIds: ['a-b', 'b-c'], hopDistance: 1 });
    expect(farthest).toEqual({
      goalNodeId: 'e',
      edgeIds: ['a-b', 'b-c', 'c-d', 'd-e'],
      hopDistance: 3,
    });
  });

  it('keeps car and bus bodies separated in either same-lane follower order', () => {
    const lane = [
      { x: 0, y: 0 },
      { x: 8, y: 0 },
    ];
    const leaderAhead = [
      { x: 3, y: 0 },
      { x: 8, y: 0 },
    ];
    const carBehindBus = constrainFollowerAdvance(lane, leaderAhead, 1.5, 0.8, 1.1);
    const busBehindCar = constrainFollowerAdvance(lane, leaderAhead, 1.5, 1.1, 0.8);

    expect(carBehindBus).toBeCloseTo(0.55, 6);
    expect(busBehindCar).toBeCloseTo(0.55, 6);
  });

  it('holds a follower before a leader merges into its lane around a curve', () => {
    const followerPath = [
      { x: 0, y: 0 },
      { x: 6, y: 0 },
    ];
    const mergingLeaderPath = [
      { x: 3, y: -1.2 },
      { x: 3.5, y: -0.5 },
      { x: 4, y: 0 },
      { x: 6, y: 0 },
    ];

    expect(constrainFollowerAdvance(followerPath, mergingLeaderPath, 1.5, 0.8, 1.1)).toBe(0);
  });

  it('gives way to a conflicting vehicle approaching from the right', () => {
    const north = intent('north', 'north', 'north', 0);
    const fromRight = intent('right', 'east', 'east', 1);

    expect(junctionPathsConflict(north, fromRight)).toBe(true);
    expect(decisionFor(arbitrateJunction([north, fromRight]), 'right').action).toBe('enter');
    expect(decisionFor(arbitrateJunction([north, fromRight]), 'north').action).toBe('yield');
  });

  it.each([
    ['east', 'south'],
    ['south', 'west'],
    ['west', 'north'],
    ['north', 'east'],
  ] as const)('uses the right-hand approach basis for %s-bound traffic', (ego, fromRight) => {
    const egoVehicle = intent(`ego-${ego}`, ego, ego, 1);
    const rightVehicle = intent(`right-${fromRight}`, fromRight, fromRight, 4);
    const decisions = arbitrateJunction([egoVehicle, rightVehicle]);

    expect(junctionPathsConflict(egoVehicle, rightVehicle)).toBe(true);
    expect(decisionFor(decisions, `right-${fromRight}`).action).toBe('enter');
    expect(decisionFor(decisions, `ego-${ego}`).action).toBe('yield');
  });

  it('allows independent right turns even when the other approach is physically on the right', () => {
    const first = intent('first', 'north', 'west', 0);
    const second = intent('second', 'east', 'north', 1);
    expect(junctionPathsConflict(first, second)).toBe(false);
    expect(getPriorityYieldReason(first, second)).toBeUndefined();
    const decisions = arbitrateJunction([first, second]);
    expect(decisionFor(decisions, 'first').action).toBe('enter');
    expect(decisionFor(decisions, 'second').action).toBe('enter');
  });

  it('does not grant both sides of any sampled conflicting movement pair', () => {
    const directions: JunctionIntent['approachDirection'][] = ['north', 'east', 'south', 'west'];
    const movements = directions.flatMap((approachDirection) =>
      directions.map((exitDirection, index) =>
        intent(`${approachDirection}-${exitDirection}`, approachDirection, exitDirection, index),
      ),
    );

    for (let firstIndex = 0; firstIndex < movements.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < movements.length; secondIndex += 1) {
        const first = movements[firstIndex];
        const second = movements[secondIndex];
        if (!first || !second || !junctionPathsConflict(first, second)) {
          continue;
        }
        const decisions = arbitrateJunction([first, second]);
        const enteringIds = decisions
          .filter((decision) => decision.action === 'enter')
          .map((item) => item.vehicleId);
        expect(enteringIds).not.toEqual(
          expect.arrayContaining([first.vehicleId, second.vehicleId]),
        );
        expect(decisions.filter((decision) => decision.action === 'enter')).toHaveLength(1);
      }
    }
  });

  it('lets an oncoming straight vehicle proceed before a conflicting left turn', () => {
    const leftTurn = intent('left-turn', 'north', 'east', 1);
    const oncomingStraight = intent('oncoming-straight', 'south', 'south', 4);
    const decisions = arbitrateJunction([leftTurn, oncomingStraight]);

    expect(junctionPathsConflict(leftTurn, oncomingStraight)).toBe(true);
    expect(decisionFor(decisions, 'oncoming-straight').action).toBe('enter');
    expect(decisionFor(decisions, 'left-turn').action).toBe('yield');
    expect(decisions.filter((decision) => decision.action === 'enter')).toHaveLength(1);
  });

  it('does not grant a straight westbound and south-to-west turn into the same exit together', () => {
    const westboundStraight = intent('westbound-straight', 'west', 'west', 1);
    const southApproachTurn = intent('south-approach-turn', 'north', 'west', 2);
    const decisions = arbitrateJunction([westboundStraight, southApproachTurn]);

    expect(junctionPathsConflict(westboundStraight, southApproachTurn)).toBe(true);
    expect(decisions.filter((decision) => decision.action === 'enter')).toHaveLength(1);
  });

  it('resolves a four-approach priority cycle with a stable arrival and id tie-break', () => {
    const intents = [
      intent('north', 'north', 'north', 5),
      intent('east', 'east', 'east', 5),
      intent('south', 'south', 'south', 5),
      intent('west', 'west', 'west', 5),
    ];
    const decisions = arbitrateJunction(intents);
    const repeated = arbitrateJunction(intents.slice().reverse());

    expect(
      decisions.filter((decision) => decision.action === 'enter').map((item) => item.vehicleId),
    ).toEqual(['east']);
    expect(repeated).toEqual(decisions);
    const entrants = intents.filter(
      (intent) => decisionFor(decisions, intent.vehicleId).action === 'enter',
    );
    for (let firstIndex = 0; firstIndex < entrants.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < entrants.length; secondIndex += 1) {
        const first = entrants[firstIndex];
        const second = entrants[secondIndex];
        if (first && second) {
          expect(junctionPathsConflict(first, second)).toBe(false);
        }
      }
    }
  });

  it('holds an inside vehicle reservation until its rear has cleared', () => {
    const inside = { ...intent('inside', 'north', 'north', 0), inside: true };
    const conflicting = intent('crossing-path', 'east', 'east', 1);
    const unrelated = intent('opposite-straight', 'south', 'south', 2);
    const decisions = arbitrateJunction([inside, conflicting, unrelated]);

    expect(decisionFor(decisions, 'inside')).toEqual({
      vehicleId: 'inside',
      action: 'inside',
      reservationHeld: true,
    });
    expect(decisionFor(decisions, 'crossing-path').action).toBe('yield');
    expect(decisionFor(decisions, 'opposite-straight').action).toBe('enter');

    const afterRearClear = arbitrateJunction([conflicting, unrelated]);
    expect(decisionFor(afterRearClear, 'crossing-path').action).toBe('yield');
    expect(decisionFor(afterRearClear, 'opposite-straight').action).toBe('enter');
    const afterRightHandTraffic = arbitrateJunction([conflicting]);
    expect(decisionFor(afterRightHandTraffic, 'crossing-path').action).toBe('enter');
  });
});

describe('prepared traffic geometry', () => {
  const routes: readonly (readonly TrafficPoint[])[] = [
    [
      { x: 0, y: 0 },
      { x: 8, y: 0 },
    ],
    [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 4 },
      { x: 8, y: 4 },
    ],
    [
      { x: -2, y: 1 },
      { x: 0.5, y: -0.75 },
      { x: 3.25, y: 0.5 },
      { x: 4.75, y: 3.125 },
      { x: 7.5, y: 3.25 },
    ],
    [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ],
    [
      { x: 4, y: 1 },
      { x: 1, y: 1 },
      { x: 1, y: 5 },
    ],
    [{ x: 2, y: -1 }],
  ];

  it('precomputes segment deltas, lengths, directions, and cumulative distances', () => {
    const prepared = prepareTrafficPath([
      { x: 0, y: 0 },
      { x: 3, y: 4 },
      { x: 3, y: 8 },
    ]);

    expect(prepared.length).toBe(9);
    expect(prepared.segments[1]).toEqual({
      start: { x: 0, y: 0 },
      end: { x: 3, y: 4 },
      deltaX: 3,
      deltaY: 4,
      length: 5,
      direction: { x: 0.6, y: 0.8 },
      cumulativeStart: 0,
    });
    expect(prepared.segments[2]).toEqual({
      start: { x: 3, y: 4 },
      end: { x: 3, y: 8 },
      deltaX: 0,
      deltaY: 4,
      length: 4,
      direction: { x: 0, y: 1 },
      cumulativeStart: 5,
    });
  });

  it('matches the saved baseline exactly across straight, curved, turning, and zero-length routes', () => {
    const moves = [0, 0.3, 0.55, 1.5, 3.8];
    const halfLengths = [0.4, 0.8, 1.1];
    const tolerances = [0.4, 0.85, 1.5];

    for (const followerPath of routes) {
      const preparedFollower = prepareTrafficPath(followerPath);
      for (const leaderPath of routes) {
        const preparedLeader = prepareTrafficPath(leaderPath);
        for (const desiredMove of moves) {
          for (const followerHalfLength of halfLengths) {
            for (const leaderHalfLength of halfLengths) {
              for (const laneTolerance of tolerances) {
                const mergeApproachTolerance = 1.5;
                const bodyGap = 0.55;
                const expected = referenceConstrainFollowerAdvance(
                  followerPath,
                  leaderPath,
                  desiredMove,
                  followerHalfLength,
                  leaderHalfLength,
                  laneTolerance,
                  mergeApproachTolerance,
                  bodyGap,
                );
                const actual = constrainFollowerAdvance(
                  followerPath,
                  leaderPath,
                  desiredMove,
                  followerHalfLength,
                  leaderHalfLength,
                  laneTolerance,
                  mergeApproachTolerance,
                  bodyGap,
                  preparedFollower,
                  preparedLeader,
                );

                expect(actual).toBe(expected);
              }
            }
          }
        }
      }
    }
  });
});
function intent(
  vehicleId: string,
  approachDirection: JunctionIntent['approachDirection'],
  exitDirection: JunctionIntent['exitDirection'],
  arrivalTick: number,
): JunctionIntent {
  return {
    vehicleId,
    arrivalTick,
    approachDirection,
    exitDirection,
    stopped: true,
    inside: false,
  };
}

function decisionFor(
  decisions: ReturnType<typeof arbitrateJunction>,
  vehicleId: string,
): ReturnType<typeof arbitrateJunction>[number] {
  const decision = decisions.find((item) => item.vehicleId === vehicleId);
  if (!decision) {
    throw new Error(`Missing junction decision for ${vehicleId}.`);
  }
  return decision;
}
