import { readFile } from 'node:fs/promises';
import { parseOptions } from '../live-bot-acceptance.js';
import { takeoverIds } from './takeover-scenarios.js';

export async function reviewFabricResults(path, { provenance, warnings }, suite = 'takeover') {
  const result = JSON.parse(await readFile(path, 'utf8'));
  const { archive, build } = provenance;
  const commit = build?.sourceCommit;
  const problems = [];
  if (!archive?.bundleVerified) problems.push('Candidate bundle verification failed.', ...warnings);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) || build?.sourceModified !== false)
    problems.push('Candidate BUILD.json must identify a clean source commit.');
  if (provenance.commit !== commit || provenance.dirty !== false)
    problems.push('Review from a clean checkout of the candidate commit.');
  if (result?.schema !== 'minecraft-agent/live-fabric-packaged-acceptance/1' || result?.backend !== 'fabric')
    problems.push('Expected packaged Fabric runner results.');
  if (
    result?.packaged?.archiveSha256 !== archive?.sha256 ||
    result?.packaged?.build?.sourceCommit !== commit ||
    result?.packaged?.build?.sourceModified !== false
  )
    problems.push('Recorded package identity differs from the candidate.');
  for (const source of [result?.environment, result?.environment?.sourceAtFinish]) {
    if (source?.commit !== commit || source?.dirty !== false) {
      problems.push('Runner source must match the clean candidate at start and finish.');
      break;
    }
  }
  if (!result?.finishedAt || result.error !== null) problems.push(result?.error || 'Run did not finish cleanly.');
  const records = Array.isArray(result?.scenarios) ? result.scenarios : [];
  const passed = [];
  const failed = [];
  const missing = [];
  const expectedIds =
    suite === 'fast'
      ? parseOptions(['--backend', 'fabric', '--packaged', '--fast'], {}).scenarios.map(({ id }) => id)
      : takeoverIds;
  for (const id of expectedIds) {
    const matches = records.filter((record) => record?.id === id);
    const [record] = matches;
    if (!matches.length) missing.push(id);
    else if (
      matches.length === 1 &&
      record.status === 'pass' &&
      record.observations?.packagedSmoke?.pass === true &&
      Array.isArray(record.checks) &&
      record.checks.every((check) => check?.pass === true && typeof check.name === 'string' && check.name.length > 0) &&
      record.checks.some((check) => check.name !== 'packaged-smoke')
    )
      passed.push(id);
    else failed.push(id);
  }
  return {
    note: `Headless packaged Fabric ${suite} pre-check. Release acceptance requires a normal-launcher session.`,
    commit,
    archiveSha256: archive?.sha256,
    passed,
    failed,
    missing,
    problems,
    complete: !problems.length && !failed.length && !missing.length,
  };
}
