import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { changedFiles, cleanEnv, commandKind, isRelevant, parseYaml, plan, pushedRefs, pushedVersionTags, runSteps, takeSlot } from './check-push.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'check-push.mjs');
const WORKS = 'npx --yes -p github:3pino/works#v1.2.3';

const packages = (map) => ({ read: (d) => map[d] ?? null, workspaces: () => Object.keys(map).filter((d) => d.startsWith('packages/')) });
const noPackages = packages({});

test('ci.yml: working-directory, job and workflow defaults, block scalars', () => {
  const yaml = parseYaml(`
name: CI
on:
  push:
    branches: [main] # comment
defaults:
  run:
    working-directory: web
jobs:
  a:
    runs-on: ubuntu-26.04
    steps:
    - uses: actions/checkout@v7
      with:
        node-version: 24
    - run: npm test   # trailing comment
    - name: own directory
      working-directory: "tool"
      run: |
        # a comment
        node --test a.test.mjs

        node --test \\
          b.test.mjs
  b:
    if: github.ref == 'refs/heads/wip'
    defaults:
      run:
        working-directory: app
    steps:
      - run: npm run check
      - run: >
          echo one
          two
`);
  assert.deepEqual(yaml.on.push, { branches: '[main]' });
  assert.deepEqual(
    runSteps(yaml).map((s) => [s.job, s.dir, s.script, s.skip]),
    [
      ['a', 'web', 'npm test', null],
      ['a', 'tool', '# a comment\nnode --test a.test.mjs\n\nnode --test \\\n  b.test.mjs', null],
      ['b', 'app', 'npm run check', 'conditional'],
      ['b', 'app', 'echo one two', 'conditional'],
    ],
  );
});

test('only commands known to need no compilation are accepted', () => {
  const kind = (line) => commandKind(line, '.', noPackages);
  for (const line of [`${WORKS} check-docs`, `${WORKS} check-app fixplor`, `${WORKS} release-version check`, 'node scripts/check-typos.mjs']) {
    assert.equal(kind(line), 'works', line);
  }
  assert.equal(kind('node --test scripts/*.test.mjs'), 'test');
  assert.equal(kind('npx svelte-check'), 'test');
  assert.equal(kind('npx vitest run'), 'test');
  assert.equal(kind('node scripts/works-apps.mjs --check'), 'light');
  assert.equal(kind('bash -n scripts/a.sh'), 'light');
  for (const line of [
    'cargo test --locked',
    'cargo clippy -- -D warnings',
    'gradle --no-daemon nativeCallTest',
    './windows/index/build.ps1',
    'npm run build',
    'npm run build:plugin',
    'npm ci && cargo build',
    'node scripts/prepare-cli.mjs --stub',
    'node --test a.test.mjs; cargo build',
    'node --test $(cargo metadata)',
    'npx tauri build',
    'npx --yes some-package',
    `${WORKS} make-app-icons`,
    `${WORKS} release-version bump 1.0.0`,
    `${WORKS} check-pins --fix`,
    'npm run check:plugin -- --dist',
    'mkdir dist',
    'git diff --exit-code a',
  ]) {
    assert.equal(kind(line), null, line);
  }
});

test('npm scripts are followed into package.json, workspaces included', () => {
  const pkg = packages({
    '.': { scripts: { check: 'svelte-check --tsconfig ./tsconfig.json && npm run check --workspaces', test: 'vitest run && npm test --workspaces', 'check:rust': 'cargo check', 'check:pre': 'tsc --noEmit', 'precheck:pre': 'tauri build', loop: 'npm run loop' } },
    'packages/kit': { scripts: { check: 'svelte-check', test: 'vitest run' } },
  });
  assert.equal(commandKind('npm run check', '.', pkg), 'test');
  assert.equal(commandKind('npm test', '.', pkg), 'test');
  for (const line of ['npm run check:rust', 'npm run check:pre', 'npm run check:missing', 'npm run loop']) {
    assert.equal(commandKind(line, '.', pkg), null, line);
  }
  assert.equal(commandKind('npm test', 'nowhere', pkg), null);
});

test('plan: one unknown command rules out its step, npm ci is setup, repeats run once', () => {
  const { run, skipped } = plan(
    `
jobs:
  a:
    steps:
      - run: npm ci
      - run: ${WORKS} check-pins
      - run: |
          node --test a.test.mjs
          cargo test
      - run: node --test a.test.mjs
      - run: node --test a.test.mjs
      - run: node --test b.test.mjs
        env:
          NEEDS: '1'
      - run: node --test c.test.mjs
        shell: pwsh
      - run: node --test c.test.mjs
        shell: pwsh
`,
    noPackages,
  );
  assert.deepEqual(run.map((c) => [c.script, c.kind, c.cache]), [
    [`${WORKS} check-pins`, 'works', false],
    ['node --test a.test.mjs', 'test', true],
  ]);
  assert.deepEqual(skipped.map((c) => c.reason), ['not a known check', 'needs environment variables', 'shell: pwsh']);
});

test('tags and deletions are not checked', () => {
  const sha = 'a'.repeat(40);
  const zero = '0'.repeat(40);
  const input = [
    `refs/tags/v1 ${sha} refs/tags/v1 ${zero}`,
    `(delete) ${zero} refs/heads/old ${sha}`,
    `refs/heads/main ${sha} refs/heads/main ${zero}`,
    '',
  ].join('\n');
  assert.deepEqual(pushedRefs(input).map((r) => r.remoteRef), ['refs/heads/main']);
});

test('only new or moved version tags are checked as a release', () => {
  const sha = 'a'.repeat(40);
  const zero = '0'.repeat(40);
  const input = [
    `refs/tags/v1.2.3 ${sha} refs/tags/v1.2.3 ${zero}`,
    `refs/tags/v1.2.4-beta.1 ${sha} refs/tags/v1.2.4-beta.1 ${zero}`,
    `refs/tags/plugin-fixplor-v1.0.0 ${sha} refs/tags/plugin-fixplor-v1.0.0 ${zero}`,
    `(delete) ${zero} refs/tags/v1.0.0 ${sha}`,
    `refs/heads/main ${sha} refs/heads/main ${zero}`,
  ].join('\n');
  assert.deepEqual(pushedVersionTags(input).map((t) => t.name), ['v1.2.3', 'v1.2.4-beta.1']);
});

test('a push without changes is not checked; an unknown remote commit counts every file', () => {
  const zero = '0'.repeat(40);
  const ref = (remoteSha) => ({ localSha: 'l', remoteSha });
  assert.equal(changedFiles(ref('r'), 'origin', () => ''), null);
  assert.equal(changedFiles(ref(zero), 'origin', () => ''), null);
  assert.deepEqual(changedFiles(ref('r'), 'origin', (a) => (a[0] === 'diff' ? null : 'a.ts\0b.md\0')), ['a.ts', 'b.md']);
});

test('documents and images alone do not need type checks and tests', () => {
  for (const f of ['README.md', 'docs/a.png', 'icon.svg', 'LICENSE']) assert.equal(isRelevant(f), false, f);
  for (const f of ['a.ts', 'a.svelte', 'a.css', 'app/package-lock.json', '.github/workflows/ci.yml', 'src-tauri/a.rs', 'A.kt']) {
    assert.equal(isRelevant(f), true, f);
  }
});

test('the children get neither git repository variables nor what an outer npx adds', () => {
  const env = cleanEnv({
    GIT_DIR: '/x',
    GIT_INDEX_FILE: '/x/index',
    GIT_WORK_TREE: '/x',
    GIT_CONFIG_KEY_0: 'core.bare',
    GIT_SSH_COMMAND: 'ssh',
    npm_config_call: 'x',
    npm_config_package: 'x',
    npm_config_registry: 'https://example.com',
    PATH: ['/a/node_modules/.bin', '/usr/bin'].join(process.platform === 'win32' ? ';' : ':'),
  });
  assert.deepEqual(env, { GIT_SSH_COMMAND: 'ssh', npm_config_registry: 'https://example.com', PATH: '/usr/bin' });
});

test('concurrent runs use separate checkouts; a lock of a dead process is taken over', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'check-push-slot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = takeSlot(dir);
  const second = takeSlot(dir);
  assert.notEqual(first.dir, second.dir);
  first.release();
  writeFileSync(join(dir, '0', 'lock'), '999999999');
  assert.equal(takeSlot(dir).dir, first.dir);
});

// ---- the hook with real git ------------------------------------------------------------------------------------------

/** A repository with works' hooks/pre-push, a bare remote, and an `npx` that runs this checkout's check-push. */
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'check-push-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { ...cleanEnv(process.env), CHECK_PUSH_CACHE: join(base, 'cache'), GIT_CONFIG_GLOBAL: join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  delete env.NODE_TEST_CONTEXT; // the fixture's `node --test` must report its own exit code
  writeFileSync(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = t\n\temail = t@example.com\n');
  const bin = join(base, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npx'), `#!/bin/sh\n[ -z "$GIT_DIR$GIT_INDEX_FILE$GIT_WORK_TREE" ] || exit 9\nwhile [ "$1" != check-push ]; do shift; done\nshift\nexec node '${SCRIPT}' "$@"\n`);
  chmodSync(join(bin, 'npx'), 0o755);
  env.PATH = `${bin}:${env.PATH}`;
  env.RUN_LOG = join(base, 'runs');

  const repo = join(base, 'repo');
  const remote = join(base, 'remote.git');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(base, 'init', '-q', '--bare', remote);
  git(base, 'init', '-q', '-b', 'main', repo);
  git(repo, 'remote', 'add', 'origin', remote);
  const write = (cwd, file, text) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  write(repo, '.githooks/pre-push', readFileSync(join(ROOT, 'hooks', 'pre-push'), 'utf8'));
  chmodSync(join(repo, '.githooks', 'pre-push'), 0o755);
  git(repo, 'config', 'core.hooksPath', '.githooks');
  write(repo, '.github/workflows/ci.yml', 'jobs:\n  a:\n    steps:\n      - run: npm ci\n        working-directory: app\n      - run: npm test\n        working-directory: app\n      - run: cargo build\n');
  write(repo, 'app/package.json', '{ "name": "app", "version": "1.0.0", "scripts": { "test": "node --test" } }\n');
  write(repo, 'app/package-lock.json', '{ "name": "app", "version": "1.0.0", "lockfileVersion": 3, "requires": true, "packages": { "": { "name": "app", "version": "1.0.0" } } }\n');
  // Fails when git's variables reach it, or when a git command in another directory would act on this repository
  write(
    repo,
    'app/a.test.mjs',
    `import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { value } from './value.mjs';
test('value', () => {
  appendFileSync(process.env.RUN_LOG, 'run\\n');
  for (const k of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) assert.equal(process.env[k], undefined, k);
  const dir = mkdtempSync(tmpdir() + '/inner-');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(dir + '/x', 'x');
  execFileSync('git', ['add', 'x'], { cwd: dir });
  rmSync(dir, { recursive: true });
  assert.equal(value, 1);
});
`,
  );
  write(repo, 'app/value.mjs', 'export const value = 1;\n');
  const commit = (cwd, message) => {
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', message);
  };
  commit(repo, 'first');
  const push = (cwd, ...args) => spawnSync('git', ['push', ...args], { cwd, env, encoding: 'utf8' });
  return { base, repo, remote, env, git, write, commit, push };
}

const posixOnly = { skip: process.platform === 'win32' };

test('hook: a failing check stops the push, from the main checkout and from a worktree, and both stay intact', posixOnly, (t) => {
  const { base, repo, git, write, commit, push } = fixture(t);
  const worktree = join(base, 'worktree');
  git(repo, 'worktree', 'add', '-q', '-b', 'topic', worktree);

  for (const [cwd, branch] of [[repo, 'main'], [worktree, 'topic']]) {
    write(cwd, `${branch}.mjs`, 'export {};\n');
    commit(cwd, branch);
    const ok = push(cwd, 'origin', branch);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout + ok.stderr, /pre-push check: passed/);

    write(cwd, 'app/value.mjs', 'export const value = 2;\n');
    commit(cwd, 'break');
    write(cwd, 'uncommitted.txt', 'mine\n');
    const before = git(cwd, 'status', '--porcelain') + git(cwd, 'ls-files', '-s');
    const bad = push(cwd, 'origin', branch);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /pre-push check: failed \(checks: 1\)/);
    assert.match(bad.stderr, /✗ npm test \(app\)/);
    assert.match(bad.stderr, /to run again: npx .* check-push/);
    assert.equal(git(cwd, 'status', '--porcelain') + git(cwd, 'ls-files', '-s'), before);
    assert.equal(readFileSync(join(cwd, 'uncommitted.txt'), 'utf8'), 'mine\n');
    assert.equal(existsSync(join(cwd, 'app', 'node_modules')), false);
    assert.notEqual(git(cwd, 'rev-parse', 'HEAD'), git(cwd, 'rev-parse', `origin/${branch}`));
    rmSync(join(cwd, 'uncommitted.txt'));
    git(cwd, 'reset', '-q', '--hard', 'HEAD~1');
  }
  assert.equal(git(repo, 'config', '--get', 'core.bare').trim(), 'false');
});

test('hook: the pushed commit is checked, not the working tree; a passed tree is not run again', posixOnly, (t) => {
  const { repo, env, git, write, push } = fixture(t);
  const runs = () => readFileSync(env.RUN_LOG, 'utf8').split('\n').filter(Boolean).length;
  write(repo, 'app/value.mjs', 'export const value = 2;\n'); // not committed
  const first = push(repo, 'origin', 'main');
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout + first.stderr, /passed \(checks: 1, \d+ s; not run: 1\)/);
  assert.equal(runs(), 1);

  // the same tree on another branch passes from the record
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'same tree');
  assert.equal(push(repo, 'origin', 'HEAD:other').status, 0);
  assert.equal(runs(), 1);

  // tags, deletions and nothing new run nothing
  git(repo, 'tag', 'v1');
  for (const args of [['origin', 'v1'], ['origin', ':other'], ['origin', 'HEAD:other2']]) {
    const res = push(repo, ...args);
    assert.equal(res.status, 0, res.stderr);
  }
});

test('by hand: exit codes, and only documents changed leave the tests out', posixOnly, (t) => {
  const { repo, env, git, write, commit, push } = fixture(t);
  const run = (...args) => spawnSync('node', [SCRIPT, ...args], { cwd: repo, env, encoding: 'utf8' });
  assert.equal(run().status, 0);
  assert.match(run('--list').stdout, /checks to run\n {2}npm test \(app\)\nnot run\n {2}cargo build/);
  assert.equal(run('nothing').status, 2);
  assert.equal(push(repo, 'origin', 'main').status, 0);
  write(repo, 'README.md', 'text\n');
  commit(repo, 'docs');
  const docs = push(repo, 'origin', 'main');
  assert.match(docs.stdout + docs.stderr, /passed \(checks: 0,.*type checks and tests left out/);
  write(repo, 'app/value.mjs', 'export const value = 2;\n');
  commit(repo, 'break');
  assert.equal(run().status, 1);
  assert.equal(git(repo, 'status', '--porcelain'), '');
});
