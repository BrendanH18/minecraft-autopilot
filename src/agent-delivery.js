import { planTask } from './task-plan.js';
import { sameBlock, taskBatch } from './task-area.js';
import { normalizeAction } from './protocol.js';

const oak = 'minecraft:oak_log';

// A flat schema with only "type" required also admits {"type":"collect"}.
// Ask for complete alternatives. The agent still validates the reply and
// checks current permissions and the live world before dispatching it.
export function deliveryFormat(types, batch, reason) {
  return {
    anyOf: types.map((type) => {
      const properties = { type: { enum: [type] } };
      if (type === 'done') properties.reason = reason;
      if (type === batch?.type) {
        properties[type === 'collect' ? 'block' : 'item'] = { enum: [oak] };
        properties.count = { enum: [batch.count] };
      }
      return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
    }),
  };
}

// The same restricted lease that backs the player's gathering task. A model
// can decline work or go home. It cannot choose another plot, container,
// batch size or retry count. The bridge enforces the batches independently.
export function planDelivery(state, objective, { plot, protect, storage, replaceLostLogs, recovery, allowed }) {
  if (plot === undefined && storage === undefined && replaceLostLogs === undefined && !protect?.length) return;
  const { inventory, deposit, home, ...other } = objective?.check(state).checks ?? {};
  const count = inventory?.requiredAdditional;
  if (
    !plot ||
    !storage ||
    !home ||
    inventory?.item !== oak ||
    deposit?.item !== oak ||
    count !== deposit.requiredAdditional ||
    Object.keys(other).length ||
    recovery
  )
    throw new Error(
      'Use --plot and --storage with matching oak log --verify-collect, --verify-deposit and --verify-home only, without collection recovery.',
    );
  if (!['mineflayer', 'fabric'].includes(state.backend) || !state.controlEpoch || state.mode !== 'manual')
    throw new Error('A bounded delivery requires manual control on a compatible bot or Fabric bridge.');
  if (allowed && ['collect', 'deposit', 'home'].some((type) => !allowed.has(type)))
    throw new Error('A bounded delivery needs collect, deposit and home in --allow-actions.');
  if (
    replaceLostLogs !== undefined &&
    (!Number.isInteger(replaceLostLogs) || replaceLostLogs < 1 || replaceLostLogs > 64)
  )
    throw new Error('Use a replacement amount of 1 to 64 oak logs.');
  const { area } = planTask(`Gather and store ${count} oak logs`, { plot, storage, protect }, state);
  const pair = (amount) => [
    { type: 'collect', block: oak, count: amount },
    { type: 'deposit', item: oak, count: amount },
  ];
  const queue = pair(count);
  if (replaceLostLogs) area.batches.push(...pair(replaceLostLogs).map(taskBatch));
  let delivered = false;
  let replacementQueued = false;

  const missing = (check, collected = 0) => {
    const { inventory, deposit } = check.checks;
    return (
      check.samePlayer &&
      !deposit.error &&
      deposit.containers?.length === 1 &&
      sameBlock(deposit.containers[0], area.storage) &&
      inventory.currentCount === inventory.initialCount + collected &&
      deposit.storedAdditional === count - replaceLostLogs
    );
  };

  return {
    area,
    next(check) {
      const action = queue[0];
      if (!action || !check.samePlayer) return;
      const { inventory, deposit } = check.checks;
      if (deposit.error) return;
      if (action.type === 'collect') {
        if (delivered ? !missing(check) : inventory.currentCount !== inventory.initialCount) return;
      } else if (
        !inventory.met ||
        inventory.currentCount - inventory.initialCount !== action.count ||
        (replacementQueued && !missing(check, action.count))
      )
        return;
      return action;
    },
    verify(check) {
      const { inventory, deposit } = check.checks;
      if (
        check.met &&
        (!delivered ||
          queue[0]?.type === 'deposit' ||
          inventory.currentCount !== inventory.initialCount ||
          deposit.storedAdditional !== count)
      ) {
        check.met = false;
        Object.assign(deposit, { met: false, error: 'Could not confirm the exact delivery and original held stock.' });
      }
      if (
        delivered &&
        !replacementQueued &&
        replaceLostLogs &&
        check.checks.deposit.evidence === 'refreshed' &&
        missing(check)
      ) {
        queue.push(...pair(replaceLostLogs));
        replacementQueued = true;
      }
    },
    matches(decision, check) {
      const action = this.next(check);
      return !!action && taskBatch(normalizeAction(decision)) === taskBatch(action);
    },
    record(decision, result) {
      if (decision.type === 'home') return;
      if (decision.type === 'deposit') {
        if (!sameBlock(result?.container, area.storage)) throw new Error('Could not confirm the selected container.');
        delivered = true;
      }
      queue.shift();
    },
  };
}
