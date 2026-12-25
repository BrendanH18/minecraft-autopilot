import test from 'node:test';
import assert from 'node:assert/strict';
import { packingCalculation, registerPackingTools } from '../src/packing-tools.js';
import { testResourceCalculator } from './calculator-suite.js';
const cases = [
  [
    'merge',
    [40, 20, 64],
    {
      count: 60,
      occupied: 1,
      freed: 1,
    },
  ],
  [
    'fragmentation',
    ['20,30,0,10', 64],
    {
      occupied: 3,
      consolidated: 1,
      freed: 2,
    },
  ],
  [
    'split',
    [10, 4],
    {
      pieces: [4, 4, 2],
    },
  ],
  [
    'headroom',
    ['40,60', 64],
    {
      headroom: 28,
    },
  ],
  [
    'fill-partials',
    ['40,60', 30, 64],
    {
      stacks: [64, 64],
      remaining: 2,
      newSlots: 1,
    },
  ],
  [
    'transfer-limit',
    [200, 10, 2, 64],
    {
      accepted: 138,
      remaining: 62,
    },
  ],
  [
    'reserved-capacity',
    [27, 3, 64],
    {
      usableSlots: 24,
      capacity: 1536,
    },
  ],
  [
    'container-loads',
    [150, 2, 64],
    {
      capacity: 128,
      loads: [128, 22],
    },
  ],
  [
    'container-balance',
    [10, 3, 4],
    {
      counts: [4, 3, 3],
      slots: [1, 1, 1],
    },
  ],
  [
    'item-slots',
    ['65,17', '64,16'],
    {
      slots: [2, 2],
      totalSlots: 4,
    },
  ],
  [
    'kit-copies',
    ['20,13', '3,2'],
    {
      copies: 6,
      remaining: [2, 1],
    },
  ],
  [
    'kit-slots',
    ['3,2', 6, '64,16'],
    {
      slots: [1, 1],
      totalSlots: 2,
    },
  ],
  [
    'isolated-kits',
    ['3,2', 6, '64,16'],
    {
      slotsPerKit: 2,
      totalSlots: 12,
    },
  ],
  [
    'repack',
    [65, 64, 16],
    {
      oldSlots: 2,
      newSlots: 5,
      slotChange: 3,
    },
  ],
  [
    'bundle-overhead',
    [10, 4, 2],
    {
      bundles: 3,
      wrappers: 6,
      unusedCapacity: 2,
    },
  ],
  [
    'slot-waste',
    ['65,17', '64,16'],
    {
      unused: [63, 15],
      totalUnused: 78,
    },
  ],
  [
    'compact-order',
    ['10,65', '64,64'],
    {
      order: [
        {
          item: 2,
          slots: 2,
          count: 65,
        },
        {
          item: 1,
          slots: 1,
          count: 10,
        },
      ],
    },
  ],
  [
    'drain',
    ['4,8,3', 10],
    {
      stacks: [0, 2, 3],
      removed: 10,
      unfilled: 0,
    },
  ],
  [
    'swap-space',
    [20, 130, 64],
    {
      freed: 1,
      required: 3,
      extraSlots: 2,
    },
  ],
  [
    'trip-remainder',
    [100, 30, 2],
    {
      moved: 60,
      remaining: 40,
      remainingTrips: 2,
    },
  ],
  [
    'priority-load',
    ['70,50', '64,64', 2],
    {
      loaded: [70, 0],
      remaining: [0, 50],
      freeSlots: 0,
    },
  ],
  [
    'minimum-slot-load',
    ['130,20', '64,64'],
    {
      chosen: {
        item: 2,
        count: 20,
        slots: 1,
      },
    },
  ],
  [
    'reserve-stock',
    [100, 20, 64],
    {
      held: 20,
      movable: 80,
      reserveShortfall: 0,
      separateSlots: 3,
    },
  ],
  [
    'stack-threshold',
    [70, 64],
    {
      removeToFree: 6,
      addToNext: 59,
    },
  ],
  [
    'parallel-carry',
    [2, 3, 64, 800],
    {
      roundCapacity: 384,
      rounds: 3,
      unusedLastRound: 352,
    },
  ],
];
testResourceCalculator('packing', packingCalculation, registerPackingTools, cases);
test('packing boundaries preserve empty loads and reject impossible fragments', () => {
  assert.deepEqual(packingCalculation('split', [0, 64]).pieces, []);
  assert.equal(packingCalculation('stack-threshold', [64, 64]).removeToFree, 64);
  assert.throws(() => packingCalculation('fragmentation', ['65', 64]));
  assert.throws(() => packingCalculation('item-slots', ['1,2', '64']));
  assert.throws(() => packingCalculation('parallel-carry', [1000000, 1000000, 1000000, 1]));
});
