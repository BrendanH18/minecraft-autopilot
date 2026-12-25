import { command, demand, sum, same, sequence, compensatedAdder } from './offline-kit.js';
import { wholeCeil, wholeFloor, budgetFits, difference, differenceFits } from './resource-rounding.js';
const sorted = (xs) => [...xs].sort((a, b) => a - b);
const unique = (xs) => [...new Set(xs)];
const avg = (xs) => sum(xs) / xs.length;
const pairs = (xs) => xs.slice(1).map((x, i) => [xs[i], x]);
const length = (p) => sum(pairs(p).map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1])));
function union(rows) {
  const out = [];
  for (const [a, b] of [...rows].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    if (out.length && budgetFits(a, out.at(-1)[1])) out.at(-1)[1] = Math.max(out.at(-1)[1], b);
    else out.push([a, b]);
  }
  return out;
}
const measure = (rows) => sum(rows.map(([a, b]) => b - a));
const gaps = (rows) => pairs(union(rows)).map(([a, b]) => [a[1], b[0]]);
function clip(rows, lo, hi) {
  demand(lo <= hi, 'Lower bound exceeds upper bound.');
  return union(rows)
    .filter(([a, b]) => b >= lo && a <= hi)
    .map(([a, b]) => [Math.max(a, lo), Math.min(b, hi)]);
}
function exclude(rows, lo, hi) {
  demand(lo <= hi);
  if (lo === hi) return union(rows);
  return union(rows).flatMap(([a, b]) =>
    b <= lo || a >= hi ? [[a, b]] : [...(a <= lo ? [[a, lo]] : []), ...(b >= hi ? [[hi, b]] : [])],
  );
}
function quantile(rows, f) {
  const u = union(rows);
  const total = measure(u);
  let left = total * f;
  for (const [a, b] of u) {
    if (differenceFits(left, b - a, total, a, b)) return a + Math.min(left, b - a);
    left -= b - a;
  }
  return u.at(-1)[1];
}
function schedule(ds) {
  const add = compensatedAdder();
  let t = 0;
  return ds.map((d, index) => {
    const start = t;
    t = add(d);
    return { index, start, end: t, duration: d };
  });
}
function graph(n, edges) {
  demand(n <= 1000, 'At most 1000 nodes.');
  demand(
    edges.every((e) => e.every((v) => Number.isInteger(v) && v >= 0 && v < n)),
    'Edges must reference node indexes.',
  );
  const adj = sequence(n, () => []),
    rev = sequence(n, () => []);
  for (const [a, b] of edges)
    if (!adj[a].includes(b)) {
      adj[a].push(b);
      rev[b].push(a);
    }
  const indegree = rev.map((v) => v.length),
    queue = sequence(n, (i) => i).filter((i) => !indegree[i]),
    order = [];
  for (let k = 0; k < queue.length; k++) {
    const a = queue[k];
    order.push(a);
    for (const b of adj[a]) if (--indegree[b] === 0) queue.push(b);
  }
  return { adj, rev, order, dag: order.length === n };
}
function walk(adj, start) {
  demand(Number.isInteger(start) && start >= 0 && start < adj.length, 'Invalid node.');
  const seen = new Set([start]),
    q = [start];
  for (let k = 0; k < q.length; k++)
    for (const b of adj[q[k]])
      if (!seen.has(b)) {
        seen.add(b);
        q.push(b);
      }
  return sorted([...seen]);
}
function levels(g) {
  demand(g.dag, 'Requires an acyclic dependency graph.');
  const out = g.adj.map(() => 0);
  for (const a of g.order) for (const b of g.adj[a]) out[b] = Math.max(out[b], out[a] + 1);
  return out;
}
function pathSample(p, d) {
  demand(p.length >= 2, 'Need at least two points.');
  const total = length(p);
  demand(total > 0, 'Path must have positive length.');
  d = Math.max(0, Math.min(d, total));
  for (const [a, b] of pairs(p)) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > 0 && d <= l) return a.map((v, i) => v + ((b[i] - v) * d) / l);
    d -= l;
  }
  return p.at(-1);
}
function nearest(p, x, z) {
  const scale = Math.max(...p.flat().map(Math.abs), Math.abs(x), Math.abs(z));
  return p
    .map((v, index) => ({ index, distance: Math.hypot(v[0] - x, v[1] - z) }))
    .sort((a, b) => difference(a.distance + scale, b.distance + scale) || a.index - b.index);
}
const within = (v, w, r) => differenceFits(Math.hypot(v[0] - w[0], v[1] - w[1]), r, ...v, ...w);
function segments(p) {
  return pairs(p).map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]));
}
function profile(v, spacing) {
  return pairs(v).map(([a, b]) => (b - a) / spacing);
}
function cyclePhase(period, time) {
  const cycles = time / period;
  return wholeFloor(cycles) === wholeCeil(cycles) ? 0 : ((time % period) + period) % period;
}
function patrolTime(length, speed, rest, laps) {
  return laps * (length / speed + rest);
}
const onGraph = (name, description, run) =>
  command(`${name} <nodes> <edges>`, ['s', 'edges'], description, (n, e) => run(graph(n, e)));
const tile = (name, description, run) =>
  command(`${name} <width> <height> <tile-width> <tile-height>`, ['p', 'p', 'p', 'p'], description, run);
const afterDelay = (name, description, run) =>
  command(`${name} <budget> <speed> <delay>`, ['q', 'p', 'q'], description, run);

export const COORDINATION_GROUPS = [
  {
    name: 'interval-set',
    note: 'Offline continuous interval unions for work windows or route spans. Touching intervals merge; endpoints have zero length. Quantiles use covered length, not elapsed span.',
    commands: [
      command('merge <intervals>', ['intervals'], 'Merge overlapping or touching intervals.', (r) => union(r)),
      command('runs <intervals>', ['intervals'], 'Count disjoint covered runs.', (r) => union(r).length),
      command('covered <intervals>', ['intervals'], 'Measure the union without double counting.', (r) =>
        measure(union(r)),
      ),
      command('bounds <intervals>', ['intervals'], 'Find first start and last end.', (r) => {
        const u = union(r);
        return [u[0][0], u.at(-1)[1]];
      }),
      command('span <intervals>', ['intervals'], 'Measure elapsed span including gaps.', (r) => {
        const u = union(r);
        return u.at(-1)[1] - u[0][0];
      }),
      command('density <intervals>', ['intervals'], 'Fraction of nonzero span covered.', (r) => {
        const u = union(r),
          s = u.at(-1)[1] - u[0][0];
        demand(s > 0);
        return measure(u) / s;
      }),
      command('gaps <intervals>', ['intervals'], 'List internal uncovered spans.', (r) => gaps(r)),
      command('idle <intervals>', ['intervals'], 'Sum internal gap lengths.', (r) => measure(gaps(r))),
      command('longest-gap <intervals>', ['intervals'], 'Find the largest internal gap length, zero if none.', (r) =>
        Math.max(0, ...gaps(r).map(([a, b]) => b - a)),
      ),
      command('longest-run <intervals>', ['intervals'], 'Find longest covered run.', (r) =>
        Math.max(...union(r).map(([a, b]) => b - a)),
      ),
      command('shortest-run <intervals>', ['intervals'], 'Find shortest covered run including zero-length runs.', (r) =>
        Math.min(...union(r).map(([a, b]) => b - a)),
      ),
      command('starts <intervals>', ['intervals'], 'Report starts of merged runs.', (r) => union(r).map(([a]) => a)),
      command('ends <intervals>', ['intervals'], 'Report ends of merged runs.', (r) => union(r).map(([, b]) => b)),
      command('midpoints <intervals>', ['intervals'], 'Report midpoints of merged runs.', (r) =>
        union(r).map(([a, b]) => (a + b) / 2),
      ),
      command('lengths <intervals>', ['intervals'], 'Report lengths of merged runs.', (r) =>
        union(r).map(([a, b]) => b - a),
      ),
      command('contains <intervals> <point>', ['intervals', 'n'], 'Test closed endpoint membership.', (r, p) =>
        r.some(([a, b]) => a <= p && p <= b),
      ),
      command(
        'clip <intervals> <low> <high>',
        ['intervals', 'n', 'n'],
        'Intersect with a closed query window.',
        (r, a, b) => clip(r, a, b),
      ),
      command(
        'exclude <intervals> <low> <high>',
        ['intervals', 'n', 'n'],
        'Remove query window interior; resulting boundaries remain closed.',
        (r, a, b) => exclude(r, a, b),
      ),
      command('shift <intervals> <offset>', ['intervals', 'n'], 'Translate all merged runs.', (r, o) =>
        union(r).map((v) => v.map((x) => x + o)),
      ),
      command('expand <intervals> <margin>', ['intervals', 'q'], 'Grow each run then merge.', (r, m) =>
        union(r.map(([a, b]) => [a - m, b + m])),
      ),
      command('shrink <intervals> <margin>', ['intervals', 'q'], 'Erode merged runs and drop inverted runs.', (r, m) =>
        union(r)
          .filter(([a, b]) => differenceFits(2 * m, b - a, a, b))
          .map(([a, b]) => [a + m, Math.max(a + m, b - m)]),
      ),
      command(
        'complement <intervals> <low> <high>',
        ['intervals', 'n', 'n'],
        'Find uncovered query lengths; boundaries are shared.',
        (r, a, b) => {
          demand(a <= b);
          const c = clip(r, a, b);
          let t = a;
          const out = [];
          for (const [s, e] of c) {
            if (s > t) out.push([t, s]);
            t = Math.max(t, e);
          }
          if (t < b) out.push([t, b]);
          return out;
        },
      ),
      command(
        'overlap <intervals> <low> <high>',
        ['intervals', 'n', 'n'],
        'Measure union overlap with a window.',
        (r, a, b) => measure(clip(r, a, b)),
      ),
      command('distance <intervals> <point>', ['intervals', 'n'], 'Measure nearest distance to covered set.', (r, p) =>
        Math.min(...r.map(([a, b]) => Math.max(a - p, 0, p - b))),
      ),
      command(
        'quantile <intervals> <fraction>',
        ['intervals', 'r'],
        'Locate a fraction of total covered length.',
        (r, f) => quantile(r, f),
      ),
    ],
  },
  {
    name: 'shiftplan',
    note: 'Offline sequential work durations in consistent time units; no travel or resource contention is inferred. Zero durations are allowed. Indexes are zero-based.',
    commands: [
      command('schedule <durations>', ['L'], 'Produce sequential start/end records.', (v) => schedule(v)),
      command('starts <durations>', ['L'], 'Report start times.', (v) => schedule(v).map((x) => x.start)),
      command('finishes <durations>', ['L'], 'Report completion times.', (v) => schedule(v).map((x) => x.end)),
      command('total <durations>', ['L'], 'Sum serial work duration.', (v) => sum(v)),
      command('completion-mean <durations>', ['L'], 'Mean job completion time.', (v) =>
        avg(schedule(v).map((x) => x.end)),
      ),
      command('waiting-total <durations>', ['L'], 'Sum waiting time before jobs start.', (v) =>
        sum(schedule(v).map((x) => x.start)),
      ),
      command('shortest-first <durations>', ['L'], 'Order job indexes by duration ascending.', (v) =>
        v.map((_, i) => i).sort((a, b) => v[a] - v[b] || a - b),
      ),
      command('longest-first <durations>', ['L'], 'Order job indexes by duration descending.', (v) =>
        v.map((_, i) => i).sort((a, b) => v[b] - v[a] || a - b),
      ),
      command(
        'deadline-slack <durations> <deadline>',
        ['L', 'q'],
        'Report slack after all jobs.',
        (v, d) => d - sum(v),
      ),
      command(
        'completed-at <durations> <time>',
        ['L', 'q'],
        'Count jobs whose completion is at or before time.',
        (v, t) => schedule(v).filter((x) => budgetFits(x.end, t)).length,
      ),
      command(
        'active-at <durations> <time>',
        ['L', 'q'],
        'Find active positive-duration job at time or null.',
        (v, t) => schedule(v).find((x) => budgetFits(x.start, t) && !budgetFits(x.end, t))?.index ?? null,
      ),
      command('remaining-at <durations> <time>', ['L', 'q'], 'Report remaining serial work.', (v, t) =>
        Math.max(0, difference(sum(v), t)),
      ),
      command('progress <durations> <time>', ['L', 'q'], 'Fraction of total nonzero work elapsed, clamped.', (v, t) => {
        demand(sum(v) > 0);
        return Math.min(1, t / sum(v));
      }),
      command('offset <durations> <start>', ['L', 'n'], 'Shift schedule to a supplied origin.', (v, t) =>
        schedule(v).map((x) => ({ ...x, start: x.start + t, end: x.end + t })),
      ),
      command(
        'breaks <durations> <break-duration>',
        ['L', 'q'],
        'Insert breaks between jobs, never after last.',
        (v, b) => sum(v) + (v.length - 1) * b,
      ),
      command(
        'setup <durations> <setup-duration>',
        ['L', 'q'],
        'Include setup before every listed job.',
        (v, s) => sum(v) + v.length * s,
      ),
      command('repeat <durations> <cycles>', ['L', 'c'], 'Budget repeated full cycles.', (v, n) => sum(v) * n),
      command(
        'fit-cycles <durations> <budget>',
        ['L', 'q'],
        'Count complete nonzero cycles fitting a budget.',
        (v, b) => {
          demand(sum(v) > 0);
          return wholeFloor(b / sum(v));
        },
      ),
      command('scale <durations> <factor>', ['L', 'q'], 'Scale durations by a deterministic factor.', (v, f) =>
        v.map((d) => d * f),
      ),
      command('overheads <durations> <overheads>', ['L', 'L'], 'Add separate overhead per job.', (v, o) => {
        same(v, o);
        return v.map((d, i) => d + o[i]);
      }),
      command('lateness <durations> <deadlines>', ['L', 'L'], 'Compute signed lateness per job.', (v, d) => {
        same(v, d);
        return schedule(v).map((x, i) => x.end - d[i]);
      }),
      command('tardiness <durations> <deadlines>', ['L', 'L'], 'Sum positive lateness.', (v, d) => {
        same(v, d);
        return sum(schedule(v).map((x, i) => Math.max(0, difference(x.end, d[i]))));
      }),
      command(
        'weighted-completion <durations> <weights>',
        ['L', 'L'],
        'Sum completion times times job importance weights.',
        (v, w) => {
          same(v, w);
          return sum(schedule(v).map((x, i) => x.end * w[i]));
        },
      ),
      command(
        'parallel-lower-bound <durations> <workers>',
        ['L', 's'],
        'Work/span lower bound ignoring job divisibility.',
        (v, n) => Math.max(Math.max(...v), sum(v) / n),
      ),
      command(
        'greedy-workers <durations> <workers>',
        ['L', 's'],
        'Assign each ordered job to earliest-free worker.',
        (v, n) => {
          const loads = sequence(n, () => 0),
            jobs = [];
          for (const d of v) {
            const earliest = Math.min(...loads),
              w = loads.findIndex((load) => budgetFits(load, earliest));
            jobs.push({ worker: w, start: loads[w], end: loads[w] + d });
            loads[w] += d;
          }
          return { jobs, makespan: Math.max(...loads) };
        },
      ),
    ],
  },
  {
    name: 'dependency',
    note: 'Offline directed task graphs. Edges are JSON [prerequisite,dependent] index pairs; node count includes isolated nodes. Duplicate edges count once; no actions execute.',
    commands: [
      onGraph('order', 'Return stable topological order; reject cycles.', (g) => {
        demand(g.dag);
        return g.order;
      }),
      onGraph('acyclic', 'Test directed acyclicity.', (g) => g.dag),
      onGraph('roots', 'List nodes with no prerequisites.', (g) => g.rev.flatMap((v, i) => (v.length ? [] : [i]))),
      onGraph('leaves', 'List nodes with no dependents.', (g) => g.adj.flatMap((v, i) => (v.length ? [] : [i]))),
      onGraph('indegree', 'Count direct prerequisites per node.', (g) => g.rev.map((v) => v.length)),
      onGraph('outdegree', 'Count direct dependents per node.', (g) => g.adj.map((v) => v.length)),
      onGraph('levels', 'Longest prerequisite-chain depth per node.', (g) => levels(g)),
      onGraph('layers', 'Group nodes by prerequisite-chain depth.', (g) => {
        const l = levels(g);
        return sequence(Math.max(...l) + 1, (k) => l.flatMap((v, i) => (v === k ? [i] : [])));
      }),
      onGraph('depth', 'Find longest chain length in edges.', (g) => Math.max(...levels(g))),
      onGraph('width', 'Find largest earliest-start layer; not maximum antichain.', (g) => {
        const l = levels(g);
        return Math.max(...l.map((x) => l.filter((y) => y === x).length));
      }),
      onGraph('edges', 'Count distinct edges.', (g) => sum(g.adj.map((v) => v.length))),
      onGraph('isolated', 'List nodes without incident edges.', (g) =>
        g.adj.flatMap((v, i) => (!v.length && !g.rev[i].length ? [i] : [])),
      ),
      onGraph('adjacency', 'Report direct forward adjacency.', (g) => g.adj),
      onGraph('reverse', 'Report direct reverse adjacency.', (g) => g.rev),
      onGraph('reachable-pairs', 'Count ordered reachable distinct-node pairs.', (g) =>
        sum(g.adj.map((_, i) => walk(g.adj, i).length - 1)),
      ),
      onGraph('closure', 'Report transitive reachable dependents.', (g) =>
        g.adj.map((_, i) => walk(g.adj, i).filter((j) => j !== i)),
      ),
      onGraph('redundant', 'Find edges implied by other prerequisite paths.', (g) => {
        demand(g.dag);
        return g.adj.flatMap((v, i) =>
          v.flatMap((j) => (v.some((k) => k !== j && walk(g.adj, k).includes(j)) ? [[i, j]] : [])),
        );
      }),
      onGraph('critical-nodes', 'List nodes on some longest unit-time chain.', (g) => {
        const l = levels(g),
          r = levels({ ...g, adj: g.rev, order: [...g.order].reverse() });
        const d = Math.max(...l);
        return l.flatMap((v, i) => (v + r[i] === d ? [i] : []));
      }),
      onGraph(
        'unit-makespan',
        'Earliest finish with unit tasks and unlimited workers.',
        (g) => Math.max(...levels(g)) + 1,
      ),
      onGraph('unit-slack', 'Unit-time schedule slack per node.', (g) => {
        const l = levels(g),
          r = levels({ ...g, adj: g.rev, order: [...g.order].reverse() }),
          d = Math.max(...l);
        return l.map((v, i) => d - v - r[i]);
      }),
      command(
        'descendants <nodes> <edges> <node>',
        ['s', 'edges', 'c'],
        'List transitive dependents excluding the selected node.',
        (n, e, k) => walk(graph(n, e).adj, k).filter((i) => i !== k),
      ),
      command(
        'ancestors <nodes> <edges> <node>',
        ['s', 'edges', 'c'],
        'List transitive prerequisites excluding the selected node.',
        (n, e, k) => walk(graph(n, e).rev, k).filter((i) => i !== k),
      ),
      command(
        'ready-after <nodes> <edges> <completed>',
        ['s', 'edges', 'indexes'],
        'List unfinished nodes whose prerequisites are completed.',
        (n, e, c) => {
          const g = graph(n, e);
          demand(c.every((i) => i < n));
          return g.rev.flatMap((v, i) => (!c.includes(i) && v.every((j) => c.includes(j)) ? [i] : []));
        },
      ),
      command(
        'blocked-by <nodes> <edges> <node>',
        ['s', 'edges', 'c'],
        'Report selected node and all nodes depending on it.',
        (n, e, k) => walk(graph(n, e).adj, k),
      ),
      command(
        'path-counts <nodes> <edges> <source>',
        ['s', 'edges', 'c'],
        'Count directed paths from a source including its empty path.',
        (n, e, k) => {
          const g = graph(n, e);
          demand(g.dag && k < n);
          const v = sequence(n, () => 0);
          v[k] = 1;
          for (const i of g.order) for (const j of g.adj[i]) v[j] += v[i];
          return v;
        },
      ),
    ],
  },
  {
    name: 'pathplan',
    note: 'Offline ordered X/Z polyline measurements; repeated vertices allowed, but nonzero length is required for distance sampling. No terrain, navigation, or dimension inference.',
    commands: [
      command('segments <points>', ['points2'], 'Measure each consecutive leg.', (p) => segments(p)),
      command('chainage <points>', ['points2'], 'Cumulative distance at each vertex.', (p) => {
        let s = 0;
        return [0, ...segments(p).map((v) => (s += v))];
      }),
      command('length <points>', ['points2'], 'Total ordered path distance.', (p) => length(p)),
      command('chord <points>', ['points2'], 'Direct endpoint distance.', (p) =>
        Math.hypot(...p[0].map((v, i) => p.at(-1)[i] - v)),
      ),
      command(
        'detour <points>',
        ['points2'],
        'Extra path distance above endpoint chord.',
        (p) => length(p) - Math.hypot(...p[0].map((v, i) => p.at(-1)[i] - v)),
      ),
      command('efficiency <points>', ['points2'], 'Chord distance divided by nonzero path length.', (p) => {
        demand(length(p) > 0);
        return Math.hypot(...p[0].map((v, i) => p.at(-1)[i] - v)) / length(p);
      }),
      command('longest-leg <points>', ['points2'], 'Maximum consecutive leg length.', (p) =>
        Math.max(0, ...segments(p)),
      ),
      command('shortest-leg <points>', ['points2'], 'Minimum consecutive leg length including zero.', (p) => {
        demand(p.length > 1);
        return Math.min(...segments(p));
      }),
      command('mean-leg <points>', ['points2'], 'Arithmetic mean leg length.', (p) => {
        demand(p.length > 1);
        return avg(segments(p));
      }),
      command('duplicates <points>', ['points2'], 'Indexes of consecutive repeated vertices.', (p) =>
        pairs(p).flatMap(([a, b], i) => (a.every((v, k) => v === b[k]) ? [i + 1] : [])),
      ),
      command('reverse <points>', ['points2'], 'Reverse ordered visit sequence.', (p) => [...p].reverse()),
      command('close <points>', ['points2'], 'Append the starting point to make a closed route.', (p) => {
        demand(p.length < 1000);
        return [...p, p[0]];
      }),
      command('midpoint <points>', ['points2'], 'Sample at half total chainage.', (p) => pathSample(p, length(p) / 2)),
      command('leg-shares <points>', ['points2'], 'Fraction of path distance in each leg.', (p) => {
        demand(length(p) > 0);
        return segments(p).map((d) => d / length(p));
      }),
      command('centers <points>', ['points2'], 'Midpoints of each leg.', (p) =>
        pairs(p).map(([a, b]) => a.map((v, i) => (v + b[i]) / 2)),
      ),
      command('headings <points>', ['points2'], 'Planar headings from positive X in degrees; zero legs unknown.', (p) =>
        pairs(p).map(([a, b]) =>
          a.every((v, i) => v === b[i]) ? null : (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI,
        ),
      ),
      command('sample <points> <distance>', ['points2', 'q'], 'Sample a clamped distance along the route.', (p, d) =>
        pathSample(p, d),
      ),
      command(
        'resample <points> <count>',
        ['points2', 's'],
        'Return equally spaced chainage samples including endpoints.',
        (p, n) => {
          demand(n >= 2);
          return sequence(n, (i) => pathSample(p, (length(p) * i) / (n - 1)));
        },
      ),
      command(
        'trim-start <points> <distance>',
        ['points2', 'q'],
        'Move starting point forward and preserve later original vertices.',
        (p, d) => {
          demand(length(p) > 0);
          const out = [pathSample(p, d)];
          let s = 0;
          for (let i = 1; i < p.length; i++) {
            s += segments(p)[i - 1];
            if (!budgetFits(s, d)) out.push(p[i]);
          }
          return out;
        },
      ),
      command(
        'travel-time <points> <speed>',
        ['points2', 'p'],
        'Budget motion time at supplied constant speed.',
        (p, s) => length(p) / s,
      ),
      command('leg-times <points> <speeds>', ['points2', 'P'], 'Budget each leg at its own constant speed.', (p, s) => {
        const d = segments(p);
        same(d, s);
        return d.map((v, i) => v / s[i]);
      }),
      command('translate <points> <dx> <dz>', ['points2', 'n', 'n'], 'Shift every route vertex.', (p, x, z) =>
        p.map(([a, b]) => [a + x, b + z]),
      ),
      command(
        'crossings-x <points> <x>',
        ['points2', 'n'],
        'List segment indexes straddling an X line; endpoint on line included.',
        (p, x) => pairs(p).flatMap(([a, b], i) => (Math.min(a[0], b[0]) <= x && Math.max(a[0], b[0]) >= x ? [i] : [])),
      ),
      command(
        'stops-budget <points> <speed> <per-vertex>',
        ['points2', 'p', 'q'],
        'Add dwell at every listed waypoint to motion time.',
        (p, s, t) => length(p) / s + p.length * t,
      ),
      command(
        'simplify-collinear <points>',
        ['points2'],
        'Remove exact collinear interior vertices only when direction is preserved.',
        (p) => {
          p = p.filter((v, i) => i === 0 || v.some((x, k) => x !== p[i - 1][k]));
          return p.filter((v, i) => {
            if (i === 0 || i === p.length - 1) return true;
            const a = p[i - 1],
              b = p[i + 1],
              u = [v[0] - a[0], v[1] - a[1]],
              w = [b[0] - v[0], b[1] - v[1]];
            return u[0] * w[1] !== u[1] * w[0] || u[0] * w[0] + u[1] * w[1] < 0;
          });
        },
      ),
    ],
  },
  {
    name: 'pointcloud',
    note: 'Offline unordered supplied X/Z observations. Duplicate points retain weight unless deduplicating. Neighbors are straight-line distances; absent observations imply nothing about the world.',
    commands: [
      command('count <points>', ['points2'], 'Count observations including duplicates.', (p) => p.length),
      command('unique <points>', ['points2'], 'Preserve first occurrence of each coordinate.', (p) =>
        p.filter((v, i) => p.findIndex((w) => w[0] === v[0] && w[1] === v[1]) === i),
      ),
      command('centroid <points>', ['points2'], 'Find equally weighted coordinate mean.', (p) => [
        avg(p.map((v) => v[0])),
        avg(p.map((v) => v[1])),
      ]),
      command('bounds <points>', ['points2'], 'Find axis-aligned lower and upper bounds.', (p) => [
        [Math.min(...p.map((v) => v[0])), Math.min(...p.map((v) => v[1]))],
        [Math.max(...p.map((v) => v[0])), Math.max(...p.map((v) => v[1]))],
      ]),
      command('extent <points>', ['points2'], 'Measure X and Z range.', (p) => [
        Math.max(...p.map((v) => v[0])) - Math.min(...p.map((v) => v[0])),
        Math.max(...p.map((v) => v[1])) - Math.min(...p.map((v) => v[1])),
      ]),
      command(
        'box-area <points>',
        ['points2'],
        'Measure bounding rectangle area, zero when degenerate.',
        (p) =>
          (Math.max(...p.map((v) => v[0])) - Math.min(...p.map((v) => v[0]))) *
          (Math.max(...p.map((v) => v[1])) - Math.min(...p.map((v) => v[1]))),
      ),
      command('median-center <points>', ['points2'], 'Coordinatewise median center.', (p) =>
        [0, 1].map((k) => {
          const s = sorted(p.map((v) => v[k]));
          return (s[wholeFloor((s.length - 1) / 2)] + s[wholeFloor(s.length / 2)]) / 2;
        }),
      ),
      command('variance <points>', ['points2'], 'Population coordinate variances.', (p) =>
        [0, 1].map((k) => {
          const m = avg(p.map((v) => v[k]));
          return avg(p.map((v) => (v[k] - m) ** 2));
        }),
      ),
      command('covariance <points>', ['points2'], 'Population covariance between coordinates.', (p) => {
        const x = avg(p.map((v) => v[0])),
          z = avg(p.map((v) => v[1]));
        return avg(p.map((v) => (v[0] - x) * (v[1] - z)));
      }),
      command('rms-origin <points>', ['points2'], 'Root mean square radial distance from origin.', (p) =>
        Math.sqrt(avg(p.map(([x, z]) => x * x + z * z))),
      ),
      command('radii <points>', ['points2'], 'Distances to coordinate centroid.', (p) => {
        const x = avg(p.map((v) => v[0])),
          z = avg(p.map((v) => v[1]));
        return p.map((v) => Math.hypot(v[0] - x, v[1] - z));
      }),
      command('medoid <points>', ['points2'], 'Index minimizing summed distances to observations.', (p) => {
        let best = 0,
          cost = Infinity;
        for (let i = 0; i < p.length; i++) {
          const s = sum(p.map((v) => Math.hypot(v[0] - p[i][0], v[1] - p[i][1])));
          if (s < cost) {
            cost = s;
            best = i;
          }
        }
        return best;
      }),
      command('sort-x <points>', ['points2'], 'Sort coordinates lexicographically by X then Z.', (p) =>
        [...p].sort((a, b) => a[0] - b[0] || a[1] - b[1]),
      ),
      command('sort-z <points>', ['points2'], 'Sort coordinates lexicographically by Z then X.', (p) =>
        [...p].sort((a, b) => a[1] - b[1] || a[0] - b[0]),
      ),
      command('quadrants <points>', ['points2'], 'Count half-open origin quadrants, axes in positive halves.', (p) => [
        p.filter(([x, z]) => x >= 0 && z >= 0).length,
        p.filter(([x, z]) => x < 0 && z >= 0).length,
        p.filter(([x, z]) => x < 0 && z < 0).length,
        p.filter(([x, z]) => x >= 0 && z < 0).length,
      ]),
      command(
        'nearest <points> <x> <z>',
        ['points2', 'n', 'n'],
        'Nearest observation index and distance.',
        (p, x, z) => nearest(p, x, z)[0],
      ),
      command(
        'farthest <points> <x> <z>',
        ['points2', 'n', 'n'],
        'Farthest observation index and distance, latest index wins ties.',
        (p, x, z) => nearest(p, x, z).at(-1),
      ),
      command(
        'within <points> <x> <z> <radius>',
        ['points2', 'n', 'n', 'q'],
        'Indexes within closed query radius sorted by distance.',
        (p, x, z, r) =>
          nearest(p, x, z)
            .filter((v) => within(p[v.index], [x, z], r))
            .map((v) => v.index),
      ),
      command(
        'outside <points> <x> <z> <radius>',
        ['points2', 'n', 'n', 'q'],
        'Indexes strictly beyond query radius sorted by distance.',
        (p, x, z, r) =>
          nearest(p, x, z)
            .filter((v) => !within(p[v.index], [x, z], r))
            .map((v) => v.index),
      ),
      command(
        'k-nearest <points> <x> <z> <count>',
        ['points2', 'n', 'n', 's'],
        'Up to count nearest observations.',
        (p, x, z, k) => nearest(p, x, z).slice(0, k),
      ),
      command(
        'radius-counts <points> <radius>',
        ['points2', 'q'],
        'Neighbor counts per observation excluding itself.',
        (p, r) => p.map((v, i) => p.filter((w, j) => j !== i && within(v, w, r)).length),
      ),
      command(
        'isolated <points> <radius>',
        ['points2', 'q'],
        'Indexes with no other observation inside radius.',
        (p, r) => p.flatMap((v, i) => (p.some((w, j) => j !== i && within(v, w, r)) ? [] : [i])),
      ),
      command(
        'clip-box <points> <xmin> <zmin> <xmax> <zmax>',
        ['points2', 'n', 'n', 'n', 'n'],
        'Keep observations inside closed valid rectangle.',
        (p, a, b, c, d) => {
          demand(a <= c && b <= d);
          return p.filter(([x, z]) => x >= a && x <= c && z >= b && z <= d);
        },
      ),
      command('snap <points> <step>', ['points2', 'p'], 'Round each coordinate to nearest grid multiple.', (p, s) =>
        p.map((v) => v.map((x) => Math.round(x / s) * s)),
      ),
      command(
        'occupancy <points> <cell-size>',
        ['points2', 'p'],
        'Count observations per floored grid cell in first-seen order.',
        (p, s) => {
          const m = new Map();
          for (const [x, z] of p) {
            const key = [wholeFloor(x / s), wholeFloor(z / s)].join(',');
            m.set(key, (m.get(key) ?? 0) + 1);
          }
          return [...m].map(([cell, count]) => ({ cell: cell.split(',').map(Number), count }));
        },
      ),
    ],
  },
  {
    name: 'index-set',
    note: 'Offline set algebra for numeric task or waypoint indexes. Inputs are nonnegative whole-number CSV lists; results discard duplicates. Sorted outputs use increasing index order.',
    commands: [
      command('union <first> <second>', ['C', 'C'], 'All indexes in either set.', (a, b) =>
        sorted(unique([...a, ...b])),
      ),
      command('intersection <first> <second>', ['C', 'C'], 'Indexes appearing in both sets.', (a, b) =>
        sorted(unique(a).filter((v) => b.includes(v))),
      ),
      command('difference <first> <second>', ['C', 'C'], 'Indexes in first set only.', (a, b) =>
        sorted(unique(a).filter((v) => !b.includes(v))),
      ),
      command('reverse-difference <first> <second>', ['C', 'C'], 'Indexes in second set only.', (a, b) =>
        sorted(unique(b).filter((v) => !a.includes(v))),
      ),
      command('symmetric <first> <second>', ['C', 'C'], 'Indexes in exactly one set.', (a, b) =>
        sorted(unique([...a, ...b]).filter((v) => a.includes(v) !== b.includes(v))),
      ),
      command('subset <first> <second>', ['C', 'C'], 'Test first set inclusion in second.', (a, b) =>
        unique(a).every((v) => b.includes(v)),
      ),
      command('superset <first> <second>', ['C', 'C'], 'Test second set inclusion in first.', (a, b) =>
        unique(b).every((v) => a.includes(v)),
      ),
      command(
        'equal <first> <second>',
        ['C', 'C'],
        'Test set equality ignoring duplicates.',
        (a, b) => unique(a).length === unique(b).length && a.every((v) => b.includes(v)),
      ),
      command(
        'disjoint <first> <second>',
        ['C', 'C'],
        'Test whether intersection is empty.',
        (a, b) => !a.some((v) => b.includes(v)),
      ),
      command(
        'jaccard <first> <second>',
        ['C', 'C'],
        'Intersection size divided by union size.',
        (a, b) => unique(a).filter((v) => b.includes(v)).length / unique([...a, ...b]).length,
      ),
      command(
        'dice <first> <second>',
        ['C', 'C'],
        'Twice overlap divided by total set sizes.',
        (a, b) => (2 * unique(a).filter((v) => b.includes(v)).length) / (unique(a).length + unique(b).length),
      ),
      command(
        'overlap <first> <second>',
        ['C', 'C'],
        'Intersection over smaller set size.',
        (a, b) => unique(a).filter((v) => b.includes(v)).length / Math.min(unique(a).length, unique(b).length),
      ),
      command(
        'coverage-first <first> <second>',
        ['C', 'C'],
        'Fraction of first indexes present in second.',
        (a, b) => unique(a).filter((v) => b.includes(v)).length / unique(a).length,
      ),
      command(
        'coverage-second <first> <second>',
        ['C', 'C'],
        'Fraction of second indexes present in first.',
        (a, b) => unique(b).filter((v) => a.includes(v)).length / unique(b).length,
      ),
      command(
        'union-count <first> <second>',
        ['C', 'C'],
        'Count distinct combined indexes.',
        (a, b) => unique([...a, ...b]).length,
      ),
      command(
        'intersection-count <first> <second>',
        ['C', 'C'],
        'Count shared distinct indexes.',
        (a, b) => unique(a).filter((v) => b.includes(v)).length,
      ),
      command(
        'edit-count <first> <second>',
        ['C', 'C'],
        'Number of membership toggles between sets.',
        (a, b) => unique([...a, ...b]).filter((v) => a.includes(v) !== b.includes(v)).length,
      ),
      command(
        'retain-order <first> <second>',
        ['C', 'C'],
        'Intersect while retaining first input encounter order.',
        (a, b) => unique(a).filter((v) => b.includes(v)),
      ),
      command(
        'append-new <first> <second>',
        ['C', 'C'],
        'Append new second-set indexes after first encounter order.',
        (a, b) => [...unique(a), ...unique(b).filter((v) => !a.includes(v))],
      ),
      command(
        'membership <first> <second>',
        ['C', 'C'],
        'Report membership flags in combined encounter order.',
        (a, b) => unique([...a, ...b]).map((index) => ({ index, first: a.includes(index), second: b.includes(index) })),
      ),
      command(
        'complement <indexes> <size>',
        ['C', 's'],
        'Missing indexes in range zero through size minus one.',
        (a, n) => {
          demand(a.every((v) => v < n));
          return sequence(n, (i) => i).filter((i) => !a.includes(i));
        },
      ),
      command('runs <indexes>', ['C'], 'Group consecutive indexes into inclusive ranges.', (a) => {
        const out = [];
        for (const v of sorted(unique(a))) {
          if (out.length && v === out.at(-1)[1] + 1) out.at(-1)[1] = v;
          else out.push([v, v]);
        }
        return out;
      }),
      command('duplicates <indexes>', ['C'], 'List indexes repeated at least once.', (a) =>
        sorted(unique(a).filter((v) => a.filter((w) => w === v).length > 1)),
      ),
      command('shift <indexes> <offset>', ['C', 'i'], 'Translate indexes; reject negative results.', (a, o) => {
        const r = sorted(unique(a)).map((v) => v + o);
        demand(r.every((v) => v >= 0));
        return r;
      }),
      command('mask <indexes> <size>', ['C', 's'], 'Boolean membership mask of supplied bounded size.', (a, n) => {
        demand(a.every((v) => v < n));
        return sequence(n, (i) => a.includes(i));
      }),
    ],
  },
  {
    name: 'tiling',
    note: 'Offline rectangular panel layout with caller-supplied continuous widths and heights. Tile counts include partial edge tiles; cut reuse and material mechanics are excluded.',
    commands: [
      tile('columns', 'Columns needed including a partial edge column.', (w, _h, x) => wholeCeil(w / x)),
      tile('rows', 'Rows needed including a partial edge row.', (_w, h, _x, z) => wholeCeil(h / z)),
      tile(
        'tiles',
        'Total whole tiles to purchase without cut reuse.',
        (w, h, x, z) => wholeCeil(w / x) * wholeCeil(h / z),
      ),
      tile('full-tiles', 'Count uncut interior tiles.', (w, h, x, z) => wholeFloor(w / x) * wholeFloor(h / z)),
      tile(
        'partial-tiles',
        'Count tiles requiring any edge cut.',
        (w, h, x, z) => wholeCeil(w / x) * wholeCeil(h / z) - wholeFloor(w / x) * wholeFloor(h / z),
      ),
      tile('area', 'Target covered area.', (w, h) => w * h),
      tile(
        'purchased-area',
        'Area of all purchased whole tiles.',
        (w, h, x, z) => wholeCeil(w / x) * wholeCeil(h / z) * x * z,
      ),
      tile('waste-area', 'Discard area when cuts cannot be reused.', (w, h, x, z) =>
        difference(wholeCeil(w / x) * wholeCeil(h / z) * x * z, w * h),
      ),
      tile(
        'waste-fraction',
        'Discard area divided by purchased area.',
        (w, h, x, z) => 1 - (w * h) / (wholeCeil(w / x) * wholeCeil(h / z) * x * z),
      ),
      tile('edge-width', 'Remainder width; zero when exactly divisible.', (w, _h, x) =>
        Math.max(0, difference(w, wholeFloor(w / x) * x)),
      ),
      tile('edge-height', 'Remainder height; zero when exactly divisible.', (_w, h, _x, z) =>
        Math.max(0, difference(h, wholeFloor(h / z) * z)),
      ),
      tile('horizontal-seams', 'Length of interior row seams.', (w, h, _x, z) => Math.max(0, wholeCeil(h / z) - 1) * w),
      tile('vertical-seams', 'Length of interior column seams.', (w, h, x) => Math.max(0, wholeCeil(w / x) - 1) * h),
      tile(
        'seam-total',
        'Total interior grid seam length.',
        (w, h, x, z) => Math.max(0, wholeCeil(h / z) - 1) * w + Math.max(0, wholeCeil(w / x) - 1) * h,
      ),
      tile('border', 'Outer boundary length.', (w, h) => 2 * (w + h)),
      tile(
        'junctions',
        'Interior four-tile grid junction count.',
        (w, h, x, z) => (wholeCeil(w / x) - 1) * (wholeCeil(h / z) - 1),
      ),
      tile('row-widths', 'Cut width of each column.', (w, _h, x) =>
        sequence(wholeCeil(w / x), (i) => Math.min(x, w - i * x)),
      ),
      tile('column-heights', 'Cut height of each row.', (_w, h, _x, z) =>
        sequence(wholeCeil(h / z), (i) => Math.min(z, h - i * z)),
      ),
      tile(
        'rotated-count',
        'Purchase count with tile orientation rotated ninety degrees.',
        (w, h, x, z) => wholeCeil(w / z) * wholeCeil(h / x),
      ),
      tile(
        'rotation-saving',
        'Whole-tile saving from rotating all tiles.',
        (w, h, x, z) => wholeCeil(w / x) * wholeCeil(h / z) - wholeCeil(w / z) * wholeCeil(h / x),
      ),
      tile('dimensions', 'Grid dimensions including edge cuts.', (w, h, x, z) => [wholeCeil(w / x), wholeCeil(h / z)]),
      tile('cells', 'List bounded tile cut dimensions in row-major order.', (w, h, x, z) =>
        sequence(wholeCeil(w / x) * wholeCeil(h / z), (i) => {
          const col = i % wholeCeil(w / x),
            row = wholeFloor(i / wholeCeil(w / x));
          return { column: col, row, width: Math.min(x, w - col * x), height: Math.min(z, h - row * z) };
        }),
      ),
      command(
        'order-cost <width> <height> <tile-width> <tile-height> <unit-cost>',
        ['p', 'p', 'p', 'p', 'q'],
        'Budget whole tiles at a supplied price.',
        (w, h, x, z, c) => wholeCeil(w / x) * wholeCeil(h / z) * c,
      ),
      command(
        'spares <width> <height> <tile-width> <tile-height> <fraction>',
        ['p', 'p', 'p', 'p', 'r'],
        'Add rounded-up proportional spare tiles.',
        (w, h, x, z, f) => {
          const base = wholeCeil(w / x) * wholeCeil(h / z);
          return { base, spares: wholeCeil(base * f), total: base + wholeCeil(base * f) };
        },
      ),
      command(
        'packages <width> <height> <tile-width> <tile-height> <pack-size>',
        ['p', 'p', 'p', 'p', 's'],
        'Round tile demand to whole packages.',
        (w, h, x, z, n) => wholeCeil((wholeCeil(w / x) * wholeCeil(h / z)) / n),
      ),
    ],
  },
  {
    name: 'elevation',
    note: 'Offline equally spaced supplied height-profile samples. These are abstract measurements, not world scans. Fill and excavation use linear interpolation and supplied cross-section width.',
    commands: [
      command('deltas <heights>', ['l'], 'Signed height changes between samples.', (v) =>
        pairs(v).map(([a, b]) => b - a),
      ),
      command('ascent <heights>', ['l'], 'Total positive elevation gain.', (v) =>
        sum(pairs(v).map(([a, b]) => Math.max(0, b - a))),
      ),
      command('descent <heights>', ['l'], 'Total positive elevation loss.', (v) =>
        sum(pairs(v).map(([a, b]) => Math.max(0, a - b))),
      ),
      command('net <heights>', ['l'], 'Final height minus initial height.', (v) => v.at(-1) - v[0]),
      command('range <heights>', ['l'], 'Highest minus lowest sample.', (v) => Math.max(...v) - Math.min(...v)),
      command('peaks <heights>', ['l'], 'Strict interior peak indexes.', (v) =>
        v.flatMap((h, i) => (i > 0 && i < v.length - 1 && h > v[i - 1] && h > v[i + 1] ? [i] : [])),
      ),
      command('valleys <heights>', ['l'], 'Strict interior valley indexes.', (v) =>
        v.flatMap((h, i) => (i > 0 && i < v.length - 1 && h < v[i - 1] && h < v[i + 1] ? [i] : [])),
      ),
      command('level-legs <heights>', ['l'], 'Indexes of horizontal legs.', (v) =>
        pairs(v).flatMap(([a, b], i) => (a === b ? [i] : [])),
      ),
      command('up-legs <heights>', ['l'], 'Indexes of ascending legs.', (v) =>
        pairs(v).flatMap(([a, b], i) => (b > a ? [i] : [])),
      ),
      command('down-legs <heights>', ['l'], 'Indexes of descending legs.', (v) =>
        pairs(v).flatMap(([a, b], i) => (b < a ? [i] : [])),
      ),
      command('roughness <heights>', ['l'], 'Sum absolute second differences, in height units.', (v) => {
        demand(v.length >= 3);
        return sum(v.slice(2).map((x, i) => Math.abs(x - 2 * v[i + 1] + v[i])));
      }),
      command('total-variation <heights>', ['l'], 'Total absolute elevation change.', (v) =>
        sum(pairs(v).map(([a, b]) => Math.abs(b - a))),
      ),
      command('running-high <heights>', ['l'], 'Highest observed height through each sample.', (v) => {
        let m = -Infinity;
        return v.map((h) => (m = Math.max(m, h)));
      }),
      command('running-low <heights>', ['l'], 'Lowest observed height through each sample.', (v) => {
        let m = Infinity;
        return v.map((h) => (m = Math.min(m, h)));
      }),
      command('relative-start <heights>', ['l'], 'Height offsets from first sample.', (v) => v.map((h) => h - v[0])),
      command('grades <heights> <spacing>', ['l', 'p'], 'Signed rise divided by horizontal spacing.', (v, s) =>
        profile(v, s),
      ),
      command('angles <heights> <spacing>', ['l', 'p'], 'Signed inclination angle in degrees per leg.', (v, s) =>
        profile(v, s).map((g) => (Math.atan(g) * 180) / Math.PI),
      ),
      command(
        'surface-length <heights> <spacing>',
        ['l', 'p'],
        'Polyline length through the sampled vertical cross-section.',
        (v, s) => sum(pairs(v).map(([a, b]) => Math.hypot(s, b - a))),
      ),
      command(
        'horizontal-span <heights> <spacing>',
        ['l', 'p'],
        'Horizontal distance between first and last sample.',
        (v, s) => (v.length - 1) * s,
      ),
      command('max-grade <heights> <spacing>', ['l', 'p'], 'Largest absolute grade, zero with one sample.', (v, s) =>
        Math.max(0, ...profile(v, s).map(Math.abs)),
      ),
      command(
        'steep-legs <heights> <spacing> <limit>',
        ['l', 'p', 'q'],
        'Indexes whose absolute grade strictly exceeds a supplied threshold.',
        (v, s, t) => pairs(v).flatMap(([a, b], i) => (differenceFits(Math.abs(b - a), t * s, a, b) ? [] : [i])),
      ),
      command('offset <heights> <delta>', ['l', 'n'], 'Translate all heights by a vertical offset.', (v, d) =>
        v.map((h) => h + d),
      ),
      command(
        'level-deficits <heights> <target>',
        ['l', 'n'],
        'Per-sample fill heights below a target plane.',
        (v, t) => v.map((h) => Math.max(0, t - h)),
      ),
      command('level-excess <heights> <target>', ['l', 'n'], 'Per-sample cut heights above a target plane.', (v, t) =>
        v.map((h) => Math.max(0, h - t)),
      ),
      command(
        'signed-volume <heights> <target> <spacing> <width>',
        ['l', 'n', 'p', 'p'],
        'Signed fill-minus-cut volume using trapezoidal integration.',
        (v, t, s, w) => sum(pairs(v).map(([a, b]) => (t - (a + b) / 2) * s * w)),
      ),
    ],
  },
  {
    name: 'reach',
    note: 'Offline constant-speed travel budgets using explicit delays and reserves. Results do not account for terrain, obstacles, loading, acceleration, or food.',
    commands: [
      afterDelay('radius', 'Maximum one-way distance after fixed delay.', (b, s, d) => Math.max(0, b - d) * s),
      afterDelay(
        'roundtrip-radius',
        'Maximum distance with equal-speed outward and return travel.',
        (b, s, d) => (Math.max(0, b - d) * s) / 2,
      ),
      afterDelay('time-left', 'Travel time available after fixed delay.', (b, _s, d) => Math.max(0, b - d)),
      afterDelay('delay-share', 'Delay divided by total time budget.', (b, _s, d) => {
        demand(b > 0);
        return d / b;
      }),
      afterDelay(
        'disk-area',
        'Area of unobstructed continuous travel disk.',
        (b, s, d) => Math.PI * (Math.max(0, b - d) * s) ** 2,
      ),
      afterDelay(
        'diamond-area',
        'Area of continuous Manhattan travel diamond.',
        (b, s, d) => 2 * (Math.max(0, b - d) * s) ** 2,
      ),
      afterDelay(
        'square-area',
        'Area of continuous Chebyshev travel square.',
        (b, s, d) => 4 * (Math.max(0, b - d) * s) ** 2,
      ),
      afterDelay(
        'circumference',
        'Boundary length of continuous travel disk.',
        (b, s, d) => 2 * Math.PI * Math.max(0, b - d) * s,
      ),
      afterDelay(
        'diameter',
        'Maximum separation of opposite reachable points.',
        (b, s, d) => 2 * Math.max(0, b - d) * s,
      ),
      afterDelay(
        'lost-distance',
        'Travel distance lost to delay, capped at full budget.',
        (b, s, d) => Math.min(b, d) * s,
      ),
      command(
        'required-speed <distance> <budget> <delay>',
        ['q', 'p', 'q'],
        'Speed needed after delay; reject absent travel time for positive distance.',
        (d, b, t) => {
          demand(b > t || d === 0);
          return d === 0 ? 0 : d / (b - t);
        },
      ),
      command(
        'arrival <distance> <speed> <delay>',
        ['q', 'p', 'q'],
        'Arrival time including a fixed predeparture delay.',
        (d, s, t) => t + d / s,
      ),
      command(
        'slack <distance> <speed> <delay> <budget>',
        ['q', 'p', 'q', 'q'],
        'Signed time budget margin on arrival.',
        (d, s, t, b) => b - t - d / s,
      ),
      command(
        'can-arrive <distance> <speed> <delay> <budget>',
        ['q', 'p', 'q', 'q'],
        'Test whether constant-speed arrival meets budget.',
        (d, s, t, b) => budgetFits(t + d / s, b),
      ),
      command(
        'return-reserve <outward> <out-speed> <back-speed> <delay>',
        ['q', 'p', 'p', 'q'],
        'Total roundtrip duration with asymmetric speeds.',
        (d, a, b, t) => d / a + d / b + t,
      ),
      command(
        'asymmetric-radius <budget> <out-speed> <back-speed> <delay>',
        ['q', 'p', 'p', 'q'],
        'Maximum roundtrip distance with asymmetric speeds.',
        (b, a, c, t) => Math.max(0, b - t) / (1 / a + 1 / c),
      ),
      command(
        'reserve-radius <budget> <speed> <reserve>',
        ['q', 'p', 'q'],
        'One-way distance after reserving explicit time.',
        (b, s, r) => Math.max(0, b - r) * s,
      ),
      command(
        'waypoints <distances> <speed> <budget>',
        ['L', 'p', 'q'],
        'Indices whose one-way travel times meet a budget.',
        (v, s, b) => v.flatMap((d, i) => (budgetFits(d / s, b) ? [i] : [])),
      ),
      command(
        'arrival-list <distances> <speed> <delay>',
        ['L', 'p', 'q'],
        'Arrival times for independent direct destinations.',
        (v, s, t) => v.map((d) => t + d / s),
      ),
      command(
        'speed-window <distance> <fast> <slow>',
        ['q', 'p', 'p'],
        'Earliest/latest travel times for a supplied speed range.',
        (d, f, s) => {
          demand(f >= s);
          return [d / f, d / s];
        },
      ),
      command(
        'budget-window <low-budget> <high-budget> <speed>',
        ['q', 'q', 'p'],
        'One-way distance range for ordered time budgets.',
        (a, b, s) => {
          demand(a <= b);
          return [a * s, b * s];
        },
      ),
      command(
        'slowdown <distance> <speed> <factor>',
        ['q', 'p', 'p'],
        'Travel time after multiplying speed by a positive factor.',
        (d, s, f) => d / (s * f),
      ),
      command(
        'rest-cycles <distance> <speed> <walk-period> <rest>',
        ['q', 'p', 'p', 'q'],
        'Time with a rest after each full walking period except on arrival.',
        (d, s, w, r) => {
          const t = d / s;
          return t + Math.max(0, wholeCeil(t / w) - 1) * r;
        },
      ),
      command(
        'stop-cost <distance> <speed> <stops> <stop-duration>',
        ['q', 'p', 'c', 'q'],
        'Travel plus fixed dwell per planned stop.',
        (d, s, n, t) => d / s + n * t,
      ),
      command(
        'latest-departure <distance> <speed> <deadline>',
        ['q', 'p', 'n'],
        'Latest departure timestamp for a direct constant-speed trip.',
        (d, s, t) => t - d / s,
      ),
    ],
  },
  {
    name: 'patrol',
    note: 'Offline repeated loop patrol arithmetic. Loop lengths, speeds, rest, visit times, and phases are supplied assumptions; no entities or threats are observed.',
    commands: [
      command(
        'moving-period <length> <speed> <rest>',
        ['q', 'p', 'q'],
        'Duration moving once around a loop.',
        (l, s) => l / s,
      ),
      command(
        'cycle-period <length> <speed> <rest>',
        ['q', 'p', 'q'],
        'Duration of one loop plus end-of-loop rest.',
        (l, s, r) => l / s + r,
      ),
      command('frequency <length> <speed> <rest>', ['q', 'p', 'q'], 'Cycles per time unit.', (l, s, r) => {
        demand(l / s + r > 0);
        return 1 / (l / s + r);
      }),
      command(
        'moving-share <length> <speed> <rest>',
        ['q', 'p', 'q'],
        'Fraction of each cycle spent moving.',
        (l, s, r) => {
          demand(l / s + r > 0);
          return l / s / (l / s + r);
        },
      ),
      command(
        'rest-share <length> <speed> <rest>',
        ['q', 'p', 'q'],
        'Fraction of each cycle spent resting.',
        (l, s, r) => {
          demand(l / s + r > 0);
          return r / (l / s + r);
        },
      ),
      command(
        'effective-speed <length> <speed> <rest>',
        ['q', 'p', 'q'],
        'Long-run distance per time including rest.',
        (l, s, r) => {
          demand(l / s + r > 0);
          return l / (l / s + r);
        },
      ),
      command(
        'absence-gap <length> <speed> <rest> <watch-duration>',
        ['q', 'p', 'q', 'q'],
        'Time between departure from and next arrival at a watched point.',
        (l, s, r, w) => Math.max(0, difference(l / s + r, w)),
      ),
      command(
        'total-time <length> <speed> <rest> <laps>',
        ['q', 'p', 'q', 'c'],
        'Budget laps with rest after every lap including the last.',
        (l, s, r, n) => patrolTime(l, s, r, n),
      ),
      command(
        'moving-time <length> <speed> <laps>',
        ['q', 'p', 'c'],
        'Sum movement time over whole laps.',
        (l, s, n) => (l / s) * n,
      ),
      command('distance <length> <laps>', ['q', 'c'], 'Total distance over whole laps.', (l, n) => l * n),
      command(
        'fit-laps <length> <speed> <rest> <budget>',
        ['q', 'p', 'q', 'q'],
        'Count complete movement-plus-rest cycles fitting a time budget.',
        (l, s, r, b) => {
          demand(l / s + r > 0);
          return wholeFloor(b / (l / s + r));
        },
      ),
      command(
        'last-rest-free <length> <speed> <rest> <laps>',
        ['q', 'p', 'q', 'c'],
        'Budget laps with no rest after the final lap.',
        (l, s, r, n) => (n ? patrolTime(l, s, r, n) - r : 0),
      ),
      command('phase <period> <time>', ['p', 'n'], 'Normalize a timestamp to a cycle phase in time units.', (p, t) =>
        cyclePhase(p, t),
      ),
      command('cycle-index <period> <time>', ['p', 'q'], 'Zero-based cycle index at a nonnegative timestamp.', (p, t) =>
        wholeFloor(t / p),
      ),
      command(
        'next-pass <period> <phase> <time>',
        ['p', 'q', 'q'],
        'First pass at supplied phase at or after time; phase must be below period.',
        (p, f, t) => {
          demand(f < p);
          return f + Math.max(0, wholeCeil((t - f) / p)) * p;
        },
      ),
      command(
        'wait-pass <period> <phase> <time>',
        ['p', 'q', 'q'],
        'Delay until the next pass at a supplied valid phase.',
        (p, f, t) => {
          demand(f < p);
          return f + Math.max(0, wholeCeil((t - f) / p)) * p - t;
        },
      ),
      command(
        'pass-times <period> <phase> <count>',
        ['p', 'q', 'c'],
        'List bounded pass times from cycle zero.',
        (p, f, n) => {
          demand(f < p);
          return sequence(n, (i) => f + i * p);
        },
      ),
      command(
        'pass-count <period> <phase> <end>',
        ['p', 'q', 'q'],
        'Count passes from time zero through an inclusive endpoint.',
        (p, f, t) => {
          demand(f < p);
          return t < f ? 0 : wholeFloor((t - f) / p) + 1;
        },
      ),
      command('stagger <period> <patrollers>', ['p', 's'], 'Evenly spaced patrol start phases.', (p, n) =>
        sequence(n, (i) => (i * p) / n),
      ),
      command(
        'stagger-gap <period> <patrollers>',
        ['p', 's'],
        'Ideal time gap between evenly staggered passes.',
        (p, n) => p / n,
      ),
      command(
        'required-patrollers <period> <max-gap>',
        ['p', 'p'],
        'Minimum ideal equally spaced patrollers for a pass-gap target.',
        (p, g) => wholeCeil(p / g),
      ),
      command(
        'watch-share <period> <duration> <patrollers>',
        ['p', 'q', 's'],
        'Ideal covered time fraction under evenly staggered identical watch intervals.',
        (p, d, n) => Math.min(1, (d * n) / p),
      ),
      command(
        'checkpoint-phase <length> <speed> <distance>',
        ['p', 'p', 'q'],
        'Arrival phase at a loop checkpoint; distance must fit loop.',
        (l, s, d) => {
          demand(d <= l);
          return d / s;
        },
      ),
      command(
        'position <length> <speed> <rest> <time>',
        ['p', 'p', 'q', 'q'],
        'Loop distance at a timestamp; rest holds position at loop end.',
        (l, s, r, t) => {
          const p = l / s + r,
            phase = cyclePhase(p, t);
          return Math.min(l, phase * s);
        },
      ),
      command(
        'state <length> <speed> <rest> <time>',
        ['p', 'p', 'q', 'q'],
        'Classify movement or end-of-loop rest at timestamp.',
        (l, s, r, t) => (!budgetFits(l / s, cyclePhase(l / s + r, t)) ? 'moving' : 'resting'),
      ),
    ],
  },
];
