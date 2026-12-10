// node --test scripts/release-create-draft.test.mjs (needs bash)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('./release-create-draft.sh', import.meta.url));

/** Runs the script with a fake gh that records its arguments and answers with `answer`. */
function run(args, answer) {
  const dir = mkdtempSync(join(tmpdir(), 'works-create-draft-'));
  try {
    writeFileSync(join(dir, 'gh'), ['#!/bin/sh', 'printf "%s\\n" "$@" > "$GH_ARGS"', `printf '%s' '${answer}'`, ''].join('\n'), { mode: 0o755 });
    const r = spawnSync('bash', [script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_ARGS: join(dir, 'args') },
    });
    let ghArgs = '';
    try {
      ghArgs = readFileSync(join(dir, 'args'), 'utf8');
    } catch {}
    return { ...r, ghArgs: ghArgs.split('\n') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('creates a draft with generated notes and prints the id', () => {
  const r = run(['v0.3.0', 'fixplor v0.3.0', '3pino/fixplor'], '12345');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '12345');
  assert.ok(r.ghArgs.includes('repos/3pino/fixplor/releases'));
  assert.ok(r.ghArgs.includes('tag_name=v0.3.0'));
  assert.ok(r.ghArgs.includes('name=fixplor v0.3.0'));
  assert.ok(r.ghArgs.includes('draft=true'));
  assert.ok(!r.ghArgs.some((a) => a.startsWith('body=')), 'no body unless given');
  assert.ok(!r.ghArgs.includes('prerelease=true'), 'a release, not a pre-release');
});

test('a beta tag makes a pre-release', () => {
  const r = run(['v0.3.0-beta.1', 'fixplor v0.3.0-beta.1', '3pino/fixplor'], '7');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.ghArgs.includes('prerelease=true'));
  assert.ok(r.ghArgs.includes('draft=true'));
});

test('passes the body when given', () => {
  const r = run(['v0.3.0', 'x', '3pino/x', 'line 1\nline 2'], '1');
  assert.ok(r.ghArgs.includes('body=line 1'), 'the body starts with its first line');
});

test('fails when gh returns no id', () => {
  const r = run(['v0.3.0', 'x', '3pino/x'], '');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Failed to create the release/);
});
