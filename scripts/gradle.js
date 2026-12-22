import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readdir, access, readFile, stat, mkdir } from 'node:fs/promises';

// Keep downloaded tools, game assets, and development runtime files in this project.
const root = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';
const wrapper = join(root, 'mod', windows ? 'gradlew.bat' : 'gradlew');
const requested = process.argv.slice(2);
const downloadsAllowed = requested.includes('--allow-downloads');
const argumentsToPass = requested.filter((value) => value !== '--allow-downloads');
if (!downloadsAllowed) {
  // Use the Gradle version the wrapper pins, so a wrapper upgrade needs no change here.
  const wrapperProperties = await readFile(join(root, 'mod/gradle/wrapper/gradle-wrapper.properties'), 'utf8');
  const distribution = wrapperProperties.match(/distributionUrl=.*\/(gradle-([^/-]+)-(?:bin|all))\.zip/);
  if (!distribution)
    throw new Error('Could not read the Gradle version from mod/gradle/wrapper/gradle-wrapper.properties.');
  const [, distributionName, gradleVersion] = distribution;
  const distributions = join(root, '.gradle-user/wrapper/dists', distributionName);
  let cached = false;
  try {
    for (const directory of await readdir(distributions)) {
      try {
        await access(join(distributions, directory, `gradle-${gradleVersion}/bin`, windows ? 'gradle.bat' : 'gradle'));
        cached = true;
      } catch {}
    }
  } catch {}
  if (!cached)
    throw new Error(
      `Gradle ${gradleVersion} is not cached in this project. No download was made. Use --allow-downloads only after approving the download.`,
    );
  argumentsToPass.unshift('--offline');
  // Both client runs depend on Loom's asset download; the production one is the packaged-jar pre-check.
  if (argumentsToPass.some((task) => task === 'runClient' || task === 'runProductionClient')) {
    const assetsRoot = join(root, '.gradle-user/caches/fabric-loom/assets');
    let index;
    try {
      index = JSON.parse(await readFile(join(assetsRoot, 'indexes/1.21.1-17.json'), 'utf8'));
    } catch {
      throw new Error('Minecraft asset index is not cached. No download was made.');
    }
    for (const object of Object.values(index.objects)) {
      let metadata;
      try {
        metadata = await stat(join(assetsRoot, 'objects', object.hash.slice(0, 2), object.hash));
      } catch {}
      if (!metadata || metadata.size !== object.size)
        throw new Error(`Minecraft asset ${object.hash} is missing or incomplete. No download was made.`);
    }
    // Loom's asset download task has its own networking, so skip it after verifying the cache.
    argumentsToPass.push('-x', 'downloadAssets');
  }
}
await mkdir(join(root, '.runtime/tmp'), { recursive: true });
// Only CI's mod job opts into reusing the JVM for its online build and clean offline rebuild.
// Acceptance clients need their own single-use daemon for shutdown.
const daemon = process.env.MCA_GRADLE_DAEMON === '1' ? '--daemon' : '--no-daemon';
const child = spawn(wrapper, ['-p', join(root, 'mod'), daemon, ...argumentsToPass], {
  cwd: root,
  stdio: 'inherit',
  shell: windows,
  env: {
    ...process.env,
    GRADLE_USER_HOME: join(root, '.gradle-user'),
    // The live acceptance runner gives each client session its own home; development runs default to .runtime.
    MC_AGENT_HOME: process.env.MC_AGENT_HOME || join(root, '.runtime'),
  },
});
process.once('SIGINT', () => child.kill('SIGINT'));
process.once('SIGTERM', () => child.kill('SIGTERM'));
child.once('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 130 : 1);
});
