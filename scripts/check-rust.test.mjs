import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import './check-push.mjs';
import { affected, chooseToolchain, environmentReason, evict, fetchReason, lock, placeholders, rustSteps, sandbox } from './check-rust.mjs';
import { parseYaml } from './check-push.mjs';

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'check-rust-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('ci.yml: clippy and tests of the Linux jobs, tauri build --no-bundle as cargo check', () => {
  const { commands, diffs, unknown } = rustSteps(
    parseYaml(`
jobs:
  linux:
    runs-on: ubuntu-26.04
    steps:
      - run: cargo test --workspace
      - run: cargo clippy --workspace --all-targets -- -D warnings
      - run: git diff --exit-code app/a.ts app/b.ts
      - run: cargo build --locked
  matrix:
    strategy:
      matrix:
        os: [ubuntu-26.04, windows-latest]
    runs-on: \${{ matrix.os }}
    steps:
      - uses: 3pino/works/.github/actions/tauri-build@v1.0.0
        with:
          job: desktop-check
          project-path: app
      - uses: 3pino/works/.github/actions/tauri-build@v1.0.0
        with:
          job: desktop-check
          project-path: tool
      - run: cargo test --locked
        working-directory: app/src-tauri
      - run: cargo clippy --manifest-path cli/Cargo.toml --locked
        if: runner.os == 'Linux'
      - run: cargo test -p windows-only
        if: runner.os == 'Windows'
      - run: cargo test -- --ignored
  windows:
    runs-on: windows-latest
    steps:
      - run: cargo test -p w
  promote:
    if: github.ref == 'refs/heads/wip'
    runs-on: ubuntu-26.04
    steps:
      - run: cargo test -p p
`),
  );
  assert.deepEqual(
    commands.map((c) => [c.tool, c.args.join(' '), c.manifest]),
    [
      ['test', '--workspace', 'Cargo.toml'],
      ['clippy', '--workspace --all-targets -- -D warnings', 'Cargo.toml'],
      ['test', '--locked', 'app/src-tauri/Cargo.toml'],
      ['clippy', '--locked', 'cli/Cargo.toml'],
      ['check', '--locked', 'tool/src-tauri/Cargo.toml'],
    ],
  );
  assert.deepEqual(diffs, [{ job: 'linux', paths: ['app/a.ts', 'app/b.ts'] }]);
  assert.deepEqual(unknown, ['cargo test -- --ignored']);
});

test('only the crates the changes can affect', () => {
  const crate = (name, deps = [], extra = {}) => ({ name, dir: `crates/${name}`, member: true, deps, includes: [], ...extra });
  const workspace = { root: '', packages: [crate('base'), crate('mid', ['base']), crate('top', ['mid'], { includes: ['docs/top.md'] }), crate('other')] };
  const command = { tool: 'test', args: ['--workspace'], manifest: 'Cargo.toml' };
  const args = (changed) => affected(command, changed, workspace)?.args.join(' ') ?? null;
  assert.equal(args(['crates/mid/src/lib.rs']), '-p mid -p top');
  assert.equal(args(['crates/other/tests/data.json']), '-p other');
  assert.equal(args(['docs/top.md']), '-p top');
  assert.equal(args(['crates/base/src/lib.rs']), '-p base -p mid -p top');
  assert.equal(args(['Cargo.lock']), '--workspace');
  assert.equal(args(['.github/workflows/ci.yml']), '--workspace');
  assert.equal(args(null), '--workspace');
  assert.equal(args(['web/a.ts', 'README.md', 'crates/mid/README.md', 'crates/mid/android/A.kt']), null);
});

test('reasons that are not the code', () => {
  assert.match(environmentReason('The system library `gtk+-3.0` required by crate `gtk-sys` was not found.'), /gtk\+-3\.0/);
  assert.match(environmentReason('rust-lld: error: unable to find library -lxdo'), /xdo/);
  assert.match(environmentReason('(signal: 9, SIGKILL: kill)'), /メモリ/);
  assert.equal(environmentReason('error[E0308]: mismatched types'), null);
  assert.match(fetchReason("Couldn't resolve host name"), /ネットワーク/);
  assert.equal(fetchReason('error: the lock file needs to be updated but --locked was passed'), null);
});

test('the toolchain of the CI, else the newest with clippy', () => {
  const t = (version, clippy = true) => ({ name: version, version, clippy });
  assert.equal(chooseToolchain([t('1.9.0'), t('1.100.1')], '1.9.0').version, '1.9.0');
  assert.equal(chooseToolchain([t('1.95.0'), t('1.100.1'), t('1.101.0', false)], '1.101.0').version, '1.100.1');
  assert.equal(chooseToolchain([t('1.95.0', false)], '1.101.0'), null);
});

test('tauri: empty front end and stub sidecars', (t) => {
  const tree = temp(t);
  mkdirSync(join(tree, 'app', 'src-tauri'), { recursive: true });
  writeFileSync(join(tree, 'app', 'src-tauri', 'tauri.conf.json'), '{"build":{"frontendDist":"../dist"},"bundle":{"externalBin":["binaries/core","../../../outside"]}}');
  placeholders(tree, ['app/src-tauri/tauri.conf.json']);
  assert.ok(existsSync(join(tree, 'app', 'dist')));
  assert.ok(existsSync(join(tree, 'app', 'src-tauri', 'binaries', 'core-x86_64-unknown-linux-gnu')));
});

test('the outputs of the repository unused the longest are removed first', (t) => {
  const root = temp(t);
  for (const [i, name] of ['old', 'new', 'current'].entries()) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, 'used'), '');
    utimesSync(join(root, name, 'used'), 1000 + i, 1000 + i);
  }
  assert.equal(evict(root, join(root, 'current'), 20, () => 10), 20);
  assert.deepEqual(['old', 'new', 'current'].map((n) => existsSync(join(root, n))), [false, true, true]);
});

const linux = { skip: process.platform !== 'linux' };

test('one run at a time; the lock of a killed process is free', linux, async (t) => {
  const file = join(temp(t), 'lock');
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `import '${new URL('./check-push.mjs', import.meta.url)}';import { lock } from '${new URL('./check-rust.mjs', import.meta.url)}';await lock(${JSON.stringify(file)});console.log('held');`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((done) => holder.stdout.once('data', done));
  let waited = false;
  const next = lock(file, () => {
    waited = true;
    holder.kill('SIGKILL');
  });
  const release = await next;
  assert.ok(waited && release);
  await release();
});

test('the sandbox empties the home, /run and /tmp and cuts the network', linux, (t) => {
  const writable = temp(t);
  assert.ok(statSync(writable).isDirectory());
  const args = sandbox({ writable, cargoHome: '/nowhere', rustupHome: '/nowhere', env: { A: 'b' } });
  for (const want of ['--unshare-all', '--clearenv']) assert.ok(args.includes(want), want);
  for (const dir of ['/home', '/run', '/tmp']) assert.equal(args[args.indexOf(dir) - 1], '--tmpfs', dir);
  assert.ok(!args.includes('--share-net'));
});
