import test from 'node:test';
import assert from 'node:assert/strict';
import { demoBridge, mcpClient } from './cli-fixture.js';

test('MCP client discovers tools, requires takeover, executes actions, and releases on stop', {
  timeout: 10_000,
}, async (t) => {
  const { discoveryPath } = await demoBridge(t);
  const client = await mcpClient(t, discoveryPath);
  const tools = await client.listTools();
  assert.equal(tools.tools.length, 11);
  const actionTool = tools.tools.find((tool) => tool.name === 'minecraft_action');
  assert.match(actionTool.description, /smelt \(experimental\) makes count .*baked_potato/);
  const actionTypes = actionTool.inputSchema.properties.action.anyOf ?? actionTool.inputSchema.properties.action.oneOf;
  assert.ok(JSON.stringify(actionTypes).includes('"craft"'), 'the action schema offers craft');
  assert.ok(JSON.stringify(actionTypes).includes('"smelt"'), 'the action schema offers smelt');
  const refused = await client.callTool({ name: 'minecraft_action', arguments: { action: { type: 'eat' } } });
  assert.equal(refused.isError, true);
  const takeover = await client.callTool({ name: 'minecraft_take_control', arguments: {} });
  assert.notEqual(takeover.isError, true);
  const action = await client.callTool({
    name: 'minecraft_action',
    arguments: { action: { type: 'collect', block: 'oak_log', count: 3 } },
  });
  assert.equal(JSON.parse(action.content[0].text).status, 'completed');
  await client.callTool({ name: 'minecraft_stop', arguments: {} });
  const state = await client.callTool({ name: 'minecraft_observe', arguments: {} });
  assert.equal(JSON.parse(state.content[0].text).mode, 'manual');
});
