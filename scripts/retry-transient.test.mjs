// node --test scripts/retry-transient.test.mjs (needs bash)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./retry-transient.sh', import.meta.url));
// What Gradle prints, both for a missing version and for a repository that did not answer
const PLUGIN_LINE = 'Plugin Repositories (could not resolve plugin artifact "org.example:plugin:1.0")';

// Gradle quotes the artifact in single quotes; write the line with double quotes in this file and convert it here
const quote = (line) => `"${line.replaceAll('"', "'")}"`;

/**
 * Runs the script around a fake command that prints `outputs[n]` and exits with `codes[n]`
 * on its nth call (the last entry repeats). Returns the number of calls and the exit status.
 */
function run(outputs, codes, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'works-retry-'));
  const counter = join(dir, 'count');
  writeFileSync(counter, '0');
  const fake = join(dir, 'fake.sh');
  const lines = [
    '#!/usr/bin/env bash',
    `n=$(( $(cat ${counter}) + 1 )); echo $n > ${counter}`,
    ...outputs.map((o, i) => `[ $n -eq ${i + 1} ] && { echo ${quote(o)}; exit ${codes[i]}; }`),
    `echo ${quote(outputs.at(-1))}; exit ${codes.at(-1)}`,
  ];
  writeFileSync(fake, lines.join('\n'), { mode: 0o755 });
  const r = spawnSync('bash', [script, fake], { encoding: 'utf8', env: { ...process.env, WAIT_BASE: '0', ...env } });
  return { calls: Number(readFileSync(counter, 'utf8')), status: r.status, stdout: r.stdout };
}

test('succeeds without retrying', () => {
  const r = run(['ok'], [0]);
  assert.deepEqual([r.calls, r.status], [1, 0]);
});

test('retries a 429 failure and succeeds', () => {
  const r = run(['HTTP 429', 'ok'], [1, 0]);
  assert.deepEqual([r.calls, r.status], [2, 0]);
});

test('does not retry other failures and keeps the exit code', () => {
  const r = run(['compile error'], [3]);
  assert.deepEqual([r.calls, r.status], [1, 3]);
});

/** A PATH with a `curl` that answers every lookup with the given status code. */
function curlSays(status) {
  const bin = mkdtempSync(join(tmpdir(), 'works-retry-curl-'));
  writeFileSync(join(bin, 'curl'), `#!/bin/sh\nprintf ${status}\n`, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH}` };
}

test('retries a plugin that exists (or cannot be looked up) but was not resolved', { skip: process.platform === 'win32' }, () => {
  for (const status of ['200', '503', '000']) {
    const r = run([PLUGIN_LINE, 'ok'], [1, 0], curlSays(status));
    assert.deepEqual([r.calls, r.status], [2, 0], status);
  }
});

test('does not retry a plugin version that no repository has', { skip: process.platform === 'win32' }, () => {
  const r = run([PLUGIN_LINE], [1], curlSays('404'));
  assert.deepEqual([r.calls, r.status], [1, 1]);
});

test('gives up after TRIES attempts and keeps the exit code', () => {
  const r = run(['Too Many Requests'], [7], { TRIES: '3' });
  assert.deepEqual([r.calls, r.status], [3, 7]);
  assert.match(r.stdout, /giving up after 3 attempts/);
});
