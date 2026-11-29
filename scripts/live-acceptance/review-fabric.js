import { readFile } from 'node:fs/promises';
import { takeoverIds } from './takeover-scenarios.js';

export async function reviewFabricResults(path, { provenance: { archive, build }, warnings }) {
  const result = JSON.parse(await readFile(path, 'utf8'));
  const commit = build?.sourceCommit;
  const problems = [];
  if (!archive?.bundleVerified) problems.push('Candidate bundle verification failed.', ...warnings);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) || build?.sourceModified !== false)
    problems.push('Candidate BUILD.json must identify a clean source commit.');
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
  for (const id of takeoverIds) {
    const matches = records.filter((record) => record?.id === id);
    if (!matches.length) missing.push(id);
    else if (
      matches.length === 1 &&
      matches[0].status === 'pass' &&
      matches[0].observations?.packagedSmoke?.pass === true
    )
      passed.push(id);
    else failed.push(id);
  }
  return {
    note: 'Headless packaged Fabric takeover pre-check. Release acceptance requires a normal-launcher session.',
    commit,
    archiveSha256: archive?.sha256,
    passed,
    failed,
    missing,
    problems,
    complete: !problems.length && !failed.length && !missing.length,
  };
}
