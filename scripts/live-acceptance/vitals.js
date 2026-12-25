import { bridgeItemTotals, parseDataReply, sameTotals } from './nbt-parse.js';

export const serverValue = async (ctx, command) => parseDataReply(await ctx.server.command(command))?.value;

/** Compares the inventory the bridge reports with totals the caller read from the server. */
export const bridgeAgrees = (ctx, state, server) =>
  ctx.check('bridge inventory agrees with the server', sameTotals(bridgeItemTotals(state.inventory), server), {
    bridge: bridgeItemTotals(state.inventory),
    server,
  });

/** Hunger effect until the server's foodLevel is at most `target`, then clear it; returns the level after clearing. */
export async function lowerFood(ctx, plan, target) {
  const food = () => serverValue(ctx, `data get entity ${ctx.bot} foodLevel`);
  await ctx.server.command(plan.hooks.hunger);
  try {
    const deadline = ctx.now() + 60_000;
    for (let level = await food(); !(level <= target); level = await food()) {
      if (ctx.now() >= deadline) throw new Error(`foodLevel did not fall to ${target}: ${level}.`);
      await ctx.sleep(100);
    }
  } finally {
    await ctx.server.command(plan.hooks.sated);
  }
  return food();
}
