import test from 'node:test';
import assert from 'node:assert/strict';
import { composeRoutine } from '../src/routine-compose.js';

const home = { type: 'home' },
  eat = { type: 'eat' },
  inspect = { type: 'inspect_storage' };
const set = { type: 'set_home' },
  wait = { type: 'wait', seconds: 2 };
const go = (x, y = 64, z = 0) => ({ type: 'goto', x, y, z });
const collect = (count) => ({ type: 'collect', block: 'minecraft:oak_log', count });
const deposit = (count) => ({ type: 'deposit', item: 'minecraft:oak_log', count });
const base = [set, go(1, 64, 2), collect(8), wait, deposit(8), home];
const other = [eat, inspect];

test('block editing handles unequal ranges, reverse order, whole input, and final insertion slots', () => {
  assert.deepEqual(
    composeRoutine(base, 'swap-ranges', 5, 5, 2, 3).actions,
    composeRoutine(base, 'swap-ranges', 2, 3, 5, 5).actions,
  );
  assert.deepEqual(composeRoutine(base, 'move-range', 1, 6, 1).actions, base);
  assert.deepEqual(composeRoutine(base, 'move-range', 2, 3, 5).actions, [
    set,
    wait,
    deposit(8),
    home,
    go(1, 64, 2),
    collect(8),
  ]);
  assert.deepEqual(composeRoutine(base, 'replace-range', 1, 6, other).actions, other);
  assert.deepEqual(composeRoutine(base, 'cycle-insert', other, 4).actions, [
    set,
    go(1, 64, 2),
    collect(8),
    wait,
    eat,
    inspect,
    deposit(8),
    home,
  ]);
  assert.deepEqual(composeRoutine([set], 'weave-chunks', [eat, home, inspect], 2).actions, [set, eat, home, inspect]);
  assert.deepEqual(composeRoutine(base, 'before-type', 'eat', other).actions, base);
});

test('transformations preserve non-goto actions and reject world-bound overflow', () => {
  assert.deepEqual(composeRoutine([go(1, 65, 2)], 'rotate-route', '0,64,0', -1).actions, [go(2, 65, -1)]);
  assert.deepEqual(composeRoutine([go(1, 65, 2)], 'rotate-route', '0,64,0', 4).actions, [go(1, 65, 2)]);
  assert.deepEqual(composeRoutine([go(-3, 65, -1)], 'snap-route', 2).actions, [go(-2, 66, 0)]);
  assert.deepEqual(composeRoutine([go(1), go(3)], 'anchor-route', '10,70,20').actions, [
    go(10, 70, 20),
    go(12, 70, 20),
  ]);
  assert.deepEqual(composeRoutine([go(1), go(3)], 'offset-range', 2, 2, 2, 0, 0).actions, [go(1), go(5)]);
  assert.deepEqual(composeRoutine([go(1, 65, 2)], 'mirror-route', 'y', 64).actions, [go(1, 63, 2)]);
  for (const [command, ...args] of [
    ['scale-route', '0,64,0', 1_000_000],
    ['mirror-route', 'x', -29999984],
    ['offset-range', 1, 1, 1, 0, 0],
    ['snap-route', 1_000_000],
    ['rotate-route', '-29999984,64,0', 2],
  ])
    assert.throws(() => composeRoutine([go(29999984), go(29999983)], command, ...args), undefined, command);
  assert.throws(() => composeRoutine([go(0), go(1)], 'anchor-route', '29999984,64,0'));
  assert.throws(() => composeRoutine([home], 'anchor-route', '0,64,0'), /at least one goto/);
});

test('parameter setters affect exact matching targets and selected wait ranges only', () => {
  const input = [
    collect(1),
    { type: 'collect', block: 'dirt', count: 2 },
    { type: 'deposit', item: 'oak_log' },
    wait,
    wait,
  ];
  assert.deepEqual(composeRoutine(input, 'set-collect', 'oak_log', 64).actions.slice(0, 2), [
    collect(64),
    { type: 'collect', block: 'minecraft:dirt', count: 2 },
  ]);
  assert.deepEqual(composeRoutine(input, 'set-deposit', 'oak_log', 2304).actions[2], deposit(2304));
  assert.deepEqual(composeRoutine(input, 'set-wait-range', 5, 5, 1.5).actions.slice(3), [
    wait,
    { type: 'wait', seconds: 1.5 },
  ]);
});

test('expansions refuse more than 100 steps', () => {
  const full = Array.from({ length: 100 }, () => home);
  for (const [command, args] of Object.entries({
    'replace-range': [1, 1, other],
    'repeat-range': [1, 2, 2],
    'weave-chunks': [other, 1],
    'cycle-insert': [other, 1],
    'before-type': ['home', other],
    'after-type': ['home', other],
    'replace-type': ['home', other],
    'waypoint-waits': [1, '0,64,0'],
    'round-trip': ['0,64,0', '1,64,0'],
    patrol: [1, '0,64,0', '1,64,0'],
    'storage-round': ['0,64,0'],
    'gather-store': ['dirt', 1, 1, '0,64,0', '1,64,0'],
  }))
    assert.throws(() => composeRoutine(full, command, ...args), /1 to 100 actions/, command);
  assert.equal(composeRoutine(full.slice(0, 95), 'gather-store', 'dirt', 1, 1, '0,64,0', '1,64,0').actions.length, 100);
  assert.throws(() => composeRoutine(base, 'patrol', 100, '0,64,0', '1,64,0'), /1 to 100/);
  assert.throws(() => composeRoutine(base, 'gather-store', 'dirt', 2304, 1, '0,64,0', '1,64,0'), /1 to 100/);
});

test('invalid ranges, quantities, types, points, and inputs are refused', () => {
  const invalid = [
    ['replace-range', 0, 2, other],
    ['reverse-range', 3, 2],
    ['repeat-range', 2, 3, 1.5],
    ['move-range', 2, 3, 6],
    ['swap-ranges', 2, 4, 3, 5],
    ['weave-chunks', other, 0],
    ['cycle-insert', other, ''],
    ['before-type', 'attack', other],
    ['after-type', 'collect', []],
    ['replace-type', 'collect', [{ type: 'wat' }]],
    ['mirror-route', 'w', 1],
    ['mirror-route', 'x', Infinity],
    ['rotate-route', '0,64,0', 1.5],
    ['scale-route', '0,64,0', 0],
    ['snap-route', 0],
    ['anchor-route', '1,2'],
    ['offset-range', 1, 2, 1, 2],
    ['set-collect', 'oak_log', 65],
    ['set-deposit', 'oak_log', 0],
    ['set-wait-range', 1, 6, 0],
    ['waypoint-waits', 1],
    ['round-trip', '0,64,0'],
    ['patrol', 0, '0,64,0', '1,64,0'],
    ['resolve-home', '0,321,0'],
    ['storage-round', 'bad'],
    ['gather-store', 'bedrock', 1, 1, '0,64,0', '1,64,0'],
    ['gather-store', 'dirt', 1, 65, '0,64,0', '1,64,0'],
    ['unknown'],
  ];
  for (const [command, ...args] of invalid)
    assert.throws(() => composeRoutine(base, command, ...args), undefined, command);
  assert.throws(() => composeRoutine([], 'resolve-home', '0,64,0'));
  assert.throws(() => composeRoutine([{ type: 'wait', seconds: NaN }], 'resolve-home', '0,64,0'));
  assert.throws(() => composeRoutine(base, 'storage-round', ...Array(51).fill('0,64,0')), /1 to 50/);
});
