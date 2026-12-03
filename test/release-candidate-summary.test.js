import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('candidate workflow summary publishes a checksum only after successful review and upload', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'candidate-summary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const commit = 'a'.repeat(40);
  const hash = 'b'.repeat(64);
  const results = { fast: { complete: true }, takeover: { complete: true }, recovery: { complete: true } };
  const report = {
    complete: true,
    candidate: { commit, archiveSha256: hash },
    bot: { complete: true },
    fabric: results,
  };
  const env = {
    GITHUB_SHA: commit,
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'owner/repo',
    GITHUB_RUN_ID: '123',
    BOT_JOB: 'success',
    FABRIC_JOB: 'success',
    REVIEW_STEP: 'success',
    REPORT_STEP: 'success',
    BOT_ARTIFACT_ID: '10',
    FABRIC_ARTIFACT_ID: '20',
    CANDIDATE_ARTIFACT_ID: '30',
    REPORT_ARTIFACT_ID: '40',
  };
  const run = (overrides = {}) =>
    spawnSync(process.execPath, ['scripts/release-candidate-summary.js', dir], {
      encoding: 'utf8',
      env: { ...env, ...overrides },
    });
  const reviewFile = join(dir, 'review.json');
  await writeFile(reviewFile, JSON.stringify(report));
  const success = run();
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /Candidate ZIP verified for manual acceptance/);
  assert.ok(success.stdout.includes(commit) && success.stdout.includes(hash));
  assert.equal(success.stdout.match(/\| Passed \|/g)?.length, 4);
  for (const id of ['10', '20', '30', '40']) {
    assert.ok(success.stdout.includes(`https://github.com/owner/repo/actions/runs/123/artifacts/${id})`));
  }

  for (const overrides of [{ REVIEW_STEP: 'failure' }, { REPORT_STEP: 'failure' }, { GITHUB_SHA: 'c'.repeat(40) }]) {
    const failed = run(overrides);
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /Candidate ZIP unverified/);
    assert.ok(!failed.stdout.includes(hash));
  }

  results.recovery.complete = false;
  report.complete = false;
  await writeFile(reviewFile, JSON.stringify(report));
  const rejected = run({ REVIEW_STEP: 'failure' });
  assert.match(rejected.stdout, /Packaged Fabric recovery \| Failed/);
  assert.ok(!rejected.stdout.includes(hash));

  await mkdir(join(dir, 'fabric'));
  await writeFile(join(dir, 'fabric/review.json'), JSON.stringify(results));
  for (const damaged of [false, true]) {
    if (damaged) await writeFile(reviewFile, '{');
    else await rm(reviewFile);
    const partial = run({
      FABRIC_JOB: 'failure',
      CANDIDATE_ARTIFACT_ID: '',
      REVIEW_STEP: 'skipped',
      REPORT_ARTIFACT_ID: '',
    });
    assert.equal(partial.status, 1);
    assert.match(partial.stdout, /Candidate ZIP unverified/);
    assert.match(partial.stdout, /Packaged Fabric recovery \| Failed/);
    assert.match(partial.stdout, /Candidate bundle unavailable/);
    assert.ok(!partial.stdout.includes(hash));
  }

  await mkdir(join(dir, 'bot/run-1'), { recursive: true });
  await writeFile(
    join(dir, 'bot/run-1/review.json'),
    JSON.stringify({ commit, offlineCoverage: { complete: false }, rejected: [], runs: [{ error: null }] }),
  );
  results.recovery.complete = true;
  await writeFile(join(dir, 'fabric/review.json'), JSON.stringify(results));
  const botFailure = run({
    BOT_JOB: 'failure',
    CANDIDATE_ARTIFACT_ID: '',
    REVIEW_STEP: 'skipped',
    REPORT_STEP: 'skipped',
  });
  assert.equal(botFailure.status, 1);
  assert.match(botFailure.stdout, /Offline Bot \| Failed/);
  assert.equal(botFailure.stdout.match(/Packaged Fabric .* \| Passed/g)?.length, 3);
  assert.ok(!botFailure.stdout.includes(hash));
});
