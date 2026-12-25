import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, unlink, symlink, rm, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  MOD_VERSION,
  AGENT_JAR_NAME,
  ARCHIVE_NAME,
  BARITONE_JAR,
  FABRIC_API_JAR,
  removeOldModJars,
  verifyModArchive,
  verifyModBundle,
} from '../src/bundle.js';
import { archiveTest, zip } from './acceptance-zip.js';
import { testDirectory } from './helpers.js';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function fixture(t) {
  const directory = await testDirectory(t, 'bundle-');
  await mkdir(join(directory, 'mods'));
  await writeFile(join(directory, 'INSTALL.md'), 'Install instructions');
  await writeFile(join(directory, 'LICENSE'), 'License');
  await writeFile(join(directory, 'mods/app.jar'), 'app');
  await writeFile(join(directory, 'mods/dependency.jar'), 'upstream');
  await writeFile(join(directory, 'SHA256SUMS'), `${digest('app')}  app.jar\n${digest('upstream')}  dependency.jar\n`);
  const expected = [{ name: 'app.jar' }, { name: 'dependency.jar', sha256: digest('upstream') }];
  return { directory, expected };
}

test('bundle metadata matches the package and mod build configuration', async () => {
  const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const gradleProperties = Object.fromEntries(
    (await readFile(new URL('../mod/gradle.properties', import.meta.url), 'utf8'))
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const [key, ...value] = line.split('=');
        return [key, value.join('=')];
      }),
  );

  assert.equal(MOD_VERSION, packageJson.version);
  assert.equal(MOD_VERSION, gradleProperties.mod_version);
  assert.equal(AGENT_JAR_NAME, `${gradleProperties.archives_base_name}-${gradleProperties.mod_version}.jar`);
  assert.equal(FABRIC_API_JAR.name, `fabric-api-${gradleProperties.fabric_version}.jar`);
  for (const { name, url } of [BARITONE_JAR, FABRIC_API_JAR]) assert.ok(url.endsWith(`/${name}`));
});

test('a complete bundle verifies its manifest and pinned dependency', async (t) => {
  const { directory, expected } = await fixture(t);
  assert.deepEqual(await verifyModBundle(directory, expected), {
    verified: true,
    files: ['app.jar', 'dependency.jar'],
  });
  await unlink(join(directory, 'LICENSE'));
  await assert.rejects(verifyModBundle(directory, expected), /ENOENT/);
});

test('corruption is rejected even when the jar filename is correct', async (t) => {
  const { directory, expected } = await fixture(t);
  await writeFile(join(directory, 'mods/app.jar'), 'corrupted');
  await assert.rejects(verifyModBundle(directory, expected), /Bundle checksum mismatch/);
});

test('altering a dependency and its manifest cannot override the pinned upstream checksum', async (t) => {
  const { directory, expected } = await fixture(t);
  await writeFile(join(directory, 'mods/dependency.jar'), 'modified');
  await writeFile(join(directory, 'SHA256SUMS'), `${digest('app')}  app.jar\n${digest('modified')}  dependency.jar\n`);
  await assert.rejects(verifyModBundle(directory, expected), /Pinned dependency checksum mismatch/);
});

test('packaging clears its own jars of other versions and leaves the current and foreign files', async (t) => {
  const directory = await testDirectory(t, 'bundle-old-');
  const kept = [AGENT_JAR_NAME, BARITONE_JAR.name, FABRIC_API_JAR.name, 'extra.jar', 'minecraft-agent-notes.txt'];
  const old = ['minecraft-agent-0.0.9.jar', 'baritone-api-fabric-1.11.2.jar', 'fabric-api-0.115.0+1.21.1.jar'];
  for (const name of [...kept, ...old]) await writeFile(join(directory, name), name);
  await removeOldModJars(directory);
  assert.deepEqual((await readdir(directory)).sort(), kept.sort());
});

test('extra jars, duplicate entries, and path traversal invalidate the bundle', async (t) => {
  const { directory, expected } = await fixture(t);
  await writeFile(join(directory, 'mods/extra.jar'), 'extra');
  await assert.rejects(verifyModBundle(directory, expected), /exactly the expected/);
  await unlink(join(directory, 'mods/extra.jar'));
  for (const manifest of [`${digest('app')}  app.jar\n${digest('app')}  app.jar`, `${digest('app')}  ../app.jar`]) {
    await writeFile(join(directory, 'SHA256SUMS'), manifest);
    await assert.rejects(verifyModBundle(directory, expected), /Invalid or duplicate/);
  }
});

test('a symlink cannot substitute for a bundled jar', async (t) => {
  const { directory, expected } = await fixture(t);
  await unlink(join(directory, 'mods/dependency.jar'));
  await writeFile(join(directory, 'dependency.jar'), 'upstream');
  await symlink(join(directory, 'dependency.jar'), join(directory, 'mods/dependency.jar'));
  await assert.rejects(verifyModBundle(directory, expected), /regular file/);
});

async function archiveFixture(t, alter = (entries) => entries) {
  const { directory, expected } = await fixture(t);
  const build = '{"sourceModified":false}\n';
  await writeFile(join(directory, 'BUILD.json'), build);
  const entries = [
    ['mods/app.jar', 'app'],
    ['mods/dependency.jar', 'upstream'],
    ['INSTALL.md', 'Install instructions'],
    ['LICENSE', 'License'],
    ['SHA256SUMS', `${digest('app')}  app.jar\n${digest('upstream')}  dependency.jar\n`],
    ['BUILD.json', build],
  ];
  const bytes = zip(alter(entries));
  await writeFile(join(directory, ARCHIVE_NAME), bytes);
  await writeFile(join(directory, 'ARCHIVE_SHA256SUMS'), `${digest(bytes)}  ${ARCHIVE_NAME}\n`);
  return { directory, expected, archiveSha256: digest(bytes) };
}

test('release verification checks a ZIP against the verified loose bundle', archiveTest, async (t) => {
  const { directory, expected, archiveSha256 } = await archiveFixture(t, (entries) => [['mods/', ''], ...entries]);
  assert.deepEqual(await verifyModArchive(directory, { expectedFiles: expected }), {
    verified: true,
    files: ['app.jar', 'dependency.jar'],
    archive: ARCHIVE_NAME,
    archiveSha256,
  });
  await writeFile(join(directory, 'ARCHIVE_SHA256SUMS'), `${'a'.repeat(64)}  ${ARCHIVE_NAME}\n`);
  await assert.rejects(verifyModArchive(directory, { expectedFiles: expected }), /Archive checksum mismatch/);
});

test('archive verification rejects extra, missing and duplicate entries', archiveTest, async (t) => {
  for (const alter of [
    (entries) => [...entries, ['mods/unexpected.jar', 'extra']],
    (entries) => entries.filter(([name]) => name !== 'LICENSE'),
    (entries) => [...entries, entries[0]],
    (entries) => [['../app.jar', 'app'], ...entries.slice(1)],
    (entries) => [...entries, ['mods/ ', 'unexpected trailing-space entry']],
  ]) {
    const { directory, expected } = await archiveFixture(t, alter);
    await assert.rejects(
      verifyModArchive(directory, { expectedFiles: expected }),
      /exactly the expected bundle entries/,
    );
  }
});

test('archive verification rejects a symlink with matching bytes and checksum', archiveTest, async (t) => {
  const { directory, expected } = await archiveFixture(t, (entries) =>
    entries.map(([name, bytes]) => (name === 'mods/app.jar' ? [name, bytes, 0o120777] : [name, bytes])),
  );
  await assert.rejects(verifyModArchive(directory, { expectedFiles: expected }), /must be regular files/);
});

test('a transferred ZIP verifies its own checksums and pinned jars without loose files', archiveTest, async (t) => {
  const { directory, expected, archiveSha256 } = await archiveFixture(t);
  await rm(join(directory, 'mods'), { recursive: true });
  for (const name of ['BUILD.json', 'INSTALL.md', 'LICENSE', 'SHA256SUMS']) await unlink(join(directory, name));
  const options = { compareLoose: false, expectedFiles: expected };
  assert.equal((await verifyModArchive(directory, options)).archiveSha256, archiveSha256);
  await assert.rejects(
    verifyModArchive(directory, {
      ...options,
      expectedFiles: [expected[0], { ...expected[1], sha256: digest('different upstream') }],
    }),
    /Pinned dependency checksum mismatch/,
  );
});

test('a matching outer checksum cannot hide stale or different packaged files', archiveTest, async (t) => {
  for (const name of ['mods/app.jar', 'mods/dependency.jar', 'BUILD.json', 'SHA256SUMS', 'INSTALL.md', 'LICENSE']) {
    const { directory, expected } = await archiveFixture(t, (entries) =>
      entries.map(([entry, content]) => [entry, entry === name ? 'different bytes' : content]),
    );
    await assert.rejects(verifyModArchive(directory, { expectedFiles: expected }), {
      message: `Archive entry differs from loose bundle: ${name}`,
    });
  }
});
