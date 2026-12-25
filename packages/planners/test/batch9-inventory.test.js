import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const groups = [
  'bearing',
  'grid',
  'shape',
  'earthworks',
  'railplan',
  'lightplan',
  'perimeter',
  'packing',
  'production',
  'fuelplan',
  'tradeplan',
  'farmplan',
  'ration',
  'allocation',
  'inventory-series',
  'storage-series',
  'vitals-series',
  'routine-metrics',
  'event-query',
  'snapshot-query',
];

test('batch 9 guides document 25 commands per group', async () => {
  for (const name of groups) {
    const module = await import(`../src/${name}-tools.js`);
    const commands = module[`${name.toUpperCase().replaceAll('-', '_')}_COMMANDS`];
    assert.equal(commands.length, 25, `${name}: inventory length`);
    const guideName = name.endsWith('-series') ? 'INVENTORY-SERIES' : name.toUpperCase();
    const guide = await readFile(new URL(`../docs/${guideName}.md`, import.meta.url), 'utf8');
    for (const [signature] of commands) {
      const command = signature.split(' ')[0];
      assert.ok(guide.includes(command), `${name}: guide contains ${command}`);
    }
  }
});
