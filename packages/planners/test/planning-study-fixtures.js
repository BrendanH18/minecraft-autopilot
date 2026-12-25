import { PLANNING_GROUPS } from '../src/planning-tools.js';

export function deepFreeze(value) {
  if (value !== null && typeof value === 'object') Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

// Temporary planner `vector study-pick <index>`: returns results[index] and
// counts evaluations, so any JSON result shape and any score can be supplied.
export function withStudyResults(runStudy, results, run) {
  const group = PLANNING_GROUPS.find((group) => group.name === 'vector');
  const counter = { calls: 0 };
  const fixture = {
    signature: 'study-pick <index>',
    types: ['c'],
    run: (index) => {
      counter.calls++;
      return results[index];
    },
  };
  group.commands.push(fixture);
  const pick = (indexes, options) =>
    runStudy('vector', 'study-pick', { cases: indexes.map((index) => [index]), ...options });
  try {
    return run(pick, counter);
  } finally {
    group.commands.splice(group.commands.indexOf(fixture), 1);
  }
}
