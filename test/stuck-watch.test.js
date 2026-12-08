import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ESCAPE_MS,
  escapingMessage,
  PROGRESS_BLOCKS,
  ProgressWatch,
  returnStuckMessage,
  STALL_MS,
  StuckError,
  safeStep,
  stuckMessage,
  yawToward,
} from '../src/stuck-watch.js';

const SECOND = 1000;
const at = (x, y, z) => ({ x, y, z });

test('a stall of ten seconds starts one escape of at most five', () => {
  const watch = new ProgressWatch(0, at(0.5, -60, 0.5));
  assert.equal(watch.sample(9 * SECOND, at(1.4, -60, 0.5)), 'moving', 'under 2 blocks');
  assert.equal(watch.sample(10 * SECOND, at(1.4, -60, 0.5)), 'escape');
  assert.equal(watch.escaping, true);
  assert.equal(watch.sample(14 * SECOND, at(1.4, -59.5, 0.5)), 'escaping');
  assert.equal(watch.sample(14 * SECOND + 1, at(1.4, -59.5, 0.5), true), 'escaping', 'busy never extends an escape');
  assert.equal(watch.sample(15 * SECOND, at(1.4, -60, 0.5)), 'stuck');
});

test('escape progress counts from where the escape started, not the old anchor', () => {
  const watch = new ProgressWatch(0, at(0.5, -60, 0.5));
  assert.equal(watch.sample(STALL_MS, at(2.4, -60, 0.5)), 'escape', '1.9 blocks from the anchor');
  assert.equal(watch.sample(STALL_MS + 500, at(2.4, -58.9, 0.5)), 'escaping', 'a jump in place is not progress');
  assert.equal(watch.sample(STALL_MS + 1000, at(4.5, -60, 0.5)), 'free');
});

test('progress during the escape frees the trip and restarts the stall clock', () => {
  const watch = new ProgressWatch(0, at(0.5, -63, 0.5));
  assert.equal(watch.sample(STALL_MS, at(0.5, -63, 0.5)), 'escape');
  assert.equal(watch.sample(12 * SECOND, at(1.2, -60.5, 0.5)), 'free');
  assert.equal(watch.escaping, false);
  assert.equal(watch.sample(21 * SECOND, at(1.2, -60.5, 0.5)), 'moving');
  assert.equal(watch.sample(22 * SECOND, at(1.2, -60.5, 0.5)), 'escape', 'a new stall');
});

test('in water the escape ends only once the player leaves it or swims across', () => {
  const well = new ProgressWatch(0, at(0.5, -63, 0.5));
  assert.equal(well.gaveUp(3 * SECOND, at(0.5, -63, 0.5)), 'escape');
  assert.equal(well.sample(4 * SECOND, at(0.6, -60.7, 0.5), false, true), 'escaping', 'surfaced');
  assert.equal(well.sample(5 * SECOND, at(1.3, -60, 0.5), false, false), 'free', 'on the rim');

  const lake = new ProgressWatch(0, at(0.5, -62, 0.5));
  assert.equal(lake.sample(STALL_MS, at(0.5, -62, 0.5)), 'escape');
  assert.equal(lake.sample(12 * SECOND, at(2.6, -61.5, 0.5), false, true), 'free', 'swam across');

  assert.equal(new ProgressWatch(0, at(0.5, -60, 0.5)).sample(SECOND, at(0.5, -63, 0.5), false, true), 'moving');
});

test('walking and digging are not stalls', () => {
  const watch = new ProgressWatch(0, at(0, -60, 0));
  for (let step = 1; step <= 20; step++) assert.equal(watch.sample(step * 2 * SECOND, at(step * 2, -60, 0)), 'moving');
  for (let tick = 0; tick <= 30; tick++)
    assert.equal(watch.sample((40 + tick) * SECOND, at(40, -60, 0), true), 'moving');
  assert.equal(watch.sample(79 * SECOND, at(40, -60, 0)), 'moving');
  assert.equal(watch.sample(80 * SECOND, at(40, -60, 0)), 'escape');
});

test('giving up before any progress is the escape, and after progress is unreachable', () => {
  const sealed = new ProgressWatch(0, at(0.5, -60, 0.5));
  assert.equal(sealed.gaveUp(3 * SECOND, at(1.2, -60, 0.5)), 'escape');
  assert.equal(sealed.sample(4 * SECOND, at(0.5, -59, 0.5)), 'escaping');
  assert.equal(sealed.sample(8 * SECOND, at(0.5, -60, 0.5)), 'stuck');

  const walked = new ProgressWatch(0, at(0.5, -60, 0.5));
  assert.equal(walked.sample(SECOND, at(6.5, -60, 0.5)), 'moving');
  assert.equal(walked.gaveUp(2 * SECOND, at(6.5, -60, 0.5)), 'unreachable');

  assert.equal(new ProgressWatch(0, at(0.5, -60, 0.5)).gaveUp(SECOND, at(3.5, -60, 0.5)), 'unreachable');
});

test('shortened budgets for tests', () => {
  const watch = new ProgressWatch(0, at(0, 0, 0), { stallMs: 100, escapeMs: 50 });
  assert.equal(watch.sample(100, at(0, 0, 0)), 'escape');
  assert.equal(watch.sample(150, at(0, 0, 0)), 'stuck');
});

test('escapes step forward only into walls or onto footing, and face the target', () => {
  assert.equal(safeStep('solid', 'air'), true, 'a wall or a step up');
  assert.equal(safeStep('air', 'solid'), true, 'flat ground');
  assert.equal(safeStep('air', 'air'), false, 'a drop');
  assert.equal(safeStep('other', 'solid'), false, 'water, lava, fire or plants');
  assert.equal(safeStep('unknown', 'solid'), false, 'an unloaded block');
  // Mineflayer's yaw: 0 faces -z, π/2 faces -x.
  assert.ok(Math.abs(yawToward(at(0, 0, 0), at(0, 0, -5))) < 1e-12);
  assert.equal(yawToward(at(0, 0, 0), at(-5, 0, 0)), Math.PI / 2);
});

test('messages name the block, and a StuckError carries it', () => {
  assert.equal(stuckMessage(at(160.7, -59.99, -0.3)), 'Stuck at 160 -60 -1.');
  assert.equal(escapingMessage(at(160.5, -63, 0.5)), 'Stuck at 160 -63 0; trying to get free.');
  assert.equal(returnStuckMessage(at(-4.5, 70.2, 2.9)), 'Could not return to the starting point; stuck at -5 70 2.');
  const error = new StuckError(at(3.2, 64, -0.5));
  assert.equal(error.message, 'Stuck at 3 64 -1.');
  assert.deepEqual(error.position, at(3, 64, -1));
});

test('the Fabric mod uses the same budgets and wording', async () => {
  const java = await readFile(
    new URL('../mod/src/main/java/dev/minecraftagent/StuckWatch.java', import.meta.url),
    'utf8',
  );
  const nanos = (name) => Number(new RegExp(`${name} = ([\\d_]+)L;`).exec(java)[1].replaceAll('_', '')) / 1e6;
  assert.equal(nanos('STALL_NANOS'), STALL_MS);
  assert.equal(nanos('ESCAPE_NANOS'), ESCAPE_MS);
  assert.equal(Number(/PROGRESS_BLOCKS = ([\d.]+);/.exec(java)[1]), PROGRESS_BLOCKS);
  assert.ok(java.includes('return "Stuck at " + block(x, y, z) + ".";'));
  assert.ok(java.includes('return "Stuck at " + block(x, y, z) + "; trying to get free.";'));
  assert.ok(java.includes('return "Could not return to the starting point; stuck at " + block(x, y, z) + ".";'));
});
