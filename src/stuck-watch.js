/**
 * Terrain stuck detection during navigation, independent of Mineflayer. The Fabric mod applies the same policy and
 * words its messages the same way (mod/src/main/java/dev/minecraftagent/StuckWatch.java); test/stuck-watch.test.js
 * checks that the two agree.
 *
 * A trip makes progress when the player gets PROGRESS_BLOCKS from where it last made progress. After STALL_MS without
 * progress while the navigator is working (digging counts as working), or when the navigator gives up before the trip
 * has made any progress, the player gets one escape attempt of at most ESCAPE_MS: face the target and hold jump (in
 * water that swims up), stepping forward only in water or onto safe footing. Progress during the escape resumes the
 * trip; none fails it with "Stuck at X Y Z.". In water, rising alone is not progress during an escape: a navigator may
 * plan no better from the surface of a well than from its bottom, so the escape swims on until the player leaves the
 * water or crosses 2 blocks of it.
 */
export const STALL_MS = 10_000;
export const ESCAPE_MS = 5_000;
export const PROGRESS_BLOCKS = 2;

const block = ({ x, y, z }) => `${Math.floor(x)} ${Math.floor(y)} ${Math.floor(z)}`;
export const stuckMessage = (position) => `Stuck at ${block(position)}.`;
export const escapingMessage = (position) => `Stuck at ${block(position)}; trying to get free.`;
export const returnStuckMessage = (position) => `Could not return to the starting point; stuck at ${block(position)}.`;

/** The failure a stuck trip ends with, so callers that retry or reword other navigation errors can pass it on. */
export class StuckError extends Error {
  constructor(position) {
    super(stuckMessage(position));
    this.name = 'StuckError';
    this.position = { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };
  }
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Verdicts: `moving` (keep navigating), `escape` (stop navigating and start the escape), `escaping` (keep escaping),
 * `free` (the escape made progress; navigate again), `stuck` (fail the trip), `unreachable` (the navigator gave up after
 * the trip made progress: report the navigator's own failure).
 */
export class ProgressWatch {
  /** `timing` shortens the budgets in tests. */
  constructor(now, position, { stallMs = STALL_MS, escapeMs = ESCAPE_MS } = {}) {
    this.stallMs = stallMs;
    this.escapeMs = escapeMs;
    this.anchor = { x: position.x, y: position.y, z: position.z };
    this.since = now;
    this.moved = false;
    this.escapeStarted = null;
  }

  get escaping() {
    return this.escapeStarted !== null;
  }

  /**
   * `busy`: the navigator is not walking right now (digging, planning a stop, paused), so the stall clock rests.
   * `inWater`: during an escape, swimming up is not yet free; the player must leave the water or swim 2 blocks across.
   */
  sample(now, position, busy = false, inWater = false) {
    const across = Math.hypot(position.x - this.anchor.x, position.z - this.anchor.z);
    const free = !this.escaping || !inWater || across >= PROGRESS_BLOCKS;
    if (free && distance(position, this.anchor) >= PROGRESS_BLOCKS) {
      const escaped = this.escaping;
      this.anchor = { x: position.x, y: position.y, z: position.z };
      this.since = now;
      this.moved = true;
      this.escapeStarted = null;
      return escaped ? 'free' : 'moving';
    }
    if (this.escaping) return now - this.escapeStarted >= this.escapeMs ? 'stuck' : 'escaping';
    if (busy) {
      this.since = now;
      return 'moving';
    }
    if (now - this.since < this.stallMs) return 'moving';
    this.startEscape(now, position);
    return 'escape';
  }

  /** The navigator stopped short of the target. Before any progress that is the escape; after progress, not stuck. */
  gaveUp(now, position) {
    if (this.escaping) return this.sample(now, position);
    if (this.moved || distance(position, this.anchor) >= PROGRESS_BLOCKS) return 'unreachable';
    this.startEscape(now, position);
    return 'escape';
  }

  /** Escape progress counts from where the escape starts, so a jump near the old anchor can't free a trapped player. */
  startEscape(now, position) {
    this.escapeStarted = now;
    this.anchor = { x: position.x, y: position.y, z: position.z };
  }
}

/** Yaw (Mineflayer's convention) that faces `to` from `from`, horizontally. */
export const yawToward = (from, to) => Math.atan2(-(to.x - from.x), -(to.z - from.z));

/**
 * Whether stepping forward during an escape is safe: into a wall or step (a block with collision), or onto open air with
 * solid footing below. Never toward a drop, a liquid, or a block whose hazards can't be judged (fire, lava, plants).
 */
export const safeStep = (ahead, below) => ahead === 'solid' || (ahead === 'air' && below === 'solid');
