import { glob, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const env = process.env;
const directory = process.argv[2];
const run = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;

async function readReport(path) {
  try {
    return JSON.parse(await readFile(join(directory, path), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function standaloneBotResult() {
  const files = await Array.fromAsync(glob('bot/run-*/review.json', { cwd: directory }));
  if (files.length !== 1) return null;
  const report = await readReport(files[0]);
  if (typeof report?.offlineCoverage?.complete !== 'boolean') return null;
  return {
    complete:
      report.commit === env.GITHUB_SHA &&
      report.offlineCoverage.complete &&
      report.rejected?.length === 0 &&
      report.runs?.length === 1 &&
      !report.runs[0].error,
  };
}

const review = await readReport('review.json');
const bot = review?.bot ?? (await standaloneBotResult());
const fabric = review?.fabric ?? (await readReport('fabric/review.json'));
const verified =
  env.BOT_JOB === 'success' &&
  env.FABRIC_JOB === 'success' &&
  env.REVIEW_STEP === 'success' &&
  env.REPORT_STEP === 'success' &&
  review?.complete === true &&
  review.candidate?.commit === env.GITHUB_SHA &&
  /^[a-f0-9]{64}$/.test(review.candidate?.archiveSha256) &&
  [env.BOT_ARTIFACT_ID, env.FABRIC_ARTIFACT_ID, env.CANDIDATE_ARTIFACT_ID, env.REPORT_ARTIFACT_ID].every((id) =>
    /^\d+$/.test(id),
  );

console.log('## Release candidate prechecks\n');
console.log(verified ? '**Candidate ZIP verified for manual acceptance.**' : '**Candidate ZIP unverified.**');
console.log(`\nCandidate commit: \`${env.GITHUB_SHA}\``);
if (verified) console.log(`\nZIP SHA-256: \`${review.candidate.archiveSha256}\``);

console.log('\n| Suite | Review outcome |\n| --- | --- |');
for (const [name, result] of [
  ['Offline Bot', bot],
  ['Packaged Fabric fast', fabric?.fast],
  ['Packaged Fabric takeover', fabric?.takeover],
  ['Packaged Fabric recovery', fabric?.recovery],
]) {
  let outcome = 'Unavailable';
  if (result?.complete === true) outcome = 'Passed';
  else if (result?.complete === false) outcome = 'Failed';
  else if (name === 'Offline Bot' && env.BOT_JOB === 'success') outcome = 'Passed (Bot job)';
  console.log(`| ${name} | ${outcome} |`);
}

if (!verified) {
  console.log(
    `\nBot job: ${env.BOT_JOB}. Fabric job: ${env.FABRIC_JOB}. Combined review: ${env.REVIEW_STEP}. Report upload: ${env.REPORT_STEP}.`,
  );
  console.log('Inspect the job logs and available evidence for failed checks or missing artifacts.');
}

console.log('');
for (const [label, id] of [
  ['Bot evidence', env.BOT_ARTIFACT_ID],
  ['Fabric evidence', env.FABRIC_ARTIFACT_ID],
  ['Combined review', env.REPORT_ARTIFACT_ID],
  ['Candidate bundle', env.CANDIDATE_ARTIFACT_ID],
]) {
  if (/^\d+$/.test(id)) console.log(`- [${label}](${run}/artifacts/${id})`);
  else console.log(`- ${label} unavailable`);
}
console.log('\nLive release acceptance requires a separate session.');
if (!verified) process.exitCode = 1;
