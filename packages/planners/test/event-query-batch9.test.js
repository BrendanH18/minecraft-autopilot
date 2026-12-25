import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EVENT_QUERY_COMMANDS, eventQueryReport } from '../src/event-query-tools.js';
import { testDirectory } from '../../../test/helpers.js';
import { CLI_PATH } from './cli-path.js';
const events = [
  { event: 'start', time: '2026-01-01T00:00:02Z', value: 1, label: 'alpha', tags: ['x'] },
  { event: 'decision', time: '2026-01-01T00:00:01Z', value: 3, label: 'beta', tags: ['y'] },
  { event: 'result', time: '2026-01-01T00:00:03Z', value: 2, label: 'alpha', tags: ['x'] },
  { event: 'finish', value: null },
];
const content = events.map(JSON.stringify).join('\n');
const cases = {
  'field-present': [['/label'], (r) => r, [1, 2, 3]],
  'field-missing': [['/label'], (r) => r, [4]],
  'field-equals': [['/label', '"alpha"'], (r) => r, [1, 3]],
  'field-not-equals': [['/label', '"alpha"'], (r) => r, [2]],
  'numeric-between': [['/value', '2', '3'], (r) => r, [2, 3]],
  'string-prefix': [['/label', 'al'], (r) => r, [1, 3]],
  'string-suffix': [['/label', 'ta'], (r) => r, [2]],
  'string-contains': [['/label', 'ph'], (r) => r, [1, 3]],
  'array-contains': [['/tags', '"x"'], (r) => r, [1, 3]],
  'field-types': [['/label'], (r) => r, { string: 3, missing: 1 }],
  'group-count': [['/value'], (r) => r.map((x) => x.count), [1, 1, 1, 1]],
  'distinct-values': [['/label'], (r) => r, ['alpha', 'beta']],
  project: [
    ['/label', '/value'],
    (r) => r[3],
    {
      line: 4,
      fields: [
        { path: '/label', present: false, value: null },
        { path: '/value', present: true, value: null },
      ],
    },
  ],
  'numeric-sum': [['/value'], (r) => r, { value: 6, numeric: 3, excluded: 1 }],
  'numeric-mean': [['/value'], (r) => r.value, 2],
  'numeric-extrema': [['/value'], (r) => r.value, { minimum: 1, maximum: 3, minimumLines: [1], maximumLines: [2] }],
  'numeric-quantile': [['/value', '25'], (r) => r.value, 1.5],
  'adjacent-field-changes': [['/label'], (r) => r.length, 2],
  'increasing-breaks': [['/value'], (r) => r, [{ fromLine: 2, toLine: 3, before: 3, after: 2 }]],
  'decreasing-breaks': [['/value'], (r) => r, [{ fromLine: 1, toLine: 2, before: 1, after: 3 }]],
  'timestamp-window': [['2026-01-01T00:00:01Z', '2026-01-01T00:00:02Z'], (r) => r, [1, 2]],
  'clock-regressions': [[], (r) => r, [{ fromLine: 1, toLine: 2, seconds: 1 }]],
  'event-pairs': [['decision', 'result'], (r) => r, [{ fromLine: 2, toLine: 3, run: 1 }]],
  'duplicate-records': [[], (r) => r, []],
  'field-coverage': [
    ['/label', '/value'],
    (r) => r,
    [
      { path: '/label', present: 3, null: 0, missing: 1 },
      { path: '/value', present: 4, null: 1, missing: 0 },
    ],
  ],
};
test('event-query25 expected results and real transcript CLI', async (t) => {
  const file = join(await testDirectory(t), 'events.jsonl');
  await writeFile(file, content);
  for (const [signature] of EVENT_QUERY_COMMANDS) {
    const name = signature.split(' ')[0],
      [args, pick, expected] = cases[name],
      actual = eventQueryReport(content, name, args).result;
    assert.deepEqual(pick(actual), expected, name);
    const processResult = spawnSync(process.execPath, [CLI_PATH, 'event-query', name, file, ...args], {
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(processResult.status, 0, `${name}: ${processResult.stderr}`);
    assert.deepEqual(JSON.parse(processResult.stdout).result, actual, `${name} shipped CLI`);
    assert.equal(await readFile(file, 'utf8'), content, 'input unchanged');
  }
});
test('event query malformed/empty data and invalid parameters', () => {
  assert.deepEqual(eventQueryReport('invalid\n', 'field-present', ['/value']).result, []);
  assert.equal(eventQueryReport('', 'numeric-sum', ['/value']).result.value, null);
  assert.throws(() => eventQueryReport(content, 'field-equals', ['/value', '1e400']));
  assert.throws(() => eventQueryReport(content, 'field-equals', ['/value', '{}']));
  assert.throws(() => eventQueryReport(content, 'timestamp-window', ['2026-02-30T00:00:00Z', '2026-03-01T00:00:00Z']));
  assert.throws(() => eventQueryReport(content, 'numeric-quantile', ['/value', '101']));
  assert.throws(() => eventQueryReport(content, 'bad'));
  assert.deepEqual(eventQueryReport('{"event":"x"}\n{"event":"x"}', 'duplicate-records').result, [[1, 2]]);
});
test('array runtime length is absent from recorded event evidence', () => {
  assert.deepEqual(eventQueryReport(content, 'field-present', ['/tags/length']).result, []);
  assert.deepEqual(eventQueryReport(content, 'field-coverage', ['/tags/length']).result, [
    { path: '/tags/length', present: 0, null: 0, missing: 4 },
  ]);
  assert.deepEqual(eventQueryReport(content, 'numeric-sum', ['/tags/length']).result, {
    value: null,
    numeric: 0,
    excluded: 4,
  });
});
