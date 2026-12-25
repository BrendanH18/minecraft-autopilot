/** A planner adapter that completes every action. Spread it and replace `state` or `execute` for other backends. */
export function fakeAdapter() {
  return {
    state: { connected: true, mode: 'manual', player: { health: 20 }, inventory: [] },
    actions: [],
    acquires: 0,
    releases: 0,
    async observe() {
      return structuredClone(this.state);
    },
    async acquire() {
      this.acquires++;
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

export const raw = (content, extra = {}) =>
  new Response(JSON.stringify({ message: { content }, ...extra }), { status: 200 });
export const reply = (decision, extra) => raw(JSON.stringify(decision), extra);
/** A fetch that answers with each decision (or ready Response) in turn and records the request bodies. */
export const scripted =
  (replies, bodies = []) =>
  async (_url, request) => {
    bodies.push(JSON.parse(request.body));
    const next = replies.shift();
    return next instanceof Response ? next : reply(next);
  };
/** What the model saw: the JSON user message of a request body. */
export const input = (body) => JSON.parse(body.messages[1].content);
/** Like scripted, but records only each request's input. */
export const capture = (decisions, inputs) => async (_url, request) => {
  inputs.push(input(JSON.parse(request.body)));
  return reply(decisions.shift());
};
