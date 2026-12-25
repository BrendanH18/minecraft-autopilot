import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testDirectory } from '../../../test/helpers.js';
import { parseRoutine } from '../../../src/routine.js';
import { COMPARE_ROUTINES_COMMANDS } from '../src/routine-compare.js';
import { SELECT_ROUTINE_COMMANDS } from '../src/routine-select.js';
import {
  beforeRoutine,
  afterRoutine,
  compareArgs,
  compareFixtures,
  selectFixtures,
} from './routine-batch8-fixtures.js';
import { CLI_PATH } from './cli-path.js';

const exec = promisify(execFile);
test('all 50 comparison and selection commands run through the CLI offline and preserve files', {
  timeout: 180000,
}, async (t) => {
  const directory = await testDirectory(t),
    before = join(directory, 'before.json'),
    after = join(directory, 'after.json');
  await writeFile(before, JSON.stringify(beforeRoutine));
  await writeFile(after, JSON.stringify(afterRoutine));
  // Each command is a subtest, because the comparison checks do not name their command.
  const run = async (group, name, ...params) => {
    const bridge = join(directory, 'nonexistent.json');
    const { stdout, stderr } = await exec(process.execPath, [
      CLI_PATH,
      '--json',
      '--bridge',
      bridge,
      group,
      name,
      '--',
      ...params,
    ]);
    assert.equal(stderr, '');
    return stdout;
  };
  const names = (commands) => commands.map(([signature]) => signature.split(' ')[0]).sort();
  assert.deepEqual(Object.keys(compareFixtures).sort(), names(COMPARE_ROUTINES_COMMANDS));
  assert.deepEqual(Object.keys(selectFixtures).sort(), names(SELECT_ROUTINE_COMMANDS));
  for (const [name, check] of Object.entries(compareFixtures))
    await t.test(`compare-routines ${name}`, async () => {
      check(JSON.parse(await run('compare-routines', name, before, after, ...(compareArgs[name] ?? []))));
    });
  for (const [name, [args, steps]] of Object.entries(selectFixtures))
    await t.test(`select-routine ${name}`, async () => {
      const stdout = await run('select-routine', name, before, ...args);
      const { actions } = JSON.parse(stdout);
      assert.deepEqual(
        actions,
        steps.map((i) => beforeRoutine[i - 1]),
      );
      assert.deepEqual(parseRoutine(stdout), actions);
    });
  assert.equal(await readFile(before, 'utf8'), JSON.stringify(beforeRoutine));
  assert.equal(await readFile(after, 'utf8'), JSON.stringify(afterRoutine));
  await assert.rejects(
    exec(process.execPath, [CLI_PATH, '--json', 'select-routine', 'item', before, 'coal']),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(JSON.parse(error.stderr).error, /no actions/);
      return true;
    },
  );
});
