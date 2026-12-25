import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { projectRoot } from '../src/config.js';

export async function testDirectory(t, prefix = 'test-') {
  const root = join(projectRoot, '.runtime/tests');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(root, prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** A `run` for inspectPrerequisites that reports a Java 21 JDK. */
export function jdk(name) {
  return {
    status: 0,
    stderr: name === 'java' ? 'openjdk version "21.0.8"' : '',
    stdout: name === 'java' ? '' : `${name} 21.0.8`,
  };
}
