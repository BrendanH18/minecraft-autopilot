import { randomUUID } from 'node:crypto';
import { assertPlayable, normalizeAction } from './protocol.js';
import { SMELT_BUDGET_MS } from './smelting.js';
import { BUILD_BUDGET_MS } from './building.js';
import { insideWalk, requireTaskAction, taskArea } from './task-area.js';

const COLLECT_RETURN_MS = 60_000;
const COLLECT_MARGIN_MS = 15_000;
const TASK_LOG_MS = 5_000;

// A deposit or withdrawal names the container it used and that container's contents just before the transfer, so a planner can scope verification to it.
function reportContainer(job, container) {
  if (!container) return;
  const { name, x, y, z, before } = container;
  job.container = { name, x, y, z, before: before.map((item) => ({ name: item.name, count: item.count })) };
}

// A build names every cell the server showed its block in, on success and failure alike, so a planner can re-read only
// those cells; inspect_blocks returns what each listed cell holds (name null when it is not loaded).
function reportBuild(job, outcome) {
  if (Array.isArray(outcome?.placed)) job.placed = outcome.placed.map(({ x, y, z }) => ({ x, y, z }));
  if (Array.isArray(outcome?.blocks))
    job.blocks = outcome.blocks.map(({ x, y, z, name, solid }) => ({
      x,
      y,
      z,
      name,
      ...(typeof solid === 'boolean' && { solid }),
    }));
}

/** Shared bridge lifecycle for the server bot and deterministic demo. */
export class Harness {
  constructor(driver, { now = Date.now, leaseMs = 8000, jobTimeoutMs = 180_000 } = {}) {
    this.driver = driver;
    this.now = now;
    this.controlEpoch = randomUUID();
    this.leaseMs = leaseMs;
    this.jobTimeoutMs = jobTimeoutMs;
    this.owner = null;
    this.identity = null;
    this.area = null;
    this.renewedAt = 0;
    this.job = null;
    this.abortController = null;
    this.task = null;
    this.timer = setInterval(() => this.tick(), 250);
    this.timer.unref();
  }

  tick() {
    if (!this.owner) return;
    if (this.now() - this.renewedAt >= this.leaseMs) this.release('Control lease expired.');
    else {
      const state = this.driver.healthState?.() || this.driver.observe();
      if (!state.connected || state.player?.health <= 0) this.release('Disconnected or player died.');
      else if (this.identity !== null && this.driver.identity() !== this.identity)
        this.release('World, player, or dimension changed. Start a new session explicitly.');
      else if (this.area && !insideWalk(this.area, state.player.position)) this.release('Reached the task boundary.');
    }
  }

  observe() {
    this.tick();
    const stopping = Boolean(
      (this.task && this.abortController?.signal.aborted) ||
        (this.driver.operations?.busy && !this.driver.activeAction),
    );
    return {
      protocol: 1,
      controlEpoch: this.controlEpoch,
      ...this.driver.observe(),
      mode: this.owner ? 'agent' : 'manual',
      stopping,
      job: this.job ? { ...this.job } : null,
    };
  }

  requireLease(leaseId) {
    this.tick();
    if (!this.owner || leaseId !== this.owner)
      throw new Error('Control was released or expired. Explicitly start a new session.');
  }

  acquire(leaseId, area = null) {
    this.tick();
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(leaseId))
      throw new Error('leaseId must be a canonical UUID.');
    assertPlayable(this.driver.observe());
    if (this.owner) throw new Error('Another agent owns control. Stop it first.');
    if (this.task || this.driver.isBusy?.())
      throw new Error('Previous activity is still stopping. Wait for it to settle before taking control.');
    this.area = area;
    this.owner = leaseId;
    this.renewedAt = this.now();
    this.identity = this.driver.identity?.() ?? null;
    this.driver.setControlled?.(true, area);
    return { ok: true };
  }

  heartbeat(leaseId) {
    this.requireLease(leaseId);
    this.renewedAt = this.now();
    return { ok: true };
  }

  start(leaseId, action) {
    this.requireLease(leaseId);
    assertPlayable(this.driver.observe());
    if (this.task || this.driver.isBusy?.()) throw new Error('An action is already running or stopping.');
    const parsed = normalizeAction(action);
    if (this.area) requireTaskAction(this.area, parsed);
    const job = { id: randomUUID(), type: parsed.type, status: 'running', message: `Started ${parsed.type}` };
    this.job = job;
    const controller = new AbortController();
    this.abortController = controller;
    // Collection mines until jobTimeoutMs, then drivers allow up to 60 s to return; the margin keeps the job
    // deadline from cutting off a full-length return and its inventory progress report.
    // A furnace takes 10 s for each item, so a smelt gets a budget for every item it was asked for.
    const collectionTimeoutMs =
      this.jobTimeoutMs + (this.area && parsed.type === 'collect' ? TASK_LOG_MS * parsed.count : 0);
    let timeoutMs = this.jobTimeoutMs;
    if (parsed.type === 'wait') timeoutMs = parsed.seconds * 1000 + 5000;
    else if (parsed.type === 'collect') timeoutMs = collectionTimeoutMs + COLLECT_RETURN_MS + COLLECT_MARGIN_MS;
    else if (parsed.type === 'smelt') timeoutMs += parsed.count * SMELT_BUDGET_MS;
    else if (parsed.type === 'build') timeoutMs += parsed.cells.length * BUILD_BUDGET_MS;
    const deadline = setTimeout(() => controller.abort(new Error('Action timed out.')), timeoutMs);
    deadline.unref();
    this.task = Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        this.requireLease(leaseId);
        return this.driver.execute(parsed, {
          signal: controller.signal,
          area: this.area,
          collectionTimeoutMs,
          onProgress: (message) => {
            if (job.status === 'running') job.message = message;
          },
        });
      })
      .then((result) => {
        // A transfer that finishes just after cancel, stop, or expiry still moved items.
        if (!job.container) reportContainer(job, result?.container);
        reportBuild(job, result);
        if (controller.signal.aborted || job.status !== 'running') return;
        job.status = 'completed';
        job.message = result?.message || 'Completed.';
      })
      .catch((error) => {
        // A driver may abort on death, disconnect, or a world change before the periodic tick notices; let the
        // tick release first so these end as cancelled sessions on every backend.
        this.tick();
        if (job.status === 'running') {
          job.status =
            controller.signal.aborted && controller.signal.reason?.message !== 'Action timed out.'
              ? 'cancelled'
              : 'failed';
          job.message = controller.signal.aborted ? controller.signal.reason?.message || error.message : error.message;
        }
        // Cancel, stop, and expiry end the job before the driver settles; items may still have moved.
        if (!job.container) reportContainer(job, error?.container);
        reportBuild(job, error);
        // An interrupted smelt says what reached the inventory and what the furnace keeps. Drivers set `progress`
        // only when an abort ended the action; it follows the reason the job ended, here and nowhere else.
        if (typeof error?.progress === 'string' && error.progress) job.message = `${job.message} ${error.progress}`;
      })
      .finally(() => {
        clearTimeout(deadline);
        if (this.abortController === controller) this.abortController = null;
        this.task = null;
      });
    return { ...job };
  }

  cancel(message = 'Cancelled by agent.') {
    this.abortController?.abort(new Error(message));
    this.driver.cancelActivities?.(message);
    this.driver.stop();
    if (this.job?.status === 'running') {
      this.job.status = 'cancelled';
      this.job.message = message;
    }
    return { ok: true };
  }

  release(message = 'Agent session ended.') {
    this.controlEpoch = randomUUID();
    this.cancel(message);
    this.driver.setControlled?.(false);
    this.area = null;
    this.owner = null;
    this.identity = null;
    return { ok: true };
  }

  request(path, body = {}) {
    switch (path) {
      case '/v1/state':
        return this.observe();
      case '/v1/stop':
        return this.release('Emergency stop requested.');
      case '/v1/cancel':
        this.requireLease(body.leaseId);
        return this.cancel();
      case '/v1/actions':
        return this.start(body.leaseId, body.action);
      case '/v1/control':
        if (body.action === 'acquire_task') {
          if (body.controlEpoch !== this.controlEpoch) throw new Error('Control changed. Preview again.');
          return this.acquire(body.leaseId, taskArea(body.task, this.driver.observe()));
        }
        if (body.action === 'acquire') return this.acquire(body.leaseId);
        if (body.action === 'heartbeat') return this.heartbeat(body.leaseId);
        if (body.action === 'release') {
          this.requireLease(body.leaseId);
          return this.release();
        }
        throw new Error('Unknown control operation.');
      default:
        throw new Error('Unknown API endpoint.');
    }
  }

  async close() {
    clearInterval(this.timer);
    this.release('Bridge is closing.');
    await this.task;
    await this.driver.close?.();
  }
}
