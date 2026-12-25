// node --test scripts/check-pins-run.test.mjs (needs git)
// check-pins run on a checkout, with https://github.com/ rewritten to local repositories.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-pins.mjs');
const pin = (version) => `kit = { git = "https://github.com/3pino/kit", tag = "${version}" }\n`;

/** `3pino/kit` with v0.1.0 and v0.2.0, and `3pino/app` 1.0.0 (tagged on its first commit) that pins kit. */
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'check-pins-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (/^(GITHUB_|GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE)/.test(k)) delete env[k];
  writeFileSync(
    env.GIT_CONFIG_GLOBAL,
    `[user]\n\tname = t\n\temail = t@example.com\n[url "${pathToFileURL(base).href}/hub/"]\n\tinsteadOf = https://github.com/\n`,
  );
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (dir, file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const commit = (dir, message) => {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '--allow-empty', '-m', message);
  };
  const create = (dir) => {
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
  };

  const kit = join(base, 'hub', '3pino', 'kit.git');
  create(kit);
  commit(kit, 'one');
  git(kit, 'tag', 'v0.1.0');
  commit(kit, 'two');
  git(kit, 'tag', '-a', 'v0.2.0', '-m', 'v0.2.0');
  git(kit, 'tag', 'v0.3.0-beta.1');

  const app = join(base, 'hub', '3pino', 'app.git');
  create(app);
  git(app, 'remote', 'add', 'origin', 'git@github.com:3pino/app.git');
  write(app, 'package.json', '{ "version": "1.0.0" }\n');
  write(app, 'Cargo.toml', pin('v0.1.0'));
  commit(app, 'release');
  git(app, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
  commit(app, 'later');

  const run = (args = [], extra = {}) => spawnSync('node', [SCRIPT, ...args], { cwd: app, env: { ...env, ...extra }, encoding: 'utf8' });
  return { app, git, write, commit, run };
}

test('a pin that is behind is a warning until a version is published', (t) => {
  const { app, git, write, commit, run } = fixture(t);
  const usual = run([], { GITHUB_ACTIONS: 'true' });
  assert.equal(usual.status, 0, usual.stdout + usual.stderr);
  assert.match(usual.stdout, /Cargo\.toml:1: 3pino\/kit v0\.1\.0 -> v0\.2\.0/);
  assert.match(usual.stdout, /::warning file=Cargo\.toml,line=1::/);

  assert.equal(run(['--strict']).status, 1);
  assert.equal(run([], { GITHUB_REF: 'refs/tags/v1.0.0' }).status, 1);

  // the commit that carries the version tag (the tag was pushed before the branch's CI ran)
  git(app, 'checkout', '-q', 'v1.0.0');
  const tagged = run();
  assert.equal(tagged.status, 1);
  assert.match(tagged.stdout, /HEAD is tagged v1\.0\.0/);
  git(app, 'checkout', '-q', 'main');

  // the version bump commit, stable or beta, before its tag
  for (const version of ['1.0.1', '1.1.0-beta.1']) {
    write(app, 'package.json', `{ "version": "${version}" }\n`);
    commit(app, version);
    const bumped = run();
    assert.equal(bumped.status, 1);
    assert.match(bumped.stdout, /is not tagged yet/);
  }
});

test('a version that does not exist and mixed versions always fail', (t) => {
  const { app, write, commit, run } = fixture(t);
  write(app, 'Cargo.toml', pin('v0.9.0'));
  commit(app, 'missing');
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /v0\.9\.0 does not exist/);

  // (a Cargo tag with a suffix is not read at all; cargo itself fails on a missing one)
  write(app, 'Cargo.toml', pin('v0.2.0'));
  write(app, 'README.md', 'npm i github:3pino/kit#v0.2.0-beta.7\n');
  commit(app, 'missing beta');
  assert.match(run().stdout, /v0\.2\.0-beta\.7 does not exist/);
  rmSync(join(app, 'README.md'));

  write(app, 'other/Cargo.toml', pin('v0.1.0'));
  commit(app, 'mixed');
  const mixed = run();
  assert.equal(mixed.status, 1);
  assert.match(mixed.stdout, /3pino\/kit is pinned at different versions/);
});

test('without a declared version, pins to itself only warn, even on a tag', (t) => {
  const { app, git, write, commit, run } = fixture(t);
  rmSync(join(app, 'package.json'));
  write(app, 'Cargo.toml', pin('v0.2.0'));
  write(app, 'README.md', 'app = { git = "https://github.com/3pino/app", tag = "v1.0.0" }\n');
  commit(app, 'next');
  git(app, 'tag', 'v1.1.0');
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /README\.md:1: 3pino\/app v1\.0\.0 -> v1\.1\.0/);
});
