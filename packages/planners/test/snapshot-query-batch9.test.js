import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SNAPSHOT_QUERY_COMMANDS, snapshotQueryReport } from '../src/snapshot-query-tools.js';
import { testDirectory } from '../../../test/helpers.js';
import { CLI_PATH } from './cli-path.js';
const snapshot = {
  savedAt: '2026-01-01T00:00:00Z',
  player: { position: { x: 1, y: 64, z: 2 } },
  inventory: [],
  meta: { empty: '', null: null, flag: true, items: [1, 1, 2], 'a/b': 'found' },
};
const cases = {
  field: [['/meta/null'], (r) => r, { present: true, value: null }],
  keys: [['/meta'], (r) => r, ['empty', 'null', 'flag', 'items', 'a/b']],
  'field-type': [['/inventory'], (r) => r, { present: true, type: 'array' }],
  'has-path': [['/meta/null'], (r) => r, true],
  children: [['/meta'], (r) => r.length, 5],
  leaves: [[], (r) => r.length, 11],
  'numeric-leaves': [[], (r) => r.map((x) => x.value), [1, 64, 2, 1, 1, 2]],
  'string-leaves': [[], (r) => r.map((x) => x.value), ['2026-01-01T00:00:00Z', '', 'found']],
  'null-leaves': [[], (r) => r, ['/meta/null']],
  'array-lengths': [
    [],
    (r) => r,
    [
      { path: '/inventory', length: 0 },
      { path: '/meta/items', length: 3 },
    ],
  ],
  'object-sizes': [[], (r) => r.find((x) => x.path === '/meta'), { path: '/meta', keys: 5 }],
  'deepest-paths': [[], (r) => r.depth, 3],
  'node-count': [[], (r) => r, { nodes: 17, leaves: 11 }],
  'key-frequency': [[], (r) => r.items, 1],
  'key-search': [['flag'], (r) => r.map((x) => x.path), ['/meta/flag']],
  'value-search': [['found'], (r) => r.map((x) => x.path), ['/meta/a~1b']],
  'subtree-paths': [['/meta/items'], (r) => r.length, 4],
  project: [
    ['/missing', '/meta/flag'],
    (r) => r,
    [
      { path: '/missing', present: false, value: null },
      { path: '/meta/flag', present: true, value: true },
    ],
  ],
  'missing-paths': [['/missing', '/meta/null'], (r) => r, ['/missing']],
  'numeric-range': [['2', '63'], (r) => r.map((x) => x.path), ['/player/position/z', '/meta/items/2']],
  'string-lengths': [[], (r) => r.find((x) => x.path === '/meta/a~1b'), { path: '/meta/a~1b', length: 5 }],
  'empty-values': [[], (r) => r.map((x) => x.path), ['/inventory', '/meta/empty']],
  'boolean-leaves': [[], (r) => r, [{ path: '/meta/flag', type: 'boolean', value: true }]],
  'compare-paths': [['/meta/items/0', '/meta/items/1'], (r) => r, true],
  'array-distinct': [['/meta/items'], (r) => r, { entries: 3, distinct: 2 }],
};
test('snapshot-query25 structural expectations and real file CLI', async (t) => {
  const file = join(await testDirectory(t), 'snapshot.json');
  await writeFile(file, JSON.stringify(snapshot));
  for (const [signature] of SNAPSHOT_QUERY_COMMANDS) {
    const name = signature.split(' ')[0],
      [args, pick, expected] = cases[name],
      actual = snapshotQueryReport(snapshot, name, args).result;
    assert.deepEqual(pick(actual), expected, name);
    const processResult = spawnSync(process.execPath, [CLI_PATH, 'snapshot-query', name, file, ...args], {
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(processResult.status, 0, `${name}: ${processResult.stderr}`);
    assert.deepEqual(JSON.parse(processResult.stdout).result, actual, `${name} shipped CLI`);
    assert.equal(await readFile(file, 'utf8'), JSON.stringify(snapshot), 'input unchanged');
  }
});
test('snapshot queries compare recorded objects by content, not key order', () => {
  const value = {
    ...snapshot,
    meta: {
      stacks: [
        { name: 'dirt', slots: [1, 2] },
        { slots: [1, 2], name: 'dirt' },
        { name: 'dirt', slots: [2, 1] },
      ],
    },
  };
  assert.deepEqual(snapshotQueryReport(value, 'array-distinct', ['/meta/stacks']).result, { entries: 3, distinct: 2 });
  assert.equal(snapshotQueryReport(value, 'compare-paths', ['/meta/stacks/0', '/meta/stacks/1']).result, true);
  assert.equal(snapshotQueryReport(value, 'compare-paths', ['/meta/stacks/0', '/meta/stacks/2']).result, false);
});
test('snapshot queries validate pointer and bound traversal', () => {
  assert.throws(() => snapshotQueryReport({ ...snapshot, extra: Infinity }, 'leaves'));
  assert.throws(() => snapshotQueryReport(snapshot, 'field', ['meta']));
  assert.throws(() => snapshotQueryReport(snapshot, 'field', ['/~2']));
  assert.throws(() => snapshotQueryReport(snapshot, 'unknown'));
  assert.deepEqual(snapshotQueryReport(snapshot, 'field', ['/meta/a~1b']).result, { present: true, value: 'found' });
  assert.equal(snapshotQueryReport(snapshot, 'compare-paths', ['/missing', '/meta/null']).result, null);
  assert.equal(snapshotQueryReport(snapshot, 'has-path', ['/toString']).result, false);
  const deep = structuredClone(snapshot);
  let n = deep;
  for (let i = 0; i < 42; i++) {
    n.deep = {};
    n = n.deep;
  }
  assert.throws(() => snapshotQueryReport(deep, 'leaves'));
});
test('array pointers expose recorded indices but not runtime length', () => {
  const value = { ...snapshot, meta: { length: 7, items: ['recorded'] } };
  for (const pointer of [
    '/inventory/length',
    '/meta/items/length',
    '/meta/items/01',
    '/meta/items/-',
    '/meta/items/1',
  ]) {
    assert.deepEqual(snapshotQueryReport(value, 'field', [pointer]).result, { present: false, value: null });
  }
  assert.deepEqual(snapshotQueryReport(value, 'field', ['/meta/items/0']).result, { present: true, value: 'recorded' });
  assert.deepEqual(snapshotQueryReport(value, 'field', ['/meta/length']).result, { present: true, value: 7 });
});
