import test from 'node:test';
import assert from 'node:assert/strict';
import { tradeplanCalculation, registerTradeplanTools } from '../src/tradeplan-tools.js';
import { testResourceCalculator } from './calculator-suite.js';
const cases = [
  [
    'buy',
    [17, 4, 3],
    {
      trades: 5,
      cost: 15,
      received: 20,
      surplus: 3,
    },
  ],
  [
    'sell',
    [17, 3, 2],
    {
      trades: 5,
      received: 10,
      remaining: 2,
    },
  ],
  [
    'budget',
    [17, 3, 4],
    {
      trades: 5,
      received: 20,
      unspent: 2,
    },
  ],
  [
    'limited',
    [10, 6, 3, 4],
    {
      trades: 6,
      cost: 18,
      received: 24,
      unfilledTrades: 4,
    },
  ],
  [
    'restocks',
    [30, 10, 8],
    {
      restocks: 3,
      initialTrades: 10,
    },
  ],
  [
    'restock-time',
    [30, 10, 8, 5],
    {
      restocks: 3,
      minutes: 15,
    },
  ],
  [
    'price-change',
    [10, 5, 3],
    {
      oldCost: 50,
      newCost: 30,
      savings: 20,
    },
  ],
  [
    'unit-price',
    [3, 4],
    {
      costPerItem: 0.75,
      itemsPerCurrency: 1.3333333333333333,
    },
  ],
  [
    'compare-offers',
    [10, '3,5', '4,8'],
    {
      offers: [
        {
          offer: 1,
          trades: 3,
          cost: 9,
          surplus: 2,
        },
        {
          offer: 2,
          trades: 2,
          cost: 10,
          surplus: 6,
        },
      ],
    },
  ],
  [
    'round-trip',
    [3, 10, 4, 2],
    {
      secondTrades: 2,
      returned: 4,
      netCurrency: 1,
      intermediateRemainder: 2,
    },
  ],
  [
    'fund-target',
    [17, 3, 4],
    {
      sales: 5,
      inputRequired: 15,
      currency: 20,
      change: 3,
    },
  ],
  [
    'net-currency',
    [5, 4, 3, 3],
    {
      earned: 20,
      spent: 9,
      net: 11,
    },
  ],
  [
    'commission',
    [100, 0.1, 2],
    {
      fee: 12,
      net: 88,
    },
  ],
  [
    'price-ceiling',
    [20, 6],
    {
      maximumPrice: 3,
      unusedAtMaximum: 2,
    },
  ],
  [
    'stock-limit',
    [20, 3, 4, 2],
    {
      trades: 4,
      received: 8,
      unspent: 8,
      limitedBy: 'stock',
    },
  ],
  [
    'parallel-sellers',
    [30, 8, 3],
    {
      roundCapacity: 24,
      rounds: 2,
      sellersNeededNow: 3,
    },
  ],
  [
    'progressive-cost',
    [4, 3, 2],
    {
      cost: 24,
      lastPrice: 9,
    },
  ],
  [
    'progressive-buy',
    [25, 3, 2],
    {
      trades: 4,
      cost: 24,
      unspent: 1,
    },
  ],
  [
    'quota-basket',
    ['10,7', '4,3', '3,2'],
    {
      trades: [3, 3],
      cost: 15,
    },
  ],
  [
    'priority-basket',
    ['10,7', '4,3', '3,2', 12],
    {
      trades: [3, 1],
      received: [12, 3],
      unspent: 1,
    },
  ],
  [
    'reserve-budget',
    [20, 8, 3, 4],
    {
      trades: 4,
      received: 16,
      remaining: 8,
      reserveShortfall: 0,
    },
  ],
  [
    'trade-time',
    [10, 2, 30],
    {
      seconds: 50,
    },
  ],
  [
    'throughput',
    [8, 5, 3],
    {
      itemsPerMinute: 4.8,
    },
  ],
  [
    'change-loss',
    [20, 3],
    {
      wholeTrades: 6,
      remainder: 2,
      fractionUnspent: 0.1,
    },
  ],
  [
    'sell-keep',
    [20, 8, 3, 2],
    {
      trades: 4,
      received: 8,
      retained: 8,
    },
  ],
];
testResourceCalculator('tradeplan', tradeplanCalculation, registerTradeplanTools, cases);
test('tradeplan respects an empty budget and whole progressive prices', () => {
  assert.equal(tradeplanCalculation('progressive-buy', [0, 3, 2]).trades, 0);
  assert.equal(tradeplanCalculation('progressive-buy', [100, 3, 0]).trades, 33);
  assert.equal(tradeplanCalculation('limited', [10, 0, 3, 4]).cost, 0);
  assert.equal(tradeplanCalculation('reserve-budget', [5, 8, 3, 4]).reserveShortfall, 3);
  assert.throws(() => tradeplanCalculation('compare-offers', [10, '3,5', '4,0']));
});
