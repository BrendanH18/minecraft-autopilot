import test from 'node:test';
import assert from 'node:assert/strict';
import { allocationCalculation } from '../src/allocation-tools.js';
import { bearingCalculation } from '../src/bearing-tools.js';
import { earthworksCalculation } from '../src/earthworks-tools.js';
import { eventQueryReport } from '../src/event-query-tools.js';
import { seriesReport } from '../src/evidence-series-common.js';
import { expeditionReport } from '../src/expedition-tools.js';
import { farmplanCalculation } from '../src/farmplan-tools.js';
import { fuelplanCalculation } from '../src/fuelplan-tools.js';
import { geometryCalculation } from '../src/geometry-tools.js';
import { gridCalculation } from '../src/grid-tools.js';
import { itineraryCalculation } from '../src/itinerary-tools.js';
import { journalReport } from '../src/journal-tools.js';
import { lightplanCalculation } from '../src/lightplan-tools.js';
import { logisticsReport } from '../src/logistics-tools.js';
import { navigationCalculation } from '../src/navigation.js';
import { perimeterCalculation } from '../src/perimeter-tools.js';
import { productionCalculation } from '../src/production-tools.js';
import { railplanCalculation } from '../src/railplan-tools.js';
import { rationCalculation } from '../src/ration-tools.js';
import { routineAudit } from '../src/routine-audit.js';
import { compareRoutines } from '../src/routine-compare.js';
import { routineReport } from '../src/routine-tools.js';
import { shapeCalculation } from '../src/shape-tools.js';
import { snapshotQueryReport } from '../src/snapshot-query-tools.js';
import { stockReport } from '../src/stock-tools.js';
import { suppliesReport } from '../src/supplies.js';
import { surveyView } from '../src/survey.js';
import { tradeplanCalculation } from '../src/tradeplan-tools.js';

const calculators = {
  allocation: allocationCalculation,
  bearing: bearingCalculation,
  earthworks: earthworksCalculation,
  farmplan: farmplanCalculation,
  fuelplan: fuelplanCalculation,
  grid: gridCalculation,
  lightplan: lightplanCalculation,
  perimeter: perimeterCalculation,
  production: productionCalculation,
  railplan: railplanCalculation,
  ration: rationCalculation,
  shape: shapeCalculation,
  tradeplan: tradeplanCalculation,
};
const run = (line) => {
  const [group, command, ...args] = line.split(' ');
  const { note: _note, ...output } = calculators[group](command, args);
  return 'result' in output ? output.result : output;
};
// Each expected value holds the fields to check. Zeros and whole numbers must be exact.
function expectLines(table) {
  for (const [line, expected] of table) {
    const actual = run(line);
    if (expected === null || typeof expected !== 'object') assert.equal(actual, expected, line);
    else for (const [key, value] of Object.entries(expected)) assert.deepEqual(actual[key], value, `${line}: ${key}`);
  }
}

test('whole counts are exact when decimal amounts divide evenly, and still round past a tie', () =>
  expectLines([
    ['perimeter post-count-closed 4.2 1.4', 3],
    ['perimeter post-count-closed 8.4 1.2', 7],
    ['perimeter post-count-closed 4.2001 1.4', 4],
    ['perimeter post-count-open 2.1 0.3', 8],
    ['perimeter post-count-open 2.1001 0.3', 9],
    ['perimeter wire-rolls 0.7 3 0.3', 7],
    ['perimeter mesh-rolls 2.1 2.1 0.7 0.3', 21],
    ['perimeter panel-count 2.1 0.3', 7],
    ['perimeter panel-count 2.1001 0.3', 8],
    ['perimeter maintenance-sections 2.1 0.7', 3],
    ['perimeter repair-stock 1000 10 10', 110],
    ['perimeter repair-stock 100 50 10', 55],
    ['perimeter repair-stock 100 100 10', 110],
    ['perimeter repair-stock 1001 10 10', 111],
    ['perimeter overlap-panels 0.4 0.2 0.1', 3],
    ['perimeter overlap-panels 0.4001 0.2 0.1', 4],
    ['perimeter picket-count 0.7 0.1 0', 7],
    ['perimeter picket-count 0.6999 0.1 0', 6],
    ['earthworks haul-trips 2.1 0.7', 3],
    ['earthworks haul-trips 2.1001 0.7', 4],
    ['earthworks lift-count 2.1 0.7', 3],
    ['earthworks lift-schedule 2.1 0.7 1', { length: 3 }],
    ['railplan fleet-size 2.1 0.7', 3],
    ['railplan signal-blocks 2.1 0.3', 7],
    ['railplan signal-boundaries 2.1 0.3', { length: 8 }],
    ['bearing sweep-count 90 0.8', 20],
    ['bearing sweep-count 60 0.8', 30],
    ['bearing sweep-count 20 0.9', 180],
    ['bearing sweep-count 89.99 0.8', 21],
    ['lightplan replacement-cycle 1 0.1 0.3', 3],
    ['lightplan replacement-cycle 1 0.1 0.2999', 2],
    ['lightplan fuel-budget 2 2.1 0.7', 6],
    ['lightplan line-spacing 1.1 0.1', 3],
    ['lightplan hanging-limit 0.3 0.1 0.2', 0],
    ['lightplan hanging-limit 0.3 0.1 0.2001', -1],
    ['lightplan line-lit-count 1.1 0 9 0.1', 2],
    ['grid cell-center 0.3 0.1 0', 0.35000000000000003],
    ['shape paint-budget 0,0;0.7,0;0.7,0.1;0,0.1 3 0.03', 7],
    ['shape paint-budget 0,0;0.7,0;0.7,0.1;0,0.1 3 0.0299', 8],
  ]));

test('amounts that exactly fit a limit are accepted and a larger amount is still refused', () => {
  expectLines([
    ['perimeter gate-remainder 0.3 0.1 3', 0],
    ['perimeter picket-gap 0.3 3 0.1', 0],
    ['perimeter patrol-coverage 2.1 3 0.35', { covered: true }],
    ['perimeter patrol-coverage 2.1001 3 0.35', { covered: false }],
    ['railplan grade-check 1 0.07 7', { withinLimit: true }],
    ['railplan grade-check 1 0.07001 7', { withinLimit: false }],
    ['earthworks cut-fill-balance 0.7 0.07 10', { borrow: 0, surplus: 0 }],
    ['bearing cone-test 0.1 0.4 0.3', true],
    ['bearing cone-test 0.1 0.4001 0.3', false],
    ['lightplan vertical-reach 0.3 0.1 0.2', 0],
    ['lightplan vertical-reach 0.3 0.1 0.2001', -1],
    ['lightplan level-margin 0.3 0.2 0.1', 0],
    ['lightplan line-deficits 1.1 0 2 0.1', []],
    ['lightplan rectangle-audit 1.1 0 0 2 1 0.1', { belowMinimum: 0 }],
    ['lightplan rectangle-audit 1.1 0 0 2 1 0.1001', { belowMinimum: 1 }],
    ['production utilization 4.2 1 42.857142857142854 3', { overloaded: false }],
    ['production utilization 4.3 1 42.857142857142854 3', { overloaded: true }],
    ['farmplan consumption-balance 3.3 3 1.1', { net: 0, sustainable: true }],
    ['farmplan consumption-balance 0.3 3 0.1', { net: 0, sustainable: true }],
    ['farmplan consumption-balance 0.2999 3 0.1', { sustainable: false }],
    ['ration checkpoint 3.3 3 1.1 0', { remaining: 0, reserveMargin: 0, exhausted: false }],
    ['ration checkpoint 0.3 3 0.1 0', { remaining: 0, reserveMargin: 0, exhausted: false }],
    ['ration checkpoint 0.2999 3 0.1 0', { exhausted: true }],
    [
      'ration checkpoints 0.3 1,3 0.1 0.2',
      {
        checkpoints: [
          { minutes: 1, remaining: 0.19999999999999998, reserveMargin: 0 },
          { minutes: 3, remaining: 0, reserveMargin: -0.2 },
        ],
      },
    ],
    ['tradeplan commission 0.3 0.5 0.15', { net: 0 }],
  ]);
  assert.throws(() => run('perimeter gate-remainder 0.2999 0.1 3'), /Gates exceed/);
  assert.throws(() => run('perimeter picket-gap 0.2999 3 0.1'), /Pickets exceed/);
});

test('item counts compare whole amounts, so subtracting decimals does not add a unit', () =>
  expectLines([
    ['ration refill 13.2 13.8 0.6', { items: 1, surplus: 0 }],
    ['ration refill 4.1 4.2 0.1', { items: 1, surplus: 0 }],
    ['ration refill 4.1 4.2001 0.1', { items: 2 }],
    ['ration refill-count 1 5 0.1 4.9', { refills: 0 }],
    ['ration refill-count 1.001 5 0.1 4.9', { refills: 1 }],
    ['ration loss 0.6 0.4 0.1', { items: 10 }],
    ['ration loss 0.6001 0.4 0.1', { items: 11 }],
    ['farmplan loss-buffer 0.6 0.4 0.1', { plants: 10 }],
    ['fuelplan burn-credit 3 1.1 3.3 80', { newFuel: 0, uncoveredSeconds: 0 }],
    ['fuelplan burn-credit 3 1.1 3.2999 80', { newFuel: 1 }],
  ]));

test('allocation budgets survive repeated decimal spending', () =>
  expectLines([
    ['allocation priority-floor 0.2,0.1 0.3 0.1', { granted: [0.2, 0.1], unspent: 0 }],
    ['allocation priority-floor 0.2,0.1 0.2999 0.1', { granted: [0.2, 0] }],
    ['allocation priority 0.2,0.1 0.3', { granted: [0.2, 0.1], unspent: 0, unfilled: [0, 0] }],
    ['allocation priority 0.2,0.1 0.2', { granted: [0.2, 0], unspent: 0 }],
    ['allocation whole-jobs 0.7,0.1,0.1 0.9', { accepted: [1, 2, 3], unspent: 0 }],
    ['allocation whole-jobs 0.7,0.1,0.1001 0.9', { accepted: [1, 2] }],
    ['allocation cheapest-jobs 0.7,0.1,0.1 0.9', { accepted: [2, 3, 1], unspent: 0 }],
    ['allocation priority-capacity 1,1 0.7,0.2 0.9', { granted: [1, 1], unusedCapacity: 0 }],
    ['allocation proportional 0.1,0.2 0.3', { granted: [0.1, 0.2], unspent: 0 }],
    ['allocation round-limit 0.3 0.1', { rounds: 3, remaining: 0 }],
    ['allocation reconcile 0.1,0.2 0.3,0', { totalChange: 0 }],
    ['allocation workers 0.1,0.2,0.3 6', { workers: [1, 2, 3] }],
    ['farmplan bed-allocation 6 0.1,0.2,0.3', { plants: [1, 2, 3] }],
  ]));

test('shape convex ignores the turn direction of collinear decimal vertices', () => {
  assert.equal(run('shape convex 0,0;0.1,0.3;0.4,1.2;0,9'), true);
  assert.equal(run('shape convex 0,0;1,3;4,12;0,90'), true);
  assert.equal(run('shape convex 0,0;0.1,0.3001;0.4,1.2;0,9'), false);
});

const line = (x) => `${x},64,0`;
test('route limits and samples allow for coordinate roundoff', () => {
  const itinerary = (command, ...args) => itineraryCalculation(command, args);
  const { samples } = itinerary('resample', 0.3, line(0), line(2.1));
  assert.equal(samples.length, 8);
  assert.equal(samples.at(-1).distance, 2.1);
  assert.equal(itinerary('resample', 0.3, line(0), line(2.1001)).samples.length, 9);
  assert.equal(navigationCalculation('route-sample', line(0), line(2.1), 0.3).points.length, 8);
  assert.equal(itinerary('stages', 0.3, line(0), line(0.1), line(0.3)).stages.length, 1);
  assert.equal(itinerary('stages', 0.3, line(0), line(0.1), line(0.3001)).stages.length, 2);
  assert.equal(itinerary('leg-limit', 0.1, line(0.2), line(0.3), line(0.4)).violations.length, 0);
  assert.equal(itinerary('leg-limit', 0.1, line(0.2), line(0.3001)).violations.length, 1);
  assert.equal(itinerary('climb-limit', 0.1, '0,64.2,0', '0,64.3,0').violations.length, 0);
  assert.equal(itinerary('climb-limit', 0.1, '0,64.2,0', '0,64.3001,0').violations.length, 1);
  assert.equal(itinerary('turn-limit', 0, '0,64,0', '0.1,64,0.1', '0.3,64,0.3').violations.length, 0);
  assert.equal(itinerary('turn-limit', 90, '0,64,0', '1,64,0', '1,64,1').violations.length, 0);
  assert.equal(itinerary('turn-limit', 89.999, '0,64,0', '1,64,0', '1,64,1').violations.length, 1);
  const reserve = itinerary('return-reserve', 0.1, 6, line(0), line(0.3)).stops[0];
  assert.equal(reserve.withinBudget, true);
  assert.ok(reserve.remainingSeconds >= 0 && reserve.remainingSeconds < 1e-9);
  assert.equal(itinerary('return-reserve', 0.1, 5.999, line(0), line(0.3)).stops[0].withinBudget, false);
  assert.equal(itinerary('deadline-stops', 0.1, 0, 3, line(0), line(0.3)).firstOverBudget, null);
  assert.equal(itinerary('deadline-stops', 0.1, 0, 2.999, line(0), line(0.3)).firstOverBudget, 1);
  assert.equal(itinerary('bottleneck', 0.1, 3, line(0), line(0.3)).dominant, 'equal');

  const contains = (point) => geometryCalculation('sphere-contains', line(0.1), 0.2, line(point)).contains;
  assert.deepEqual([contains(0.3), contains(0.3001)], [true, false]);
  const route = [line(0), line(0.1), line(0.3)];
  assert.deepEqual(geometryCalculation('route-at', 0.3, ...route).leg, 2);
  assert.equal(geometryCalculation('route-prefix', 0.3, ...route).points.length, 3);
  assert.throws(() => geometryCalculation('route-at', 0.3001, ...route), /exceeds/);
});

const at = (x, extra = {}) => ({
  connected: true,
  player: { position: { x, y: 64, z: 0 }, dimension: 'minecraft:overworld' },
  inventory: [],
  ...extra,
});
test('expedition budgets accept an arrival exactly on time', () => {
  const state = at(0.1);
  const onTime = expeditionReport(state, 'rendezvous', [line(0.4), '0.1', '3']);
  assert.deepEqual([onTime.feasibleEstimate, onTime.lateBySeconds], [true, 0]);
  assert.equal(expeditionReport(state, 'rendezvous', [line(0.4), '0.1', '2.999']).feasibleEstimate, false);
  assert.equal(expeditionReport(state, 'route-budget', ['0.1', '3', line(0.4)]).firstOverBudget, null);
  assert.equal(expeditionReport(state, 'route-budget', ['0.1', '2.999', line(0.4)]).firstOverBudget, 1);
});

test('routine audit accepts exact decimal wait and travel limits', () => {
  const wait = (seconds) => ({ type: 'wait', seconds });
  assert.equal(routineAudit([wait(4.2)], 'split-waits', 1.4).actions.length, 3);
  const budget = routineAudit([wait(1.1), wait(1.1), wait(1.1)], 'wait-budget', 3.3);
  assert.deepEqual([budget.passes, budget.remaining, budget.overBudget], [true, 0, []]);
  assert.equal(routineAudit([wait(1.1), wait(1.1), wait(1.1)], 'wait-budget', 3.299).passes, false);
  const go = (x) => ({ type: 'goto', x, y: 64, z: 0 });
  assert.equal(routineAudit([go(0.1), go(0.4)], 'travel-ceiling', 0.3).passes, true);
  assert.equal(routineAudit([go(0.1), go(0.4001)], 'travel-ceiling', 0.3).passes, false);
});

test('stock kit-scale and food-portions keep exact decimal products', () => {
  const scaled = (factor, count) => stockReport(at(0), 'kit-scale', [factor, `torch=${count}`]).items[0].count;
  assert.deepEqual([scaled('1.1', 100), scaled('1.1', 50), scaled('1.1', 101)], [110, 55, 112]);
  const food = at(0, { inventory: [{ name: 'minecraft:beetroot', count: 33 }] });
  assert.equal(stockReport(food, 'food-portions', ['1.1']).completePortions, 30);
  assert.equal(stockReport(food, 'food-portions', ['1.1001']).completePortions, 29);
});

test('inventory reports treat an item from a mod as an assumed stack of 64', () => {
  const state = at(0, {
    inventory: [
      { slot: 0, name: 'create:wrench', count: 1 },
      { slot: 1, name: 'create:wrench', count: 2 },
      { slot: 2, name: 'minecraft:bucket', count: 1 },
    ],
    containers: [{ x: 1, y: 64, z: 0, items: [{ name: 'create:wrench', count: 65 }] }],
  });
  assert.deepEqual(suppliesReport(state, 'nonstackable').items, []);
  const partial = suppliesReport(state, 'partial-stacks').stacks[0];
  assert.deepEqual([partial.maxStack, partial.stackSizeAssumed, partial.remaining], [64, true, 63]);
  assert.equal(suppliesReport(state, 'consolidation').potentiallyFreed, 1);
  assert.equal(stockReport(state, 'stack-fill', ['50']).stacks.length, 3);
  assert.deepEqual(logisticsReport(state, 'full-stacks').stacks, []);
  assert.equal(logisticsReport(state, 'stack-remainders').items[0].stackSizeAssumed, true);
  assert.equal(logisticsReport(state, 'container-loads').containers[0].minimumStacksEstimate, 2);
  assert.throws(() => suppliesReport(state, 'packing', ['create:wrench', '1']), /item or block name/);
});

test('survey block-directions compares block with block', () => {
  const state = at(0.5, { blocks: [] });
  state.player.position.z = 0.5;
  const directions = (...blocks) =>
    surveyView(
      { ...state, blocks: blocks.map(([x, y, z]) => ({ name: 'minecraft:stone', x, y, z })) },
      'block-directions',
    ).groups.map((group) => group.name);
  assert.deepEqual(directions([0, 63, 0]), ['same_column']);
  assert.deepEqual(directions([1, 64, 0]), ['east']);
  assert.deepEqual(directions([0, 64, -1]), ['north']);
});

test('itinerary hub reports a distance because it is given no speed', () => {
  const { chosen, candidates } = itineraryCalculation('hub', ['0,64,0', '3,64,0', '3,68,0']);
  assert.equal(chosen.totalDistance, 7);
  assert.ok(candidates.every((candidate) => !('totalSeconds' in candidate)));
});

test('routine reports compare values and flag builds', () => {
  const build = (block) => [{ type: 'build', block, cells: [{ x: 0, y: 64, z: 0 }] }];
  const { changes } = compareRoutines(build('dirt'), build('stone'), 'changed-fields');
  assert.deepEqual(
    changes[0].fields.map((entry) => entry.field),
    ['block'],
  );
  assert.deepEqual(routineReport(build('dirt'), 'warnings').warnings, [
    { step: 1, message: 'Building can modify terrain.' },
  ]);
});

test('journal settings show every recorded limit', () => {
  const settings = {
    maxSteps: 5,
    recovery: true,
    delivery: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    withdrawal: { item: 'minecraft:dirt', count: 3 },
  };
  const start = { time: '2026-01-01T00:00:00Z', event: 'start', goal: 'g', model: 'm', ...settings, criteria: null };
  assert.deepEqual(journalReport(JSON.stringify(start), 'settings').settings[0].settings, settings);
});

test('a constant series has no spread, so shape and fit statistics are unknown', () => {
  const series = (x, length) =>
    Array.from({ length }, (_, i) => ({
      format: 'mc-agent-snapshot',
      version: 1,
      savedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      player: { position: { x, y: 64, z: 0 }, dimension: 'minecraft:overworld' },
      inventory: [],
    }));
  const statistic = (x, length, command, ...args) =>
    seriesReport('vitals', series(x, length), 'x', command, args).result;
  assert.equal(statistic(-12.7, 3, 'skewness'), null);
  assert.equal(statistic(-12.7, 3, 'r-squared'), null);
  assert.equal(statistic(0.1, 10, 'skewness'), null);
  assert.equal(statistic(0.1, 10, 'lag-correlation'), null);
  assert.equal(statistic(0.1, 10, 'standard-deviation'), 0);
});

test('snapshot key-frequency counts object keys, not array positions', () => {
  const { result } = snapshotQueryReport(
    {
      inventory: [
        { name: 'dirt', count: 1 },
        { name: 'stone', count: 2 },
      ],
      7: null,
    },
    'key-frequency',
  );
  assert.deepEqual(result, { 7: 1, inventory: 1, name: 2, count: 2 });
});

test('limit messages have spaces around their numbers', () => {
  assert.throws(() => eventQueryReport('', 'field-coverage', []), /Give 1 to 100 pointers\./);
  assert.throws(() => snapshotQueryReport({}, 'project', []), /Give 1 to 100 pointers\./);
  assert.throws(() => snapshotQueryReport({}, 'key-search', ['']), /Give 1 to 1000 text characters\./);
});
