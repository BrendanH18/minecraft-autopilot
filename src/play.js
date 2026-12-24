import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { parseReserve, planTask } from './task-plan.js';
import { requireSafeStart, runTask } from './tasks.js';

const coord = ({ x, y, z }) => `${x},${y},${z}`;
const item = (name) => name.replace(/^minecraft:/, '').replaceAll('_', ' ');
const box = (b) => `${coord(b.min)} to ${coord(b.max)}`;
const truncate = (s, n = 180) => String(s).slice(0, n);
const taskEndpoint = '/v1/tasks';
function corners(a, b) {
  if (!a && !b) return;
  if (!a || !b) throw new Error('Enter both corners. For one block, use the same coordinates twice.');
  return `${a}:${b}`;
}
export function readDraft(draft) {
  const {
    goal,
    plotStart,
    plotEnd,
    protectStart,
    protectEnd,
    storage,
    station,
    radius,
    at,
    minutes = '',
    keep = '',
  } = draft;
  const exclude = corners(protectStart, protectEnd);
  if (radius && (!/^\d+$/.test(radius) || Number(radius) < 6 || Number(radius) > 64))
    throw new Error('Enter a radius from 6 to 64 using digits only, or leave it blank for 24.');
  if (
    typeof minutes !== 'string' ||
    (minutes && (!/^\d{1,3}$/.test(minutes) || Number(minutes) < 1 || Number(minutes) > 120))
  )
    throw new Error('Use 1 to 120 whole minutes, or leave the time limit blank.');
  if (typeof keep !== 'string' || keep.length > 160)
    throw new Error('Enter up to 160 characters of reserves, like oak_log:4,coal:1.');
  const entries = keep ? keep.split(',').map((entry) => entry.trim()) : [];
  const names = new Set();
  for (const entry of entries) {
    const { name } = parseReserve(entry);
    if (names.has(name)) throw new Error(`Enter only one reserve for ${item(name)}.`);
    names.add(name);
  }
  return {
    goal,
    options: {
      plot: corners(plotStart, plotEnd),
      protect: exclude ? [exclude] : [],
      storage,
      station,
      at,
      radius: radius ? Number(radius) : 24,
      keep: entries,
      minutes: minutes ? Number(minutes) : undefined,
    },
  };
}

export function planLines(plan) {
  const { area, minutes, steps } = plan;
  const rows = [`Home ${coord(area.home)}  /  Radius ${area.radius}  /  Limit ${minutes} min`];
  if (area.storage) rows.push(`One chest or barrel at ${coord(area.storage)}`);
  if (area.plot) rows.push(`Harvest only oak in ${box(area.plot)}. Check for buildings.`);
  if (area.station) rows.push(`Workstation at ${coord(area.station)}`);
  const reserved = Object.entries(plan.reserve).map(([name, count]) => `${count} ${item(name)}`);
  if (reserved.length) rows.push(`Keep at least ${reserved.join(', ')} in inventory.`);
  if (area.build)
    rows.push(`Build from ${coord(area.build[0])} east and south. Leave a 2×2 interior and an open doorway.`);
  for (const p of area.protect) rows.push(`No edits in ${box(p)}. Walking is possible.`);
  for (const [i, { title, cost, action }] of steps.entries()) {
    rows.push(`${i + 1}. ${title}`);
    if (cost?.length)
      rows.push(
        `   Uses ${cost.map((s, index) => `${action.type === 'smelt' && index === 1 ? 'up to ' : ''}${s.count} ${item(s.name)}`).join(' + ')}`,
      );
  }
  if (plan.intent.kind === 'guard') rows.push('Stay under cover and eat as needed. No combat. Stay nearby.');
  if (plan.intent.kind === 'tools') rows.push('Only missing tools are crafted. Damaged tools count as held.');
  rows.push('Storage and site checks run after Start. Food and tool durability may be used.');
  return rows;
}

function reportLines(report) {
  const rows = [];
  const describe = (stacks) => stacks.map((s) => `${s.delta > 0 ? '+' : ''}${s.delta} ${item(s.name)}`).join(', ');
  if (report.inventoryChanges?.length) rows.push(`Inventory  ${describe(report.inventoryChanges)}`);
  const extras = report.checks?.materials?.extraPickups;
  if (extras) rows.push(`Extra pickups  ${describe(extras)}`);
  if (report.storageChanges?.length) rows.push(`Storage  ${describe(report.storageChanges)}`);
  if (report.lastObservedStorageChanges?.length)
    rows.push(`Last storage read  ${describe(report.lastObservedStorageChanges)}`);
  if (report.lastJob?.message) rows.push(report.lastJob.message);
  if (report.remaining?.length) rows.push('Remaining work', ...report.remaining);
  if (report.notice) rows.push(report.notice);
  rows.push(`${report.completed.length}/${report.plan.steps.length} steps   ·   ${report.elapsedSeconds}s`);
  return rows.slice(0, 24).map((line) => truncate(line, 180));
}

// The helper can submit a preview. Only the player in this Fabric session can issue a matching start ticket.
export async function play(adapter, { signal, log = () => {} } = {}) {
  const send = (body) => adapter.request(taskEndpoint, body, signal);
  let cached;
  let pollFailures = 0;
  while (!signal?.aborted) {
    // Polling only reads the current ticket. Never retry a start, a job or its report.
    let polled;
    try {
      polled = await send({ action: 'poll' });
      pollFailures = 0;
    } catch (error) {
      if (signal?.aborted || ++pollFailures >= 3) throw error;
      log('Could not reach the task panel. Retrying.');
      await delay(350, undefined, { signal });
      continue;
    }
    const { request, ticket, draft } = polled;
    if (!request) {
      await delay(350, undefined, { signal });
      continue;
    }
    let result;
    try {
      if (request === 'preview') {
        cached = null;
        const { goal, options } = readDraft(draft);
        const state = await adapter.observe();
        if (!state.taskScreen || state.mode !== 'manual') throw new Error('Return to the task screen to review.');
        // The panel intentionally blocks all control requests while open. Planning only needs an observation.
        const plan = planTask(goal, options, { ...state, paused: false });
        requireSafeStart(state);
        await send({
          action: 'preview',
          ticket,
          area: plan.area,
          minutes: plan.minutes,
          reserve: plan.reserve,
          lines: planLines(plan),
        });
        cached = { goal, options, plan, ticket, draft };
        continue;
      }
      if (request !== 'run' || !cached || cached.ticket !== ticket || !isDeepStrictEqual(cached.draft, draft))
        throw new Error('Helper restarted, draft changed or plan expired. Preview again.');
      const { goal, options, plan } = cached;
      cached = null;
      let pending;
      const progress = (status) => {
        log(status);
        if (!pending)
          pending = send({ action: 'progress', ticket, status: truncate(status) })
            .catch(() => {})
            .finally(() => {
              pending = null;
            });
      };
      const report = await runTask(adapter, goal, options, { signal, approved: plan, ticket, progress });
      await pending;
      const status =
        report.status === 'verified' ? 'Verified. You have control.' : truncate(report.reason ?? 'Task stopped.');
      result = { status, lines: reportLines(report) };
    } catch (error) {
      if (signal?.aborted) throw error;
      result = { status: truncate(error.message), lines: ['Check the request and preview again.'] };
    }
    log(result.status);
    // A closed panel or a new world invalidates even an in-flight reply.
    try {
      await send({ action: 'report', ticket, ...result });
    } catch (error) {
      if (!/expired task ticket|no task report expected/i.test(error.message)) throw error;
    }
  }
}
