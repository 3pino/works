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
  // history older than anything a test dates
  env.GIT_COMMITTER_DATE = `${Math.floor(Date.now() / 1000) - 86_400} +0000`;
  writeFileSync(
    env.GIT_CONFIG_GLOBAL,
    // the rewritten URL still reads github.com/3pino/<name>: check-pins tells the repository from it
    `[user]\n\tname = t\n\temail = t@example.com\n[url "${pathToFileURL(base).href}/github.com/"]\n\tinsteadOf = https://github.com/\n`,
  );
  // git(cwd, [extraEnv,] ...args)
  const git = (cwd, ...args) => {
    const extra = typeof args[0] === 'object' ? args.shift() : {};
    return execFileSync('git', args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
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

  const kit = join(base, 'github.com', '3pino', 'kit.git');
  create(kit);
  commit(kit, 'one');
  git(kit, 'tag', 'v0.1.0');
  commit(kit, 'two');
  git(kit, 'tag', '-a', 'v0.2.0', '-m', 'v0.2.0');
  git(kit, 'tag', 'v0.3.0-beta.1');

  const app = join(base, 'github.com', '3pino', 'app.git');
  create(app);
  git(app, 'remote', 'add', 'origin', 'git@github.com:3pino/app.git');
  write(app, 'package.json', '{ "version": "1.0.0" }\n');
  write(app, 'Cargo.toml', pin('v0.1.0'));
  commit(app, 'release');
  git(app, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
  commit(app, 'later');

  const run = (args = [], extra = {}, cwd = app) => spawnSync('node', [SCRIPT, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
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

/**
 * `3pino/kit` v0.1.0, and `3pino/app` 1.0.0 pinning it, then bumped to 1.1.0 an hour ago. `tag(name, minutes)` tags kit
 * that many minutes after the bump.
 */
function releasing(t) {
  const f = fixture(t);
  const { app, git, write, commit, run } = f;
  const kit = join(dirname(app), 'kit.git');
  const bumped = Math.floor(Date.now() / 1000) - 3600;
  const at = (minutes) => ({ GIT_COMMITTER_DATE: `${bumped + minutes * 60} +0000` });
  git(kit, 'tag', '-d', 'v0.2.0');
  const tag = (name, minutes, { annotated = true } = {}) =>
    annotated ? git(kit, at(minutes), 'tag', '-a', name, '-m', name) : git(kit, 'tag', name);
  const bump = (version, minutes) => {
    write(app, 'package.json', `{ "version": "${version}" }\n`);
    git(app, 'add', '-A');
    git(app, at(minutes), 'commit', '-q', '-m', version);
  };
  return { ...f, kit, at, tag, bump };
}

test('a tag made after the version bump only warns while that version is published', (t) => {
  const { app, git, write, commit, run, at, tag, bump } = releasing(t);
  bump('1.1.0', 0);
  tag('v0.2.0', 5);
  for (const [args, env] of [[[], {}], [['--strict'], {}], [['--strict'], { GITHUB_REF: 'refs/tags/v1.1.0' }]]) {
    const r = run(args, env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /3pino\/kit v0\.1\.0 -> v0\.2\.0 \(tagged after the version bump\)/);
  }

  // a later commit does not move the bump
  write(app, 'fix.txt', 'x\n');
  git(app, 'add', '-A');
  git(app, at(10), 'commit', '-q', '-m', 'fix');
  assert.equal(run(['--strict']).status, 0);

  // tagged: the tag build still counts from the bump, anything else does not (pins.yml)
  git(app, 'tag', '-a', 'v1.1.0', '-m', 'v1.1.0');
  assert.equal(run(['--strict'], { GITHUB_REF: 'refs/tags/v1.1.0' }).status, 0);
  assert.equal(run(['--strict']).status, 1);
  assert.equal(run().status, 1);
  commit(app, 'after the release');
  assert.equal(run(['--strict']).status, 1);
});

test('a tag made before the version bump still fails', (t) => {
  const { app, git, write, run, tag, bump } = releasing(t);
  bump('1.1.0', 0);
  // one before the bump is enough, whatever came after
  tag('v0.2.0', -5);
  tag('v0.3.0', 5);
  const r = run(['--strict']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /v0\.1\.0 -> v0\.3\.0/);
  assert.doesNotMatch(r.stdout, /tagged after/);

  write(app, 'Cargo.toml', pin('v0.2.0'));
  git(app, 'commit', '-qam', 'take it in');
  assert.equal(run(['--strict']).status, 0);
});

test('tag times that cannot be trusted fail', (t) => {
  const { kit, git, write, app, run, tag, bump, at } = releasing(t);
  bump('1.1.0', 0);
  const fails = () => {
    const r = run(['--strict']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    git(kit, 'tag', '-d', 'v0.2.0');
  };
  // within the margin of the clocks
  tag('v0.2.0', 0.5);
  fails();
  // later than now
  tag('v0.2.0', 120);
  fails();
  // a lightweight tag has the time of its commit, which is older than the tag
  git(kit, at(-30), 'commit', '-q', '--allow-empty', '-m', 'old');
  tag('v0.2.0', 0, { annotated: false });
  fails();

  // a bump that is not committed has no time
  tag('v0.2.0', 5);
  write(app, 'package.json', '{ "version": "1.2.0" }\n');
  assert.equal(run(['--strict']).status, 1);
});

test('the time of the bump is when it reached the branch', (t) => {
  const { app, git, write, run, tag, bump, at } = releasing(t);
  // committed on a branch before the tag, merged after it
  git(app, 'checkout', '-q', '-b', 'bump');
  bump('1.1.0', -20);
  git(app, 'checkout', '-q', 'main');
  git(app, at(10), 'merge', '-q', '--no-ff', '-m', 'merge', 'bump');
  tag('v0.2.0', 5);
  assert.equal(run(['--strict']).status, 1);

  // a kept commit date (rebase --committer-date-is-author-date) does not put the bump before its parent
  write(app, 'fix.txt', 'x\n');
  git(app, 'add', '-A');
  git(app, at(20), 'commit', '-q', '-m', 'newer base');
  bump('1.2.0', -40);
  assert.equal(run(['--strict']).status, 1);
});

test('a shallow checkout is deepened to find the bump', (t) => {
  const { app, git, write, run, tag, bump, at } = releasing(t);
  bump('1.1.0', 0);
  write(app, 'fix.txt', 'x\n');
  git(app, 'add', '-A');
  git(app, at(10), 'commit', '-q', '-m', 'fix');
  git(app, 'tag', '-a', 'v1.1.0', '-m', 'v1.1.0');
  tag('v0.2.0', 5);
  const clone = join(dirname(app), 'shallow');
  git(dirname(app), 'clone', '-q', '--depth=1', '--branch', 'v1.1.0', 'https://github.com/3pino/app.git', clone);
  assert.equal(git(clone, 'rev-parse', '--is-shallow-repository').trim(), 'true');
  const r = run(['--strict'], { GITHUB_REF: 'refs/tags/v1.1.0' }, clone);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /tagged after the version bump/);
});

/**
 * `3pino/app` pinning kit v0.1.0 (behind v0.2.0, which is older than every bump), released as 1.1.0-beta.1 on the
 * branch `release`. `publish(version, kit)` commits a version that pins that kit; with `tag`, it tags it too.
 */
function fromBeta(t) {
  const f = fixture(t);
  const { app, git, write, commit } = f;
  git(app, 'checkout', '-q', '-b', 'release');
  const publish = (version, kit = 'v0.1.0', { tag = false } = {}) => {
    write(app, 'package.json', `{ "version": "${version}" }\n`);
    write(app, 'Cargo.toml', pin(kit));
    write(app, '.github/workflows/ci.yml', `      - run: npx -p github:3pino/kit#${kit} check\n`);
    commit(app, version);
    if (tag) git(app, 'tag', '-a', `v${version}`, '-m', version);
  };
  // read from the beta's tree too
  write(app, 'assets/logo.bin', 'a\0b\n');
  write(app, 'assets/empty', '');
  publish('1.1.0-beta.1', 'v0.1.0', { tag: true });
  return { ...f, publish };
}

test('a stable version with the pins of its beta only warns about pins that are behind', (t) => {
  const { app, git, write, commit, run, publish } = fromBeta(t);
  publish('1.1.0');
  const passes = (args, env, cwd) => {
    const r = run(args, env, cwd);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Cargo\.toml:1: 3pino\/kit v0\.1\.0 -> v0\.2\.0 \(same pins as v1\.1\.0-beta\.1\)/);
    assert.match(r.stdout, /2 pin\(s\) are behind, but the pins are those of v1\.1\.0-beta\.1\. A warning only\./);
    return r;
  };
  // the CI of a branch: one commit, no tags
  const shallow = (name) => {
    const clone = join(dirname(app), name);
    git(dirname(app), 'clone', '-q', '--depth=1', '--no-tags', '--branch', 'release', 'https://github.com/3pino/app.git', clone);
    assert.equal(git(clone, 'tag', '-l').trim(), '');
    return clone;
  };

  // before the tag: the push of the branch and of the tag (check-push), and the CI of the branch
  assert.match(passes([], { GITHUB_ACTIONS: 'true' }).stdout, /::warning file=Cargo\.toml,line=1::.*same pins/);
  passes(['--strict']);
  passes([], {}, shallow('before'));

  // tagged: the CI of the tag and release.yml, and the CI of the branch that runs after the tag push
  git(app, 'tag', '-a', 'v1.1.0', '-m', 'v1.1.0');
  passes([], { GITHUB_REF: 'refs/tags/v1.1.0' });
  passes(['--strict'], { GITHUB_REF: 'refs/tags/v1.1.0' });
  passes([]);
  passes(['--strict'], {}, shallow('after'));

  // the release is over
  write(app, 'fix.txt', 'x\n');
  commit(app, 'after the release');
  const later = run(['--strict']);
  assert.equal(later.status, 1, later.stdout + later.stderr);
  assert.doesNotMatch(later.stdout, /same pins/);
});

test('a stable version whose pins are not those of its last beta fails', (t) => {
  const { app, git, commit, run, publish } = fromBeta(t);
  const kit = join(dirname(app), 'kit.git');
  const fails = (difference) => {
    const r = run(['--strict']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /same pins/);
    if (difference) assert.match(r.stdout, difference);
    else assert.doesNotMatch(r.stdout, /are not those of/);
  };
  commit(kit, 'three');
  git(kit, 'tag', 'v0.4.0');

  publish('1.1.0', 'v0.2.0');
  fails(/The pins are not those of v1\.1\.0-beta\.1: 3pino\/kit v0\.1\.0 there, v0\.2\.0 here\./);

  // only the last beta counts
  publish('1.1.0-beta.2', 'v0.2.0', { tag: true });
  publish('1.1.0', 'v0.1.0');
  fails(/The pins are not those of v1\.1\.0-beta\.2: 3pino\/kit v0\.2\.0 there, v0\.1\.0 here\./);

  // a beta is not released from a beta, nor a version without one
  publish('1.1.0-beta.3', 'v0.2.0');
  fails();
  publish('1.2.0', 'v0.2.0');
  fails();
});

test('the other checks fail with the pins of the beta too', (t) => {
  const { app, git, write, commit, run, publish } = fromBeta(t);
  write(app, 'web/package.json', '{ "dependencies": { "kit": "github:3pino/kit#v0.1.0" } }\n');
  write(app, 'web/package-lock.json', '{ "packages": { "node_modules/kit": { "version": "0.0.9" } } }\n');
  publish('1.1.0-beta.2', 'v0.1.0', { tag: true });
  publish('1.1.0');
  const r = run(['--strict']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /web\/package-lock\.json: kit is 0\.0\.9, but web\/package\.json pins v0\.1\.0/);
  assert.match(r.stdout, /same pins as v1\.1\.0-beta\.2/);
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
