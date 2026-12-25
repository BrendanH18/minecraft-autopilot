import test from 'node:test';
import assert from 'node:assert/strict';
import { runFactorial } from '../src/planning-study-factorial.js';
import { PLANNING_GROUPS } from '../src/planning-tools.js';
import { deepFreeze } from './planning-study-fixtures.js';

// Temporary planner `vector factorial-wide`: it has more arguments than any real
// planner, so the ten-axis limit can be reached, and counts evaluations.
function withFixture(run) {
  const group = PLANNING_GROUPS.find((group) => group.name === 'vector');
  const names = Array.from({ length: 11 }, (_, index) => `<n${index + 1}>`).join(' ');
  const counter = { calls: 0 };
  const fixture = {
    signature: `factorial-wide ${names}`,
    types: Array(11).fill('n'),
    run: (...numbers) => {
      counter.calls++;
      return numbers.reduce((total, number) => total + number, 0);
    },
  };
  group.commands.push(fixture);
  try {
    return run(counter);
  } finally {
    group.commands.splice(group.commands.indexOf(fixture), 1);
  }
}

test('factorial evaluates every combination of two excavation axes and preserves the request', () => {
  const request = deepFreeze({
    args: [2, 3, 4],
    axes: [
      { index: 1, values: [1, 2] },
      { index: 3, values: [4, 5, 6] },
    ],
  });
  const report = runFactorial('tunnel', 'excavate', request);
  // width × height 3 × length
  assert.deepEqual(report, {
    axes: [
      { index: 1, values: [1, 2] },
      { index: 3, values: [4, 5, 6] },
    ],
    total: 6,
    cases: [
      { case: 1, values: [1, 4], args: [1, 3, 4], result: 12 },
      { case: 2, values: [1, 5], args: [1, 3, 5], result: 15 },
      { case: 3, values: [1, 6], args: [1, 3, 6], result: 18 },
      { case: 4, values: [2, 4], args: [2, 3, 4], result: 24 },
      { case: 5, values: [2, 5], args: [2, 3, 5], result: 30 },
      { case: 6, values: [2, 6], args: [2, 3, 6], result: 36 },
    ],
  });
  // The echo is a copy, so editing a report cannot reach the request.
  assert.notEqual(report.axes, request.axes);
  assert.notEqual(report.axes[0], request.axes[0]);
  assert.notEqual(report.axes[0].values, request.axes[0].values);
  assert.notEqual(report.cases[3].args, request.args);
});

test('factorial varies the first axis slowest and the last fastest, in supplied order', () => {
  // Axes are listed against argument order and values are unsorted: neither is rearranged.
  const reversed = runFactorial('tunnel', 'excavate', {
    args: [2, 3, 4],
    axes: [
      { index: 3, values: [5, 4] },
      { index: 1, values: [2, 1] },
    ],
  });
  assert.deepEqual(reversed.axes, [
    { index: 3, values: [5, 4] },
    { index: 1, values: [2, 1] },
  ]);
  assert.deepEqual(
    reversed.cases.map((row) => row.case),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    reversed.cases.map((row) => row.values),
    [
      [5, 2],
      [5, 1],
      [4, 2],
      [4, 1],
    ],
  );
  assert.deepEqual(
    reversed.cases.map((row) => row.args),
    [
      [2, 3, 5],
      [1, 3, 5],
      [2, 3, 4],
      [1, 3, 4],
    ],
  );
  assert.deepEqual(
    reversed.cases.map((row) => row.result),
    [30, 15, 24, 12],
  );

  // Three axes with eight distinct products expose any other nesting order.
  const cube = runFactorial('tunnel', 'excavate', {
    args: [9, 9, 9],
    axes: [
      { index: 1, values: [1, 2] },
      { index: 2, values: [1, 3] },
      { index: 3, values: [1, 5] },
    ],
  });
  assert.equal(cube.total, 8);
  assert.deepEqual(
    cube.cases.map((row) => row.values),
    [
      [1, 1, 1],
      [1, 1, 5],
      [1, 3, 1],
      [1, 3, 5],
      [2, 1, 1],
      [2, 1, 5],
      [2, 3, 1],
      [2, 3, 5],
    ],
  );
  assert.deepEqual(
    cube.cases.map((row) => row.result),
    [1, 5, 3, 15, 2, 10, 6, 30],
  );
  assert.ok(cube.cases.every((row) => row.args.join() === row.values.join()));

  // Repeated values are separate combinations.
  const repeated = runFactorial('tunnel', 'excavate', { args: [2, 3, 4], axes: [{ index: 3, values: [5, 5, 0] }] });
  assert.deepEqual(
    repeated.cases.map((row) => [row.case, row.values, row.result]),
    [
      [1, [5], 30],
      [2, [5], 30],
      [3, [0], 0],
    ],
  );
});

test('factorial keeps object and null results and whole-argument strings', () => {
  // repair cost = units × unit cost; repair wins ties with the replacement cost.
  const choices = runFactorial('durability', 'repair-or-replace', {
    args: [10, 2, 5],
    axes: [
      { index: 1, values: [10, 1] },
      { index: 3, values: [5, 20] },
    ],
  });
  assert.deepEqual(
    choices.cases.map((row) => row.result),
    [
      { repairCost: 20, replacementCost: 5, choice: 'replace' },
      { repairCost: 20, replacementCost: 20, choice: 'repair' },
      { repairCost: 2, replacementCost: 5, choice: 'repair' },
      { repairCost: 2, replacementCost: 20, choice: 'repair' },
    ],
  );

  // First period whose closing stock (on hand + deliveries - demands) is negative, else null.
  const stockouts = runFactorial('replenish', 'stockout-period', {
    args: [10, '0', '1'],
    axes: [
      { index: 1, values: [10, 0] },
      { index: 3, values: ['1', '0'] },
    ],
  });
  assert.deepEqual(
    stockouts.cases.map((row) => row.result),
    [null, null, 1, null],
  );

  // Order 3,2,4 on one server ends at 9; on two servers the third job follows the 2 and ends at 6.
  const makespans = runFactorial('queueplan', 'parallel-makespan', {
    args: ['3,2,4', 2],
    axes: [
      { index: 2, values: [1, 2] },
      { index: 1, values: ['3,2,4', '2,2,2'] },
    ],
  });
  assert.deepEqual(
    makespans.cases.map((row) => row.result),
    [9, 6, 6, 4],
  );
});

test('factorial rejects malformed requests and base arguments', () => {
  const axes = [{ index: 1, values: [2] }];
  const run = (request) => () => runFactorial('tunnel', 'excavate', request);
  assert.throws(run(null), /Supply a JSON request object/);
  assert.throws(run({ args: [2, 3, 4], axes, extra: 1 }), /unknown field/);
  assert.throws(run(JSON.parse('{"args":[2,3,4],"axes":[{"index":1,"values":[2]}],"__proto__":{}}')), /unknown field/);
  assert.throws(run({ axes }), /argument array/);
  // The base row is checked even though the only axis would replace the bad width.
  assert.throws(run({ args: [0, 3, 4], axes }), /positive number/);
});

test('factorial rejects malformed axes, indexes and values', () => {
  const run = (axes) => () => runFactorial('tunnel', 'excavate', { args: [2, 3, 4], axes });
  assert.throws(() => runFactorial('tunnel', 'excavate', { args: [2, 3, 4] }), /Supply 1–10 factorial axes/);
  assert.throws(run('[]'), /Supply 1–10 factorial axes/);
  assert.throws(run([]), /Supply 1–10 factorial axes/);

  assert.throws(run([null]), /Each axis must be an object/);
  assert.throws(run([[]]), /Each axis must be an object/);
  assert.throws(run([1]), /Each axis must be an object/);
  // Sparse arrays come only from JavaScript callers; a hole is refused, not skipped.
  assert.throws(run([, { index: 1, values: [2] }]), /JSON values only/);
  assert.throws(run([{ index: 1, values: [2] }, , { index: 3, values: [2] }]), /JSON values only/);
  assert.throws(run([{ index: 1, values: [2], extra: true }]), /unknown field/);
  assert.throws(
    run([
      { index: 2, values: [1] },
      { index: 3, values: [1] },
      { index: 2, values: [1] },
    ]),
    /Factorial axis indexes must be unique/,
  );

  assert.throws(run([{ index: 1, values: '2,3' }]), /Supply 1–100 replacement values/);
  assert.throws(run([{ index: 1, values: [1, , 2] }]), /JSON values only/);
  assert.throws(run([{ index: 1, values: [, 2] }]), /JSON values only/);
});

test('factorial enforces the axis and combination limits before evaluating combinations', () => {
  withFixture((counter) => {
    const args = Array(11).fill(0);
    const run = (axes) => runFactorial('vector', 'factorial-wide', { args, axes });
    const single = (count) => Array.from({ length: count }, (_, index) => ({ index: index + 1, values: [1] }));
    const pair = (count) => Array.from({ length: count }, (_, index) => ({ index: index + 1, values: [0, 1] }));
    const tens = (count) => Array.from({ length: count }, (_, index) => index);

    // Ten axes are accepted; the eleventh is refused although its index is unique.
    assert.deepEqual(run(single(10)).cases, [
      { case: 1, values: Array(10).fill(1), args: [...Array(10).fill(1), 0], result: 10 },
    ]);
    counter.calls = 0;
    assert.throws(() => run(single(11)), /Supply 1–10 factorial axes/);
    assert.equal(counter.calls, 1);

    // 10 × 10 = 100 and 2 × 2 × 5 × 5 = 100 combinations are accepted: one base
    // evaluation plus one per combination.
    counter.calls = 0;
    const square = run([
      { index: 1, values: tens(10) },
      { index: 2, values: tens(10) },
    ]);
    assert.equal(square.total, 100);
    assert.equal(counter.calls, 101);
    assert.deepEqual(square.cases[0], { case: 1, values: [0, 0], args, result: 0 });
    assert.deepEqual(square.cases[37].values, [3, 7]);
    assert.deepEqual(square.cases[99], { case: 100, values: [9, 9], args: [9, 9, ...Array(9).fill(0)], result: 18 });
    assert.equal(
      run([
        { index: 1, values: [0, 1] },
        { index: 2, values: [0, 1] },
        { index: 3, values: tens(5) },
        { index: 4, values: tens(5) },
      ]).total,
      100,
    );
    assert.equal(run(pair(6)).total, 64);

    // 101 is prime, so the smallest product above the limit is 2 × 51 = 102.
    for (const axes of [
      [
        { index: 1, values: [0, 1] },
        { index: 2, values: tens(51) },
      ],
      [
        { index: 1, values: tens(51) },
        { index: 2, values: [0, 1] },
      ],
      [
        { index: 1, values: tens(10) },
        { index: 2, values: tens(11) },
      ],
      pair(7),
      Array.from({ length: 10 }, (_, index) => ({ index: index + 1, values: tens(100) })),
    ]) {
      counter.calls = 0;
      assert.throws(() => run(axes), /Factorial studies are limited to 100 combinations/);
      assert.equal(counter.calls, 1);
    }

    // A malformed last axis is found before the first combination is evaluated.
    for (const [last, message] of [
      [{ index: 2, values: [] }, /Supply 1–100 replacement values/],
      [{ index: 12, values: [1] }, /one-based argument positions/],
      [{ index: 1, values: [1] }, /Factorial axis indexes must be unique/],
      [{ index: 2, values: [1], extra: 1 }, /unknown field/],
      [{ index: 2, values: [1, null] }, /numbers or argument strings/],
    ]) {
      counter.calls = 0;
      assert.throws(() => run([{ index: 1, values: [0, 1] }, last]), message);
      assert.equal(counter.calls, 1);
    }
  });
});

test('factorial rejects the whole study when any combination is invalid', () => {
  // Only the last of six combinations is invalid.
  assert.throws(
    () =>
      runFactorial('tunnel', 'excavate', {
        args: [2, 3, 4],
        axes: [
          { index: 1, values: [1, 2] },
          { index: 3, values: [4, 5, 1.5] },
        ],
      }),
    /whole number/,
  );
  // Each replacement is valid alone, but one-period deliveries cannot pair with two-period demands.
  const mixed = {
    args: [10, '0', '1'],
    axes: [
      { index: 2, values: ['0', '0,0'] },
      { index: 3, values: ['1', '1,1'] },
    ],
  };
  assert.throws(() => runFactorial('replenish', 'stockout-period', mixed), /equal lengths/);
});
