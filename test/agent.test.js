import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, decisionJsonSchema } from '../src/agent.js';
import { join } from 'node:path';
import { Harness } from '../src/harness.js';
import { DemoDriver } from '../src/demo-driver.js';
import { startBridge } from '../src/bridge-server.js';
import { FabricAdapter } from '../src/fabric-adapter.js';
import { testDirectory } from './helpers.js';

function fakeAdapter() {
  return {
    state: { connected: true, mode: 'manual', player: { health: 20 }, inventory: [] },
    actions: [],
    releases: 0,
    async observe() {
      return structuredClone(this.state);
    },
    async acquire() {
      this.state.mode = 'agent';
    },
    async execute(action) {
      this.actions.push(action);
      return { status: 'completed' };
    },
    async release() {
      this.releases++;
      this.state.mode = 'manual';
    },
  };
}
const reply = (decision) =>
  new Response(JSON.stringify({ message: { content: JSON.stringify(decision) } }), { status: 200 });

test('local planner executes structured actions and releases control', async () => {
  const adapter = fakeAdapter();
  const decisions = [{ type: 'eat' }, { type: 'done', reason: 'Observed hunger satisfied.' }];
  const result = await runAgent(adapter, 'Eat food', {
    model: 'test',
    log: () => {},
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'model_finished');
  assert.deepEqual(adapter.actions, [{ type: 'eat' }]);
  assert.equal(adapter.releases, 1);
});

test('manual takeover during slow inference prevents a delayed action', async () => {
  const adapter = fakeAdapter();
  await assert.rejects(
    runAgent(adapter, 'Walk', {
      model: 'test',
      log: () => {},
      fetchImpl: async () => {
        adapter.state.mode = 'manual';
        return reply({ type: 'goto', x: 10, y: 64, z: 0 });
      },
    }),
    /returned to the player/,
  );
  assert.deepEqual(adapter.actions, []);
  assert.equal(adapter.releases, 1);
});

test('invalid model output never executes game actions', async () => {
  const adapter = fakeAdapter();
  await assert.rejects(
    runAgent(adapter, 'Anything', {
      model: 'test',
      log: () => {},
      fetchImpl: async () => reply({ type: 'shell', command: 'bad' }),
    }),
    /invalid action/,
  );
  assert.deepEqual(adapter.actions, []);
  assert.equal(adapter.releases, 1);
});

test("a flat output schema is enforced, and only the chosen action's fields are kept", async () => {
  // The general format also supports runners that ignore top-level alternatives.
  assert.equal(decisionJsonSchema.type, 'object');
  assert.deepEqual(decisionJsonSchema.required, ['type']);
  const adapter = fakeAdapter();
  const decisions = [
    { type: 'eat', x: 1, y: 2, z: 3, reason: 'Hungry.' },
    { type: 'done', reason: 'Ate.', count: 4 },
  ];
  const result = await runAgent(adapter, 'Eat food', {
    model: 'test',
    log() {},
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'model_finished');
  assert.equal(result.reason, 'Ate.');
  assert.deepEqual(adapter.actions, [{ type: 'eat' }]);

  const incomplete = fakeAdapter();
  await assert.rejects(
    runAgent(incomplete, 'Walk', {
      model: 'test',
      log() {},
      fetchImpl: async () => reply({ type: 'goto', x: 1, y: 64, reason: 'No z.' }),
    }),
    /invalid action/,
  );
  assert.deepEqual(incomplete.actions, []);
  assert.equal(incomplete.releases, 1);
});

test("collect and deposit accept each other's item field name", async () => {
  const adapter = fakeAdapter();
  const decisions = [
    { type: 'collect', item: 'oak_log', count: 8 },
    { type: 'deposit', block: 'oak_log' },
    { type: 'done', reason: 'Stored.' },
  ];
  await runAgent(adapter, 'Store logs', { model: 'test', log() {}, fetchImpl: async () => reply(decisions.shift()) });
  assert.deepEqual(adapter.actions, [
    { type: 'collect', block: 'oak_log', count: 8 },
    { type: 'deposit', item: 'oak_log' },
  ]);
});

test('an exact repeat of an action that changed nothing is refused, but waits and effective repeats run', async () => {
  const adapter = verifiableAdapter();
  adapter.execute = async function (action) {
    this.actions.push(action);
    if (action.type === 'collect') this.state.inventory[0].count += action.count;
    if (action.type === 'goto') Object.assign(this.state.player.position, { x: action.x, y: action.y, z: action.z });
    return { status: 'completed' };
  };
  const inputs = [];
  const here = { type: 'goto', x: 0, y: 64, z: 0 };
  const collect = { type: 'collect', block: 'oak_log', count: 1 };
  const wait = { type: 'wait', seconds: 1 };
  const decisions = [here, here, here, collect, collect, wait, wait, { type: 'done', reason: 'Finished.' }];
  const result = await runAgent(adapter, 'Collect and guard', {
    model: 'test',
    log() {},
    fetchImpl: async (_url, request) => {
      inputs.push(JSON.parse(JSON.parse(request.body).messages[1].content));
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'model_finished');
  assert.deepEqual(adapter.actions, [here, collect, collect, wait, wait]);
  assert.match(inputs[2].history[1].rejected, /without changing/);
  assert.match(inputs[3].history[2].rejected, /without changing/, 'stays refused until the model changes action');
  assert.equal(adapter.releases, 1);
});

test('a repeat runs again once hunger or the latest observation has changed', async () => {
  const adapter = verifiableAdapter();
  adapter.state.player.hunger = 20;
  const eat = { type: 'eat' };
  const home = { type: 'home' };
  // Eating at full hunger changes nothing; hunger then drops before the model repeats it.
  const decisions = [eat, eat, home, home, { type: 'done', reason: 'Finished.' }];
  let replies = 0;
  const result = await runAgent(adapter, 'Stay fed at home', {
    model: 'test',
    log() {},
    fetchImpl: async () => {
      replies++;
      if (replies === 2) adapter.state.player.hunger = 19;
      // Knockback during inference moves the player after a no-op home.
      if (replies === 4) adapter.state.player.position.x = 5;
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'model_finished');
  assert.deepEqual(adapter.actions, [eat, eat, home, home]);
});

test('step limits bound the autonomous loop', async () => {
  const adapter = fakeAdapter();
  const result = await runAgent(adapter, 'Guard', {
    model: 'test',
    maxSteps: 2,
    log: () => {},
    fetchImpl: async () => reply({ type: 'wait', seconds: 1 }),
  });
  assert.equal(result.status, 'step_limit');
  assert.equal(adapter.actions.length, 2);
  assert.equal(adapter.releases, 1);
});

function verifiableAdapter() {
  const adapter = fakeAdapter();
  Object.assign(adapter.state.player, {
    uuid: 'test',
    dimension: 'minecraft:overworld',
    position: { x: 0, y: 64, z: 0 },
  });
  adapter.state.home = { x: 0, y: 64, z: 0 };
  adapter.state.inventory = [{ name: 'minecraft:oak_log', count: 10 }];
  return adapter;
}

test('a model claiming success cannot satisfy an unmet inventory quota', async () => {
  const adapter = verifiableAdapter();
  const result = await runAgent(adapter, 'Collect eight logs', {
    model: 'test',
    log() {},
    criteria: { collect: { block: 'oak_log', count: 8 } },
    fetchImpl: async () => reply({ type: 'done', reason: 'Collected everything.' }),
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(result.steps, 3);
  assert.equal(result.verification.checks.inventory.currentCount, 10);
  assert.equal(result.verification.met, false);
  assert.equal(adapter.releases, 1);
});

test('the model sees independent progress and continues after a premature done', async () => {
  const adapter = verifiableAdapter();
  adapter.execute = async function (action) {
    this.actions.push(action);
    if (action.type === 'collect') this.state.inventory[0].count += action.count;
    return { status: 'completed' };
  };
  const decisions = [
    { type: 'done', reason: 'First go to the logs.' },
    { type: 'collect', block: 'oak_log', count: 8 },
    { type: 'done', reason: 'Collected.' },
  ];
  const inputs = [];
  const result = await runAgent(adapter, 'Collect eight logs', {
    model: 'test',
    log() {},
    criteria: { collect: { block: 'oak_log', count: 8 } },
    fetchImpl: async (_url, options) => {
      inputs.push(JSON.parse(JSON.parse(options.body).messages[1].content));
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met');
  assert.equal(result.steps, 3);
  assert.equal(inputs[0].progress.checks.inventory.currentCount, 10);
  assert.equal(inputs[1].progress.met, false);
  assert.ok(inputs[1].history[0].rejected);
  assert.equal(inputs[2].progress.met, true);
  assert.deepEqual(adapter.actions, [{ type: 'collect', block: 'oak_log', count: 8 }]);
  assert.equal(adapter.releases, 1);
});

test('the planner cannot replace a home saved before the task', async () => {
  const adapter = verifiableAdapter();
  const inputs = [];
  const decisions = [{ type: 'set_home' }, { type: 'done', reason: 'Kept the existing home.' }];
  const result = await runAgent(adapter, 'Guard my base', {
    model: 'test',
    log() {},
    fetchImpl: async (_url, request) => {
      inputs.push(JSON.parse(JSON.parse(request.body).messages[1].content));
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'model_finished');
  assert.deepEqual(adapter.actions, []);
  assert.match(inputs[1].history[0].error, /set_home is refused/);
  assert.equal(adapter.releases, 1);

  // Without an existing home, the model may still save one.
  const homeless = fakeAdapter();
  const saves = [{ type: 'set_home' }, { type: 'done', reason: 'Saved.' }];
  await runAgent(homeless, 'Save this spot as home', {
    model: 'test',
    log() {},
    fetchImpl: async () => reply(saves.shift()),
  });
  assert.deepEqual(homeless.actions, [{ type: 'set_home' }]);
});

test('requests set an explicit context size and only override thinking when asked', async () => {
  const bodies = [];
  const fetchImpl = async (_url, request) => {
    bodies.push(JSON.parse(request.body));
    return reply({ type: 'done', reason: 'Nothing to do.' });
  };
  await runAgent(fakeAdapter(), 'Idle', { model: 'test', log() {}, fetchImpl });
  await runAgent(fakeAdapter(), 'Idle', { model: 'test', think: false, log() {}, fetchImpl });
  assert.equal(bodies[0].options.num_ctx, 8192);
  assert.equal('think' in bodies[0], false);
  assert.equal(bodies[1].think, false);
});

test('a slow model decision fails clearly without executing anything', async () => {
  const adapter = fakeAdapter();
  // The interval stands in for the open socket that keeps a real request alive.
  await assert.rejects(
    runAgent(adapter, 'Anything', {
      model: 'test',
      modelTimeout: 0.05,
      log() {},
      fetchImpl: (_url, request) =>
        new Promise((_resolve, reject) => {
          const socket = setInterval(() => {}, 1000);
          request.signal.addEventListener('abort', () => {
            clearInterval(socket);
            reject(request.signal.reason);
          });
        }),
    }),
    /did not answer within 0.05 seconds, so this decision was not executed; earlier actions/,
  );
  assert.deepEqual(adapter.actions, []);
  assert.equal(adapter.releases, 1);
});

test('missing saved home rejects verification before acquiring control', async () => {
  const adapter = verifiableAdapter();
  adapter.state.home = null;
  await assert.rejects(
    runAgent(adapter, 'Return home', { model: 'test', criteria: { returnHome: true } }),
    /Save a home/,
  );
  assert.equal(adapter.state.mode, 'manual');
  assert.equal(adapter.releases, 0);
});

test('step-limit results include independent verification and release control', async () => {
  const adapter = verifiableAdapter();
  const result = await runAgent(adapter, 'Collect eight logs', {
    model: 'test',
    maxSteps: 1,
    log() {},
    criteria: { collect: { block: 'oak_log', count: 8 } },
    fetchImpl: async () => reply({ type: 'eat' }),
  });
  assert.equal(result.status, 'step_limit');
  assert.equal(result.verification.met, false);
  assert.equal(adapter.releases, 1);
});

test('agent verifies additional items and return home through the real simulated bridge', async (t) => {
  const directory = await testDirectory(t, 'verified-agent-');
  const discoveryPath = join(directory, 'bridge.json');
  const driver = new DemoDriver();
  driver.home = { ...driver.player.position };
  driver.player.position.x = 5;
  driver.inventory.push({ name: 'minecraft:oak_log', count: 10, slot: 1 });
  const bridge = await startBridge(new Harness(driver), { discoveryPath });
  const adapter = await FabricAdapter.connect(discoveryPath);
  t.after(async () => {
    await adapter.close();
    await bridge.close();
  });
  const decisions = [
    { type: 'collect', block: 'oak_log', count: 8 },
    { type: 'home' },
    { type: 'done', reason: 'Returned with the logs.' },
  ];
  const result = await runAgent(adapter, 'Collect eight additional logs and return home', {
    model: 'test',
    log() {},
    criteria: { collect: { block: 'oak_log', count: 8 }, returnHome: true },
    fetchImpl: async (_url, options) => {
      const input = JSON.parse(JSON.parse(options.body).messages[1].content);
      assert.equal(input.criteria.collect.initialCount, 10);
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met');
  assert.equal(result.verification.checks.inventory.currentCount, 18);
  assert.equal(result.verification.checks.home.distance, 0);
  assert.equal((await adapter.observe()).mode, 'manual');
});

test('agent verifies a deposit through the real simulated bridge', async (t) => {
  const directory = await testDirectory(t, 'deposit-agent-');
  const discoveryPath = join(directory, 'bridge.json');
  const driver = new DemoDriver();
  driver.chest.items = [{ name: 'minecraft:oak_log', count: 4 }];
  driver.inventory.push({ name: 'minecraft:oak_log', count: 3, slot: 1 });
  const bridge = await startBridge(new Harness(driver), { discoveryPath });
  const adapter = await FabricAdapter.connect(discoveryPath);
  t.after(async () => {
    await adapter.close();
    await bridge.close();
  });
  const decisions = [
    { type: 'collect', block: 'oak_log', count: 5 },
    { type: 'deposit', item: 'oak_log' },
    { type: 'done', reason: 'Stored the logs.' },
  ];
  const result = await runAgent(adapter, 'Store eight logs in the chest', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'criteria_met');
  assert.deepEqual(result.verification.checks.deposit, {
    item: 'minecraft:oak_log',
    storedAdditional: 8,
    requiredAdditional: 8,
    evidence: 'refreshed',
    containers: [{ x: 3, y: 64, z: 3 }],
    met: true,
  });
  assert.deepEqual(driver.chest.items, [{ name: 'minecraft:oak_log', count: 12 }]);
});

test('an already cancelled planner never acquires control', async () => {
  const adapter = fakeAdapter();
  const controller = new AbortController();
  controller.abort(new Error('Stopped by user.'));
  await assert.rejects(runAgent(adapter, 'Anything', { model: 'test', signal: controller.signal }), /Stopped by user/);
  assert.equal(adapter.state.mode, 'manual');
  assert.equal(adapter.releases, 0);
});

test('cancellation during inference cannot return a late model success', async () => {
  const adapter = fakeAdapter();
  const controller = new AbortController();
  await assert.rejects(
    runAgent(adapter, 'Anything', {
      model: 'test',
      signal: controller.signal,
      log() {},
      fetchImpl: async () => {
        controller.abort(new Error('Stopped by user.'));
        return reply({ type: 'done', reason: 'All done.' });
      },
    }),
    /Stopped by user/,
  );
  assert.equal(adapter.releases, 1);
  assert.deepEqual(adapter.actions, []);
});

test('gather-and-store succeeds without retaining a duplicate quota in inventory', async (t) => {
  const directory = await testDirectory(t, 'gather-store-');
  const driver = new DemoDriver();
  const bridge = await startBridge(new Harness(driver), { discoveryPath: join(directory, 'bridge.json') });
  const adapter = await FabricAdapter.connect(join(directory, 'bridge.json'));
  t.after(async () => {
    await adapter.close();
    await bridge.close();
  });
  const decisions = [
    { type: 'collect', block: 'oak_log', count: 8 },
    { type: 'deposit', item: 'oak_log', count: 8 },
    { type: 'done', reason: 'Stored eight new logs.' },
  ];
  const result = await runAgent(adapter, 'Collect and store eight additional logs', {
    model: 'test',
    log() {},
    criteria: { collect: { block: 'oak_log', count: 8 }, deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'criteria_met');
  assert.equal(result.verification.checks.inventory.currentCount, 0);
  assert.equal(result.verification.checks.inventory.storedAdditional, 8);
  assert.equal(result.verification.checks.deposit.evidence, 'refreshed');
});

test('final storage inspection rejects stale success after another player removes items', async () => {
  const adapter = verifiableAdapter();
  adapter.state.containers = [{ x: 1, y: 64, z: 0, items: [{ name: 'minecraft:oak_log', count: 30 }] }];
  let inspections = 0;
  adapter.execute = async function (action) {
    this.actions.push(action);
    if (action.type === 'inspect_storage') {
      inspections++;
      this.state.containers[0].items[0].count = 30;
    } else if (action.type === 'deposit') this.state.containers[0].items[0].count = 38;
    return { status: 'completed' };
  };
  const decisions = [
    { type: 'deposit', item: 'oak_log', count: 8 },
    ...Array.from({ length: 3 }, () => ({ type: 'done', reason: 'Stored.' })),
  ];
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(result.verification.checks.deposit.storedAdditional, 0);
  assert.equal(inspections, 4, 'refresh baseline once and each final claim');
});

test('unreachable final storage cannot report success from its cached contents', async () => {
  const adapter = verifiableAdapter();
  adapter.state.containers = [{ x: 1, y: 64, z: 0, items: [{ name: 'minecraft:oak_log', count: 30 }] }];
  let inspections = 0;
  adapter.execute = async function (action) {
    if (action.type === 'inspect_storage' && ++inspections > 1) throw new Error('Could not open storage.');
    if (action.type === 'deposit') this.state.containers[0].items[0].count = 38;
    return { status: 'completed' };
  };
  const decisions = [
    { type: 'deposit', item: 'oak_log', count: 8 },
    ...Array.from({ length: 3 }, () => ({ type: 'done', reason: 'Stored.' })),
  ];
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(result.verification.checks.deposit.evidence, 'last_observed');
  assert.match(result.verification.checks.deposit.error, /Could not open/);
});

test('deposit baseline is refreshed before the task rather than using pre-task cached contents', async () => {
  const adapter = verifiableAdapter();
  adapter.state.containers = [{ x: 1, y: 64, z: 0, items: [{ name: 'minecraft:oak_log', count: 30 }] }];
  let actualStored = 22;
  adapter.execute = async function (action) {
    if (action.type === 'inspect_storage') this.state.containers[0].items[0].count = actualStored;
    if (action.type === 'deposit') {
      actualStored += 8;
      this.state.containers[0].items[0].count = actualStored;
    }
    return { status: 'completed' };
  };
  const decisions = [
    { type: 'deposit', item: 'oak_log', count: 8 },
    { type: 'done', reason: 'Stored.' },
  ];
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'criteria_met');
  assert.equal(result.verification.checks.deposit.storedAdditional, 8);
});

test('eating during the starting inspection retries before establishing the storage baseline', async () => {
  const adapter = verifiableAdapter();
  adapter.state.containers = [{ x: 1, y: 64, z: 0, items: [{ name: 'minecraft:oak_log', count: 30 }] }];
  let inspections = 0;
  let decisions = 0;
  adapter.execute = async function (action) {
    assert.equal(action.type, 'inspect_storage');
    if (++inspections === 1) {
      assert.equal(decisions, 0);
      this.state.player.hunger = 20;
      throw new Error('Interrupted to eat. Food consumed; replan from fresh state.');
    }
    return { status: 'completed' };
  };
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => {
      decisions++;
      return reply({ type: 'done', reason: 'Unable to store.' });
    },
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(decisions, 3);
  assert.equal(inspections, 5, 'interrupted baseline, retry, and three final inspections');
  assert.equal(adapter.releases, 1);
});

test('takeover during a recoverable starting inspection prevents a retry', async () => {
  const adapter = verifiableAdapter();
  adapter.state.containers = [];
  let inspections = 0;
  adapter.execute = async () => {
    inspections++;
    adapter.state.mode = 'manual';
    throw new Error('Interrupted to eat. Food consumed; replan from fresh state.');
  };
  await assert.rejects(
    runAgent(adapter, 'Store logs', { model: 'test', log() {}, criteria: { deposit: { item: 'oak_log', count: 8 } } }),
    /returned to the player/,
  );
  assert.equal(inspections, 1);
  assert.equal(adapter.releases, 1);
});

test('repeated food interruptions remain bounded by the overall task deadline', async () => {
  const adapter = verifiableAdapter();
  adapter.state.containers = [];
  let inspections = 0;
  adapter.execute = async () => {
    inspections++;
    throw new Error('Interrupted to eat. Food consumed; replan from fresh state.');
  };
  await assert.rejects(
    runAgent(adapter, 'Store logs', {
      model: 'test',
      minutes: 0.001,
      log() {},
      criteria: { deposit: { item: 'oak_log', count: 8 } },
    }),
    /timeout|aborted/i,
  );
  assert.equal(inspections, 1);
  assert.equal(adapter.releases, 1);
});

test('planner rejects missing or oversized task and model text before takeover', async () => {
  for (const [goal, model] of [
    [' ', 'test'],
    [null, 'test'],
    ['a'.repeat(16001), 'test'],
    ['Task', ' '],
    ['Task', 4],
    ['Task', 'a'.repeat(201)],
  ]) {
    const adapter = fakeAdapter();
    await assert.rejects(runAgent(adapter, goal, { model }), /goal|model/);
    assert.equal(adapter.state.mode, 'manual');
  }
});

test('API callers receive the same bounded planner limits as CLI callers', async () => {
  for (const options of [
    { maxSteps: 0 },
    { maxSteps: 1.5 },
    { maxSteps: 1001 },
    { minutes: NaN },
    { minutes: 0 },
    { minutes: 1441 },
    { modelTimeout: Infinity },
    { modelTimeout: -1 },
    { modelTimeout: 3601 },
    { think: 'false' },
  ]) {
    const adapter = fakeAdapter();
    await assert.rejects(runAgent(adapter, 'Task', { model: 'test', ...options }), /steps|boolean/);
    assert.equal(adapter.state.mode, 'manual');
  }
});

test('planner refuses credentials embedded in local Ollama URLs before takeover', async () => {
  const adapter = fakeAdapter();
  await assert.rejects(
    runAgent(adapter, 'Task', { model: 'test', ollamaUrl: 'http://user:secret@localhost:11434' }),
    /must not contain credentials/,
  );
  assert.equal(adapter.state.mode, 'manual');
});

test('local connection failures explain how to restore Ollama and release control', async () => {
  const adapter = fakeAdapter();
  const cause = new TypeError('fetch failed');
  await assert.rejects(
    runAgent(adapter, 'Task', {
      model: 'test',
      fetchImpl: async () => {
        throw cause;
      },
    }),
    (error) => {
      assert.match(error.message, /Start Ollama/);
      assert.equal(error.cause, cause);
      return true;
    },
  );
  assert.equal(adapter.releases, 1);
});

test('empty model action gives a thinking-model recovery hint', async () => {
  for (const content of ['', '   ', undefined]) {
    const adapter = fakeAdapter();
    await assert.rejects(
      runAgent(adapter, 'Task', {
        model: 'test',
        fetchImpl: async () => new Response(JSON.stringify({ message: { content } })),
      }),
      /no action.*--no-thinking/,
    );
    assert.deepEqual(adapter.actions, []);
    assert.equal(adapter.releases, 1);
  }
});

test('oversized model actions are rejected before parsing or execution', async () => {
  const adapter = fakeAdapter();
  await assert.rejects(
    runAgent(adapter, 'Task', {
      model: 'test',
      fetchImpl: async () => new Response(JSON.stringify({ message: { content: `${' '.repeat(65536)}{}` } })),
    }),
    /oversized action/,
  );
  assert.deepEqual(adapter.actions, []);
  assert.equal(adapter.releases, 1);
});

test('planner validates world bounds and item names before dispatching to adapters', async () => {
  for (const action of [
    { type: 'goto', x: 30000000, y: 64, z: 0 },
    { type: 'goto', x: 0, y: -65, z: 0 },
    { type: 'collect', block: 'not an identifier', count: 1 },
    { type: 'deposit', item: '../oak_log' },
  ]) {
    const adapter = fakeAdapter();
    await assert.rejects(
      runAgent(adapter, 'Task', { model: 'test', fetchImpl: async () => reply(action) }),
      /invalid action/,
    );
    assert.deepEqual(adapter.actions, []);
    assert.equal(adapter.releases, 1);
  }
});

test('model can refresh storage only on backends that expose containers', async () => {
  assert.ok(decisionJsonSchema.properties.type.enum.includes('inspect_storage'));
  for (const supported of [true, false]) {
    const adapter = fakeAdapter();
    if (supported) adapter.state.containers = [];
    const inputs = [];
    const decisions = [{ type: 'inspect_storage' }, { type: 'done', reason: 'Checked.' }];
    await runAgent(adapter, 'Inspect storage', {
      model: 'test',
      log() {},
      fetchImpl: async (_url, request) => {
        inputs.push(JSON.parse(JSON.parse(request.body).messages[1].content));
        return reply(decisions.shift());
      },
    });
    assert.deepEqual(adapter.actions, supported ? [{ type: 'inspect_storage' }] : []);
    if (!supported) assert.match(inputs[1].history[0].error, /does not support/);
  }
});

test('terminal failed and cancelled action results count toward the failure stop', async () => {
  for (const status of ['failed', 'cancelled']) {
    const adapter = fakeAdapter();
    adapter.execute = async function (action) {
      this.actions.push(action);
      return { status, message: 'Path blocked.' };
    };
    await assert.rejects(
      runAgent(adapter, 'Task', { model: 'test', log() {}, fetchImpl: async () => reply({ type: 'home' }) }),
      /Three consecutive actions failed/,
    );
    assert.equal(adapter.actions.length, 3);
    assert.equal(adapter.releases, 1);
  }
});

test('namespace aliases cannot bypass repeated ineffective action detection', async () => {
  const adapter = fakeAdapter();
  const decisions = [
    { type: 'collect', block: 'oak_log', count: 1 },
    { type: 'collect', block: 'minecraft:oak_log', count: 1 },
    { type: 'done', reason: 'No progress.' },
  ];
  const inputs = [];
  await runAgent(adapter, 'Task', {
    model: 'test',
    log() {},
    fetchImpl: async (_url, request) => {
      inputs.push(JSON.parse(JSON.parse(request.body).messages[1].content));
      return reply(decisions.shift());
    },
  });
  assert.equal(adapter.actions.length, 1);
  assert.match(inputs[2].history[1].rejected, /without changing/);
});

test('partially cached split storage cannot count old stock as a deposit after baseline inspection', async () => {
  const adapter = verifiableAdapter();
  const logs = (count) => [{ name: 'minecraft:oak_log', count }];
  const source = { id: 'former-double-chest', items: logs(12) };
  adapter.state.containers = [
    { x: 1, y: 64, z: 0, items: logs(4), sources: [source] },
    { x: 2, y: 64, z: 0, items: null, sources: [source] },
  ];
  let inspections = 0;
  adapter.execute = async function (action) {
    assert.equal(action.type, 'inspect_storage');
    inspections++;
    this.state.containers[1].items = logs(8);
    return { status: 'completed' };
  };
  const result = await runAgent(adapter, 'Deposit eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => reply({ type: 'done', reason: 'Claiming the previously unread stock.' }),
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(result.verification.checks.deposit.storedAdditional, 0);
  assert.equal(inspections, 4, 'baseline and three final checks all refresh both known inventories');
});

// A server-bot-like bridge: a chest whose cached contents are stale and an unrelated barrel opened earlier, 100 blocks away.
function scopedStorageAdapter({ backend = 'mineflayer' } = {}) {
  const adapter = verifiableAdapter();
  const logs = (count) => [{ name: 'minecraft:oak_log', count }];
  const record = (name, x, id, items) => ({
    name,
    x,
    y: 64,
    z: 0,
    items,
    sources: [{ id, items }],
    members: [{ x, y: 64, z: 0 }],
  });
  adapter.state.backend = backend;
  adapter.state.containers = [
    record('minecraft:barrel', 100, 'far', logs(50)),
    record('minecraft:chest', 1, 'near', logs(30)),
    record('minecraft:chest', 2, 'spare', logs(3)),
  ];
  adapter.world = { 100: 50, 1: 22, 2: 3 };
  adapter.capacity = { 1: Infinity, 2: Infinity };
  adapter.inspections = [];
  adapter.execute = async function (action) {
    this.actions.push(action);
    const containers = this.state.containers;
    if (action.type === 'inspect_storage') {
      this.inspections.push(action.containers ?? 'all');
      const requested = action.containers
        ? containers.filter((container) => action.containers.some(({ x }) => x === container.x))
        : containers;
      if (requested.some((container) => container.x === 100))
        throw new Error(
          'Storage inspection requires all previously opened containers to be within 16 blocks. Return near storage before finishing.',
        );
      if (this.blocked) throw new Error('The container did not open; something may be blocking its lid.');
      for (const container of requested) container.items = logs(this.world[container.x]);
      return { status: 'completed', message: 'Refreshed.' };
    }
    if (action.type === 'deposit') {
      const x = this.nextChest ?? 1;
      const container = containers.find((candidate) => candidate.x === x);
      const before = logs(this.world[x]);
      const moved = Math.min(action.count, this.capacity[x]);
      this.capacity[x] -= moved;
      this.world[x] += moved;
      this.state.inventory[0].count -= moved;
      container.items = logs(this.world[x]);
      const reported = this.unreported ? {} : { container: { name: container.name, x, y: 64, z: 0, before } };
      if (moved < action.count)
        throw Object.assign(
          new Error(`The chest at ${x} 64 0 is full; deposited ${moved} of ${action.count} oak_log.`),
          reported,
        );
      return { status: 'completed', message: `Deposited ${moved}.`, ...reported };
    }
    return { status: 'completed' };
  };
  return adapter;
}

test('a withdrawal limit caps cumulative requests even when a model ignores the offered actions', async () => {
  const adapter = verifiableAdapter();
  const item = 'minecraft:cobblestone';
  const take = { type: 'withdraw', item, count: 1 };
  const decisions = [
    { ...take, count: 5 },
    { type: 'withdraw', item },
    { ...take, item: 'dirt' },
    { ...take, count: 3 },
    { ...take, count: 2 },
    { ...take, item: 'cobblestone' },
    take,
    { type: 'done', reason: 'Finished.' },
  ];
  adapter.execute = async function (action) {
    this.actions.push(action);
    this.state.inventory.push({ name: item, count: action.count });
    return { status: 'completed' };
  };
  const remaining = [];
  const result = await runAgent(adapter, 'Take four cobblestone', {
    model: 'test',
    log() {},
    withdrawLimit: 4,
    criteria: { withdraw: { item, count: 1 } },
    fetchImpl: async (_url, request) => {
      const { format, messages } = JSON.parse(request.body);
      const { withdrawal } = JSON.parse(messages[1].content);
      remaining.push(withdrawal.remaining);
      assert.equal(format.properties.type.enum.includes('withdraw'), withdrawal.remaining > 0);
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met');
  assert.deepEqual(remaining, [4, 4, 4, 4, 1, 1, 0, 0]);
  assert.deepEqual(
    adapter.actions.map(({ count }) => count),
    [3, 1],
  );
});

test('the craft receipt updates after a partial draw and never credits a claimed craft', async () => {
  const adapter = verifiableAdapter();
  const item = 'minecraft:cobblestone',
    tool = 'minecraft:stone_pickaxe';
  adapter.state.inventory = [
    { name: 'minecraft:stick', count: 2 },
    { name: item, count: 2 },
  ];
  const take = (count) => ({ type: 'withdraw', item, count });
  const craft = { type: 'craft', item: tool, count: 1 };
  const done = { type: 'done', reason: 'I already crafted it.' };
  const decisions = [take(1), take(3), done, craft, done];
  adapter.execute = async function (action) {
    this.actions.push(action);
    if (action.type === 'withdraw') this.state.inventory[1].count += action.count;
    if (action.type === 'craft')
      this.state.inventory = [
        { name: item, count: 3 },
        { name: tool, count: 1 },
      ];
    return { status: 'completed' };
  };
  const turns = [];
  const result = await runAgent(adapter, 'Take four stones and craft a pickaxe', {
    model: 'test',
    log() {},
    withdrawLimit: 4,
    allowActions: 'withdraw,craft',
    criteria: { withdraw: { item, count: 1 }, craft: { item: tool, count: 1 } },
    fetchImpl: async (_url, request) => {
      const { format, messages } = JSON.parse(request.body);
      const { craftReceipt, history, withdrawal } = JSON.parse(messages[1].content);
      const option = (type) => format.anyOf.find((s) => s.properties.type.enum.includes(type));
      assert.equal(!!option('withdraw'), withdrawal.remaining > 0);
      assert.deepEqual(option('craft').required, ['type', 'item', 'count']);
      assert.equal(option('goto'), undefined);
      if (turns.length === 3) assert.equal(history.at(-1).action.reason, undefined);
      assert.equal(craftReceipt.keep, 3);
      turns.push(craftReceipt.nextForCriteria);
      return reply(decisions.shift());
    },
  });
  assert.deepEqual(turns, [take(4), take(3), craft, craft, undefined]);
  assert.equal(result.status, 'criteria_met');
  assert.deepEqual(adapter.actions, [take(1), take(3), craft]);
});

test('a craft suggestion respects missing sticks, the action list and the remaining gross limit', async () => {
  for (const [sticks, withdrawLimit, allowActions] of [
    [0, 4, 'withdraw,craft'],
    [2, 3, 'withdraw,craft'],
    [2, undefined, 'craft'],
  ]) {
    const adapter = verifiableAdapter();
    if (sticks) adapter.state.inventory.push({ name: 'minecraft:stick', count: sticks });
    const result = await runAgent(adapter, 'Make a pickaxe', {
      model: 'test',
      dryRun: true,
      log() {},
      allowActions,
      withdrawLimit,
      criteria: { withdraw: { item: 'cobblestone', count: 1 }, craft: { item: 'stone_pickaxe', count: 1 } },
      showPrompt: true,
    });
    assert.equal(JSON.parse(result.firstMessage.content).craftReceipt.nextForCriteria, undefined);
  }
});

test('an interrupted transfer cannot reopen the withdrawal limit or permit a recovery withdrawal', async () => {
  const adapter = verifiableAdapter();
  const item = 'cobblestone';
  const take = { type: 'withdraw', item, count: 4 };
  const options = { model: 'test', log() {}, withdrawLimit: 4, criteria: { withdraw: { item, count: 1 } } };
  for (const extra of [
    { withdrawLimit: 0 },
    { withdrawLimit: 3.5 },
    { withdrawLimit: 2305 },
    { criteria: {} },
    { criteria: { withdraw: { item, count: 5 } } },
    { ensurePickaxe: true },
    { allowActions: 'craft' },
  ])
    await assert.rejects(runAgent(adapter, 'Take four', { ...options, ...extra }), /withdraw-limit/);
  const decisions = [take, take];
  adapter.execute = async function (action) {
    this.actions.push(action);
    throw new Error('Lost the window after moving some items.');
  };
  const result = await runAgent(adapter, 'Take four', {
    ...options,
    fetchImpl: () => reply(decisions.shift() ?? { type: 'done', reason: 'Stopped.' }),
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.deepEqual(adapter.actions, [take]);
  assert.equal(adapter.releases, 1);
});

function deliveryFixture() {
  const adapter = scopedStorageAdapter();
  adapter.state.controlEpoch = 'original';
  adapter.state.containers[2].oakLogRoom = 64;
  adapter.nextChest = 2;
  const execute = adapter.execute.bind(adapter);
  adapter.acquire = async function (request) {
    this.request = request;
    this.state.mode = 'agent';
  };
  adapter.execute = async function (action, options) {
    assert.equal(options.requireLease, true);
    if (action.type === 'collect') this.state.inventory[0].count += action.count;
    return execute(action);
  };
  const options = {
    model: 'test',
    plot: '-7,64,-1:-4,65,1',
    protect: ['-6,64,0:-6,65,0'],
    storage: '2,64,0',
    replaceLostLogs: 11,
    criteria: {
      collect: { block: 'oak_log', count: 8 },
      deposit: { item: 'oak_log', count: 8 },
      returnHome: true,
    },
    log() {},
  };
  const collect = { type: 'collect', block: 'oak_log', count: 8 };
  const deposit = { type: 'deposit', item: 'oak_log', count: 8 };
  const done = { type: 'done', reason: 'Check the chest.' };
  return { adapter, options, collect, deposit, done };
}

test('an exact batch and a single verified replacement share one restricted lease', async () => {
  const { adapter, options, collect, deposit, done } = deliveryFixture();
  const decisions = [
    { ...collect, count: 4 },
    { ...collect, block: 'birch_log' },
    collect,
    { ...deposit, count: 9 },
    deposit,
    { ...collect, count: 11 }, // Too soon. There is no evidence of loss yet.
    done,
    { ...collect, count: 11 },
    { ...deposit, count: 11 },
    done,
  ];
  const turns = [];
  const result = await runAgent(adapter, 'Replace a lost delivery once', {
    ...options,
    fetchImpl: async (_url, opts) => {
      const { format, messages } = JSON.parse(opts.body);
      turns.push({ format, ...JSON.parse(messages[1].content) });
      if (turns.length === 6) adapter.world[2] = 0;
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met');
  assert.equal(adapter.request.controlEpoch, 'original');
  assert.deepEqual(adapter.request.task.storage, { x: 2, y: 64, z: 0 });
  assert.deepEqual(adapter.request.task.plot.min, { x: -7, y: 64, z: -1 });
  assert.deepEqual(adapter.request.task.protect[0].min, { x: -6, y: 64, z: 0 });
  assert.deepEqual(
    adapter.request.task.batches,
    [8, 11].flatMap((n) => [`collect:minecraft:oak_log:${n}`, `deposit:minecraft:oak_log:${n}`]),
  );
  const option = (step, type) => turns[step].format.anyOf.find((s) => s.properties.type.enum.includes(type));
  assert.deepEqual(option(0, 'collect').required, ['type', 'block', 'count']);
  assert.deepEqual(option(0, 'collect').properties.count.enum, [8]);
  assert.deepEqual(option(0, 'done').required, ['type', 'reason']);
  assert.deepEqual(turns[5].allowedActions, ['done']);
  assert.deepEqual(option(7, 'collect').properties.count.enum, [11]);
  assert.deepEqual(option(8, 'deposit').required, ['type', 'item', 'count']);
  assert.deepEqual(option(8, 'deposit').properties.count.enum, [11]);
  assert.equal(turns[7].gatherReceipt.nextForCriteria.count, 11);
  assert.equal(turns[8].gatherReceipt.nextForCriteria.type, 'deposit');
  assert.equal(adapter.inspections.length, 6);
  assert.deepEqual(result.actionCounts, { collect: 2, deposit: 2 });
  assert.equal(adapter.state.inventory[0].count, 10);
  assert.equal(adapter.world[2], 11);
  assert.equal(adapter.releases, 1);
});

test('premature done attempts belong to the current batch, including after a verified loss', async () => {
  const { adapter, options, collect, deposit, done } = deliveryFixture();
  const decisions = [collect, done, deposit, done, { ...collect, count: 11 }, done, { ...deposit, count: 11 }, done];
  let step = 0;
  const result = await runAgent(adapter, 'Store eight logs and replace eleven once if lost', {
    ...options,
    fetchImpl: async (_url, request) => {
      const { history } = JSON.parse(JSON.parse(request.body).messages[1].content);
      assert.ok(history.every(({ action }) => action?.type !== 'done' || !action.reason));
      if (++step === 4) adapter.world[2] = 0;
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met');
  assert.equal(adapter.world[2], 11);
  const again = deliveryFixture();
  const refused = await runAgent(again.adapter, 'Cannot continue', { ...again.options, fetchImpl: () => reply(done) });
  assert.equal(refused.status, 'criteria_unmet');
  assert.equal(refused.steps, 3);
});

test('no replacement for a partial loss, a second loss, a returned delivery or a missing permission', async () => {
  for (const mode of ['partial', 'repeat', 'returned', 'returned-late', 'unapproved', 'blocked']) {
    const { adapter, options, collect, deposit, done } = deliveryFixture();
    if (mode === 'unapproved') delete options.replaceLostLogs;
    const decisions = [
      collect,
      deposit,
      done,
      { ...collect, count: 11 },
      { ...deposit, count: 11 },
      done,
      { ...collect, count: 11 },
      done,
    ];
    let step = 0;
    const result = await runAgent(adapter, 'Store eight logs', {
      ...options,
      fetchImpl: async () => {
        step++;
        if (step === 3) {
          adapter.world[2] = mode === 'partial' ? 1 : 0;
          adapter.blocked = mode === 'blocked';
        }
        if (mode === 'returned' && step === 4) adapter.world[2] = 11;
        if (mode === 'returned-late' && step === 5) adapter.world[2] = 11;
        if (mode === 'repeat' && step === 6) adapter.world[2] = 0;
        return reply(decisions.shift() ?? done);
      },
    });
    assert.equal(result.status, mode === 'returned' ? 'criteria_met' : 'criteria_unmet', mode);
    assert.equal(result.actionCounts.collect, ['repeat', 'returned-late'].includes(mode) ? 2 : 1, mode);
    assert.equal(result.actionCounts.deposit, mode === 'repeat' ? 2 : 1, mode);
    assert.equal(adapter.releases, 1);
  }
});

test('a storage surplus cannot hide missing starting stock from a bounded delivery', async () => {
  const { adapter, options, collect, deposit, done } = deliveryFixture();
  const decisions = [collect, deposit];
  const result = await runAgent(adapter, 'Keep my original logs', {
    ...options,
    fetchImpl: () => {
      if (decisions.length) return reply(decisions.shift());
      adapter.state.inventory[0].count = 9;
      adapter.world[2] = 12;
      return reply(done);
    },
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(result.verification.met, false);
  assert.match(result.verification.checks.deposit.error, /held stock/);
});

test('an inaccessible, full or unverified chest prevents the first cut and releases control', async () => {
  for (const mode of ['blocked', 'full', 'unverified']) {
    const { adapter, options, collect } = deliveryFixture();
    if (mode === 'blocked') adapter.blocked = true;
    else adapter.state.containers[2].oakLogRoom = mode === 'full' ? 7 : undefined;
    await assert.rejects(
      runAgent(adapter, 'Deliver logs', { ...options, fetchImpl: () => reply(collect) }),
      /open|room/,
    );
    assert.deepEqual(
      adapter.actions.map(({ type }) => type),
      ['inspect_storage'],
    );
    assert.equal(adapter.releases, 1);
  }
});

test('invalid or unsupported delivery restrictions fail before taking control', async () => {
  const { adapter, options } = deliveryFixture();
  for (const extra of [
    { storage: undefined },
    { plot: undefined },
    { replaceLostLogs: 0 },
    { replaceLostLogs: 65 },
    { storeWhenFull: true },
    { allowActions: 'collect,home' },
    { criteria: {} },
    { criteria: { ...options.criteria, minHunger: 12 } },
    { criteria: { ...options.criteria, deposit: { item: 'oak_log', count: 7 } } },
    { plot: '1,64,0:100,64,0' },
    { protect: ['2,64,0:2,64,0'] },
  ])
    await assert.rejects(runAgent(adapter, 'Store eight logs', { ...options, ...extra }));
  delete adapter.state.controlEpoch;
  await assert.rejects(runAgent(adapter, 'Store eight logs', options), /compatible/);
  assert.equal(adapter.request, undefined);
  assert.equal(adapter.actions.length, 0);
});

test('a distant unrelated container opened earlier no longer fails a task-scoped deposit check', async () => {
  const adapter = scopedStorageAdapter();
  const decisions = [
    { type: 'deposit', item: 'oak_log', count: 8 },
    { type: 'done', reason: 'Stored.' },
  ];
  const inputs = [];
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async (_url, request) => {
      inputs.push(JSON.parse(JSON.parse(request.body).messages[1].content));
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met');
  // The stale cached 30 is not a baseline; the chest held 22 when the deposit opened it.
  assert.deepEqual(result.verification.checks.deposit, {
    item: 'minecraft:oak_log',
    storedAdditional: 8,
    requiredAdditional: 8,
    evidence: 'refreshed',
    containers: [{ x: 1, y: 64, z: 0 }],
    met: true,
  });
  assert.deepEqual(
    adapter.inspections,
    [[{ x: 1, y: 64, z: 0 }]],
    'no starting inspection; the final one names only the chest used',
  );
  assert.deepEqual(
    inputs[1].history[0].result.container,
    { name: 'minecraft:chest', x: 1, y: 64, z: 0 },
    'pre-deposit contents stay out of the prompt',
  );
});

test('task-scoped final inspection still rejects stale success after another player removes the deposit', async () => {
  const adapter = scopedStorageAdapter();
  let replies = 0;
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => {
      // During inference the deposited logs are taken; the bot's cached chest still shows 30.
      if (++replies === 2) adapter.world[1] = 22;
      return reply(
        replies === 1 ? { type: 'deposit', item: 'oak_log', count: 8 } : { type: 'done', reason: 'Stored.' },
      );
    },
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(result.verification.checks.deposit.storedAdditional, 0);
  assert.equal(result.verification.checks.deposit.evidence, 'refreshed');
  assert.deepEqual(
    adapter.inspections,
    Array.from({ length: 3 }, () => [{ x: 1, y: 64, z: 0 }]),
  );
});

test('a lost full delivery stops on fresh evidence, while an unfinished first batch can continue', async () => {
  for (const lost of [true, false]) {
    const adapter = scopedStorageAdapter();
    const execute = adapter.execute.bind(adapter);
    adapter.execute = async function (action) {
      if (action.type === 'collect') this.state.inventory[0].count += action.count;
      return execute(action);
    };
    const done = { type: 'done', reason: 'Stored.' };
    const deposit = (count) => ({ type: 'deposit', item: 'oak_log', count });
    const replies = [{ type: 'collect', block: 'oak_log', count: 8 }, deposit(lost ? 8 : 5), done, deposit(3), done];
    const result = await runAgent(adapter, 'Gather and store eight logs', {
      model: 'test',
      criteria: { collect: { block: 'oak_log', count: 8 }, deposit: { item: 'oak_log', count: 8 }, returnHome: true },
      log() {},
      fetchImpl: async () => {
        if (lost && replies.length === 3) adapter.world[1] = 27;
        return reply(replies.shift());
      },
    });
    // Both first inspections see five new logs. Only the first run
    // previously had all eight in the chest.
    assert.equal(result.status, lost ? 'criteria_unmet' : 'criteria_met');
    assert.equal(result.steps, lost ? 3 : 5);
    if (lost) assert.match(result.reason, /Stopped before gathering more/);
    assert.equal(result.verification.checks.deposit.evidence, 'refreshed');
    assert.equal(result.verification.checks.deposit.storedAdditional, lost ? 5 : 8);
    assert.equal(adapter.actions.filter((a) => a.type === 'collect').length, 1);
    assert.equal(adapter.releases, 1);
  }
});

test('a blocked task container fails scoped verification instead of using its cached contents', async () => {
  const adapter = scopedStorageAdapter();
  const decisions = [
    { type: 'deposit', item: 'oak_log', count: 8 },
    ...Array.from({ length: 3 }, () => ({ type: 'done', reason: 'Stored.' })),
  ];
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => {
      if (decisions.length === 3) adapter.blocked = true;
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(result.verification.checks.deposit.evidence, 'last_observed');
  assert.match(result.verification.checks.deposit.error, /did not open/);
});

test('a partial failed deposit stays attributed, and every task container is inspected together', async () => {
  const adapter = scopedStorageAdapter();
  adapter.capacity[1] = 5;
  const decisions = [
    { type: 'deposit', item: 'oak_log', count: 8 },
    { type: 'deposit', item: 'oak_log', count: 3 },
    { type: 'done', reason: 'Stored.' },
  ];
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => {
      if (decisions.length === 2) adapter.nextChest = 2;
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met');
  assert.equal(result.verification.checks.deposit.storedAdditional, 8);
  assert.deepEqual(adapter.inspections, [
    [
      { x: 1, y: 64, z: 0 },
      { x: 2, y: 64, z: 0 },
    ],
  ]);
});

test('a completed deposit that names no container cannot be verified on a scoped backend', async () => {
  const adapter = scopedStorageAdapter();
  adapter.unreported = true;
  const decisions = [
    { type: 'deposit', item: 'oak_log', count: 8 },
    ...Array.from({ length: 3 }, () => ({ type: 'done', reason: 'Stored.' })),
  ];
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.match(result.verification.checks.deposit.error, /did not report which container/);
  assert.deepEqual(adapter.inspections, []);
});

test('Fabric takes the task-scoped path: no starting inspection, and only the deposit container is reopened', async () => {
  const adapter = scopedStorageAdapter({ backend: 'fabric' });
  const decisions = [
    { type: 'deposit', item: 'oak_log', count: 8 },
    { type: 'done', reason: 'Stored.' },
  ];
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  // The distant barrel opened earlier would fail an all-containers inspection; the scoped one never names it.
  assert.equal(result.status, 'criteria_met');
  assert.deepEqual(adapter.inspections, [[{ x: 1, y: 64, z: 0 }]]);
  assert.deepEqual(result.verification.checks.deposit.containers, [{ x: 1, y: 64, z: 0 }]);
  assert.equal(result.verification.checks.deposit.storedAdditional, 8);
});

test('backends without scoped storage keep refreshing every known container, unchanged', async () => {
  const adapter = scopedStorageAdapter({ backend: 'third-party' });
  adapter.state.containers.shift();
  const decisions = [
    { type: 'deposit', item: 'oak_log', count: 8 },
    { type: 'done', reason: 'Stored.' },
  ];
  const result = await runAgent(adapter, 'Store eight logs', {
    model: 'test',
    log() {},
    criteria: { deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'criteria_met');
  assert.deepEqual(adapter.inspections, ['all', 'all']);
  assert.equal('containers' in result.verification.checks.deposit, false);
});

test('a scoped demo bridge rejects unknown and unopened storage and reports its deposit container', async (t) => {
  const directory = await testDirectory(t, 'scoped-demo-');
  const driver = new DemoDriver();
  const bridge = await startBridge(new Harness(driver), { discoveryPath: join(directory, 'bridge.json') });
  const adapter = await FabricAdapter.connect(join(directory, 'bridge.json'));
  t.after(async () => {
    await adapter.close();
    await bridge.close();
  });
  const chest = { x: 3, y: 64, z: 3 };
  await assert.rejects(adapter.execute({ type: 'inspect_storage', containers: [chest] }), /has not been opened/);
  await adapter.execute({ type: 'collect', block: 'oak_log', count: 2 });
  const deposit = await adapter.execute({ type: 'deposit', item: 'oak_log' });
  assert.deepEqual(deposit.container, { name: 'minecraft:chest', ...chest, before: [] });
  await assert.rejects(
    adapter.execute({ type: 'inspect_storage', containers: [{ x: 0, y: 64, z: 0 }] }),
    /no chest or barrel at 0 64 0/,
  );
  assert.equal(
    (await adapter.execute({ type: 'inspect_storage', containers: [chest] })).message,
    'Inspected the requested demo storage.',
  );
  assert.equal((await adapter.execute({ type: 'inspect_storage' })).message, 'Inspected demo storage.');
  // A failed deposit's container reaches the client error, since items may have moved before the failure.
  driver.execute = async () => {
    throw Object.assign(new Error('The chest at 3 64 3 is full; deposited 1 of 2 oak_log.'), {
      container: { name: 'minecraft:chest', ...chest, before: [] },
    });
  };
  await assert.rejects(adapter.execute({ type: 'deposit', item: 'oak_log', count: 1 }), (error) => {
    assert.deepEqual(error.container, { name: 'minecraft:chest', ...chest, before: [] });
    return true;
  });
});

test('the output schema bounds the done reason as the validator does, so a rambling model cannot run past it', async () => {
  // Seen on a CPU qwen3:4b run with --no-thinking: an unbounded reason grew until the 120-second model timeout.
  assert.equal(decisionJsonSchema.properties.reason.maxLength, 1000);
  const finish = (reason) =>
    runAgent(fakeAdapter(), 'Stop', {
      model: 'test',
      log() {},
      fetchImpl: async () => reply({ type: 'done', reason }),
    });
  assert.equal((await finish('x'.repeat(1000))).status, 'model_finished');
  await assert.rejects(finish('x'.repeat(1001)), /invalid action/);
});

test('a stalled gather omits goto for one decision without widening permissions or auto-collecting', async () => {
  const here = { type: 'goto', x: 0, y: 64, z: 0 };
  const elsewhere = { ...here, x: 2 };
  const item = 'minecraft:oak_log';
  for (const direct of [true, false]) {
    const adapter = scopedStorageAdapter();
    const allowActions = direct ? ['goto', 'collect', 'deposit'] : ['goto', 'deposit'];
    const decisions = [here, here, elsewhere, elsewhere];
    const offers = [];
    await runAgent(adapter, 'Collect eight new logs and put them in storage', {
      model: 'test',
      allowActions,
      maxSteps: decisions.length,
      log() {},
      criteria: { collect: { block: item, count: 8 }, deposit: { item, count: 8 } },
      fetchImpl: async (_url, opts) => {
        const { format, messages } = JSON.parse(opts.body);
        const types = format.properties.type.enum;
        assert.deepEqual(JSON.parse(messages[1].content).allowedActions, types);
        offers.push(types);
        // A model ignoring the shorter schema still cannot run the withheld action.
        return reply(decisions.shift());
      },
    });
    const normal = [...allowActions, 'done'];
    assert.deepEqual(offers, [normal, normal, direct ? ['collect', 'deposit', 'done'] : normal, normal]);
    assert.deepEqual(adapter.actions, [here, elsewhere]);
    assert.equal(adapter.releases, 1);
  }
});

test('a model stuck on the same goto gets one retry without it unless observations change', async () => {
  const here = { type: 'goto', x: 0, y: 64, z: 0 };
  for (const pickup of [false, true]) {
    const adapter = scopedStorageAdapter();
    const observe = adapter.observe.bind(adapter);
    let pending = false;
    adapter.observe = async () => {
      const state = await observe();
      // The second goto is ineffective. The player can still pick up an item
      // between the observation used for that refusal and the following turn.
      if (pending) adapter.state.inventory[0].count++;
      pending = false;
      return state;
    };
    const offered = [];
    await runAgent(adapter, 'Collect and store eight logs', {
      model: 'test',
      log() {},
      maxSteps: 5,
      criteria: { collect: { block: 'oak_log', count: 8 }, deposit: { item: 'oak_log', count: 8 } },
      fetchImpl: async (_url, opts) => {
        const { format, messages } = JSON.parse(opts.body);
        offered.push(format.properties.type.enum.includes('goto'));
        if (!pickup && offered.length === 4) {
          const { history } = JSON.parse(messages[1].content);
          assert.match(history.at(-1).rejected, /goto is not allowed for this decision/);
        }
        pending = pickup && offered.length === 2;
        return reply(here);
      },
    });
    assert.deepEqual(offered, [true, true, pickup, true, false]);
    assert.deepEqual(adapter.actions, pickup ? [here, here] : [here]);
  }
});

test('a full inventory can store cobblestone before collecting and delivering eight new logs', async (t) => {
  const directory = await testDirectory(t, 'gather-room-');
  const driver = new DemoDriver({ scenario: 'full' });
  driver.player.hunger = 20;
  assert.equal(driver.inventory.length, 36);
  const path = join(directory, 'bridge.json');
  const bridge = await startBridge(new Harness(driver), { discoveryPath: path });
  t.after(() => bridge.close());
  const adapter = await FabricAdapter.connect(path);
  t.after(() => adapter.close());
  const decisions = [
    { type: 'deposit', item: 'cobblestone', count: 64 },
    { type: 'collect', block: 'oak_log', count: 8 },
    { type: 'deposit', item: 'oak_log', count: 8 },
    { type: 'done', reason: 'Stored both.' },
  ];
  const result = await runAgent(adapter, 'Store one stack of cobblestone, then gather and store eight new logs', {
    model: 'test',
    log() {},
    allowActions: 'collect,deposit',
    criteria: { collect: { block: 'oak_log', count: 8 }, deposit: { item: 'oak_log', count: 8 } },
    fetchImpl: async (_url, opts) => {
      assert.ok(JSON.parse(opts.body).format.properties.type.enum.includes('deposit'));
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met');
  assert.deepEqual(driver.chest.items, [
    { name: 'minecraft:cobblestone', count: 64 },
    { name: 'minecraft:oak_log', count: 8 },
  ]);
  assert.equal((await adapter.observe()).mode, 'manual');
});

test('a matching delivery waits for new stock and checks the amount again after inference', async () => {
  const adapter = scopedStorageAdapter();
  adapter.state.inventory[0].count = 4;
  const original = adapter.execute.bind(adapter);
  adapter.execute = async (action) => {
    if (action.type === 'collect') adapter.state.inventory[0].count += action.count;
    return original(action);
  };
  const item = 'oak_log';
  const four = { type: 'collect', block: item, count: 4 };
  const deposit = { type: 'deposit', item, count: 8 };
  const decisions = [
    four,
    deposit, // Still short by four, despite holding eight.
    four,
    { type: 'deposit', item: 'minecraft:oak_log' }, // Would empty the inventory.
    { ...deposit, count: 9 },
    deposit, // One log disappears during inference.
    { ...four, count: 1 },
    deposit,
    { type: 'done', reason: 'Stored eight new logs.' },
  ];
  const limits = [];
  const result = await runAgent(adapter, 'Gather eight new logs and store them', {
    model: 'test',
    log() {},
    criteria: { collect: { block: item, count: 8 }, deposit: { item, count: 8 } },
    fetchImpl: async (_url, opts) => {
      const { messages } = JSON.parse(opts.body);
      limits.push(JSON.parse(messages[1].content).gatherReceipt.maxDepositNow);
      if (limits.length === 6) adapter.state.inventory[0].count--;
      return reply(decisions.shift());
    },
  });
  assert.deepEqual(limits, [0, 0, 0, 8, 8, 8, 0, 8, 0]);
  assert.equal(result.status, 'criteria_met');
  assert.deepEqual(result.actionCounts, { collect: 3, deposit: 1 });
  assert.equal(adapter.world[1], 30);
  assert.equal(adapter.state.inventory[0].count, 4);
});

test('unequal quotas and explicit overflow recovery still permit mid-collection deposits', async () => {
  for (const [count, storeWhenFull] of [
    [4, false],
    [8, true],
  ]) {
    const { firstMessage } = await runAgent(scopedStorageAdapter(), 'Collect and store logs', {
      model: 'test',
      log() {},
      dryRun: true,
      showPrompt: true,
      allowActions: 'collect,deposit',
      storeWhenFull,
      criteria: { collect: { block: 'oak_log', count: 8 }, deposit: { item: 'oak_log', count } },
    });
    const { allowedActions, gatherReceipt } = JSON.parse(firstMessage.content);
    assert.deepEqual(allowedActions, ['collect', 'deposit', 'done']);
    assert.equal(gatherReceipt.maxDepositNow, undefined);
  }
});

test('gather and store shows the exact remaining work after a partial pickup, transfer and return', async () => {
  const adapter = scopedStorageAdapter();
  const original = adapter.execute.bind(adapter);
  adapter.execute = async (action) => {
    if (action.type === 'collect') adapter.state.inventory[0].count += action.count;
    if (action.type === 'deposit') adapter.state.player.position.x = 4;
    if (action.type === 'home') adapter.state.player.position.x = 0;
    return original(action);
  };
  const item = 'minecraft:oak_log';
  const decisions = [
    { type: 'collect', block: item, count: 3 },
    { type: 'collect', block: item, count: 5 },
    { type: 'deposit', item, count: 8 },
    { type: 'home' },
    { type: 'done', reason: 'Back.' },
  ];
  const receipts = [];
  const result = await runAgent(adapter, 'Gather eight new logs, deposit eight, and return home', {
    model: 'test',
    log() {},
    allowActions: 'collect,deposit,home',
    criteria: { collect: { block: item, count: 8 }, deposit: { item, count: 8 }, returnHome: true },
    fetchImpl: async (_url, opts) => {
      receipts.push(JSON.parse(JSON.parse(opts.body).messages[1].content).gatherReceipt);
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met');
  assert.deepEqual(
    receipts.map((r) => r.gained),
    [0, 3, 8, 8, 8],
  );
  assert.deepEqual(
    receipts.map((r) => r.nextForCriteria),
    [
      { type: 'collect', block: item, count: 8 },
      { type: 'collect', block: item, count: 5 },
      { type: 'deposit', item, count: 8 },
      { type: 'home' },
      undefined,
    ],
  );
  assert.equal(receipts[3].homeRequired, true);
  assert.equal(receipts[4].homeRequired, false);
  assert.equal(adapter.inspections.length, 1);
});

test('gather suggestions respect the action list and never dispatch an action themselves', async () => {
  const adapter = scopedStorageAdapter();
  const state = await runAgent(adapter, 'Preview', {
    model: 'test',
    log() {},
    dryRun: true,
    showPrompt: true,
    allowActions: 'home,deposit',
    criteria: { collect: { block: 'oak_log', count: 8 }, deposit: { item: 'oak_log', count: 8 } },
  });
  const { gatherReceipt } = JSON.parse(state.firstMessage.content);
  assert.equal(gatherReceipt.collectRemaining, 8);
  assert.equal(gatherReceipt.nextForCriteria, undefined);
  assert.deepEqual(adapter.actions, []);
});
