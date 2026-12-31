import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import './check-push.mjs';
import {
  checkRust,
  chooseToolchain,
  crateDirs,
  environmentReason,
  evict,
  fetchReason,
  freshTree,
  installedToolchains,
  lock,
  makeRoom,
  outputRoot,
  outsideFiles,
  placeholders,
  planRust,
  prepare,
  reaches,
  removeOutputs,
  rustSteps,
  sandbox,
  treeGit,
} from './check-rust.mjs';
import { cleanEnv, parseYaml } from './check-push.mjs';

const linux = { skip: process.platform !== 'linux' };

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'check-rust-'));
  t.after(() => removeOutputs(dir));
  return dir;
};

const write = (dir, file, text = '') => {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), text);
};

/** A repository with one commit of `files`, as checkRust's `source`. */
function repository(t, files) {
  const dir = join(temp(t), 'repo');
  const env = { ...cleanEnv(process.env), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, env, encoding: 'utf8' }).trim();
  mkdirSync(dir);
  git('init', '-q');
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  return { dir, env, git, source: { commonDir: join(dir, '.git'), origin: null }, commit: git('rev-parse', 'HEAD') };
}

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

test('only the workspaces the changes reach', () => {
  const manifests = {
    'core/Cargo.toml': '[package]\nname = "core"',
    'tool/src-tauri/Cargo.toml': '[package]\nname = "tool"\n[dependencies]\ncore = { path = "../../core" }\n[workspace]',
    'other/Cargo.toml': '[package]\nname = "other"',
  };
  const crates = crateDirs('tool/src-tauri/Cargo.toml', Object.keys(manifests), (f) => manifests[f]);
  assert.deepEqual(crates.sort(), ['core', 'tool/src-tauri']);
  // a virtual manifest is not a crate: the files beside it reach nothing
  const root = { 'Cargo.toml': '[workspace]\nmembers = ["crates/a"]', 'crates/a/Cargo.toml': '[package]' };
  assert.deepEqual(crateDirs('Cargo.toml', Object.keys(root), (f) => root[f]), ['crates/a']);

  const outside = outsideFiles(
    [
      ['core/src/lib.rs', 'include_str!("../../docs/a.md")'],
      ['tool/src-tauri/src/a.rs', 'concat!(env!("CARGO_MANIFEST_DIR"), "/../b.json")'],
    ],
    crates,
  );
  const reached = (...changed) => reaches('tool/src-tauri/Cargo.toml', changed, crates, outside);
  for (const file of ['core/src/lib.rs', 'tool/src-tauri/tests/data.json', 'docs/a.md', 'tool/b.json', 'tool/src-tauri/Cargo.lock', '.github/workflows/ci.yml']) {
    assert.ok(reached('web/a.ts', file), file);
  }
  for (const file of ['web/a.ts', 'other/src/lib.rs', 'README.md', 'core/README.md', 'core/android/A.kt']) assert.ok(!reached(file), file);
  assert.ok(reaches('Cargo.toml', null, [], []));

  // a test that reads a directory or a file from its crate's directory
  const read = outsideFiles(
    [
      ['core/src/deep/tests.rs', 'Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/settings.jsonc")'],
      ['core/src/tests.rs', 'join("../fixtures/").join(name); join("../.."); join("../")'],
    ],
    ['core'],
  );
  const changes = (file) => reaches('core/Cargo.toml', [file], ['core'], read);
  for (const file of ['examples/settings.jsonc', 'fixtures/a/b.txt']) assert.ok(changes(file), file);
  for (const file of ['web/a.ts', 'README.md', 'examples/other']) assert.ok(!changes(file), file);
});

test('a change under a generated directory is checked', (t) => {
  const { source, commit, env } = repository(t, {
    '.github/workflows/ci.yml':
      'jobs:\n  a:\n    runs-on: ubuntu-26.04\n    steps:\n      - run: cargo test\n      - run: git diff --exit-code app/protocol/\n',
    'Cargo.toml': '[workspace]\nmembers = ["core"]\n',
    'core/Cargo.toml': '[package]\nname = "core"\n',
  });
  const todo = (file) => planRust({ source, commit, changed: [file], env })?.todo.length ?? 0;
  assert.equal(todo('app/protocol/a.ts'), 1);
  assert.equal(todo('app/other.ts'), 0);
});

test('looking at the toolchains never installs one', linux, (t) => {
  const bin = temp(t);
  const fake = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n[ "$RUSTUP_AUTO_INSTALL" = 0 ] || exit 9\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  fake('rustup', 'echo "1.0.0-x (default)"');
  fake('rustc', 'echo "rustc 1.0.0 (abc)"');
  assert.deepEqual(installedToolchains({ PATH: `${bin}:${process.env.PATH}` }, '/nowhere'), [{ name: '1.0.0-x', version: '1.0.0', clippy: false }]);
});

test('a workflow with only unsupported cargo steps is reported as unchecked, a push without Rust is not', async (t) => {
  const { source, commit, env } = repository(t, {
    '.github/workflows/ci.yml': 'jobs:\n  a:\n    runs-on: ubuntu-26.04\n    steps:\n      - run: cargo test -- --ignored\n',
    'Cargo.toml': '[package]\nname = "a"\n',
    'src/lib.rs': '',
    'web/a.ts': '',
  });
  const actions = process.env.GITHUB_ACTIONS;
  delete process.env.GITHUB_ACTIONS;
  t.after(() => actions !== undefined && (process.env.GITHUB_ACTIONS = actions));
  const check = (changed) => checkRust({ source, name: 'a', commit, changed, env, root: join(temp(t), 'out') });
  assert.deepEqual((await check(['src/lib.rs'])).skipped, ['unsupported command: cargo test -- --ignored']);
  assert.deepEqual((await check(['docs/a.md'])).skipped, []);
});

test('reasons that are not the code', () => {
  assert.match(environmentReason('The system library `gtk+-3.0` required by crate `gtk-sys` was not found.'), /gtk\+-3\.0/);
  assert.match(environmentReason('rust-lld: error: unable to find library -lxdo'), /xdo/);
  assert.match(environmentReason('(signal: 9, SIGKILL: kill)'), /memory/);
  assert.equal(environmentReason('error[E0308]: mismatched types'), null);
  assert.match(fetchReason("Couldn't resolve host name"), /network/);
  assert.equal(fetchReason('error: the lock file needs to be updated but --locked was passed'), null);
  assert.match(fetchReason('error: No space left on device (os error 28)'), /tmpfs/);
  assert.match(environmentReason("bwrap: Can't make overlay mount"), /sandbox/);
  assert.match(environmentReason('error: linker `cc` not found'), /build tool/);
  const newer = 'error[E0658]: use of unstable library feature\nerror: unknown lint: `clippy::new_one`\nerror: could not compile `a`';
  assert.match(environmentReason(newer, { otherVersion: true }), /differs from the one of CI/);
  assert.equal(environmentReason(newer), null);
  assert.equal(environmentReason(`${newer}\nerror[E0308]: mismatched types`, { otherVersion: true }), null);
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

test('the sandbox empties the home, /run and /tmp with a limit, and cuts the network', linux, (t) => {
  const dir = temp(t);
  const args = sandbox({ dir, cargoHome: '/nowhere', rustupHome: '/nowhere', env: { A: 'b' } });
  for (const want of ['--unshare-all', '--clearenv']) assert.ok(args.includes(want), want);
  for (const path of ['/home', '/run', '/tmp']) assert.deepEqual([args[args.indexOf(path) - 3], args[args.indexOf(path) - 1]], ['--size', '--tmpfs'], path);
  assert.ok(!args.includes('--share-net'));
});

// ---- the attacks of the review: what runs in the sandbox must not reach what runs outside ------------------------------

const noSandbox =
  process.platform !== 'linux' || spawnSync('bwrap', ['--unshare-all', '--ro-bind', '/', '/', 'true']).status !== 0
    ? { skip: 'bwrap is not usable here' }
    : {};

/** A repository's directory as checkRust leaves it, a victim outside it, and `sh` run in the sandbox. */
function attack(t) {
  const { source, commit, env } = repository(t, { 'a.txt': 'a\n' });
  const base = temp(t);
  const dir = join(base, 'repo');
  const victim = join(base, 'victim');
  write(victim, 'precious', 'keep\n');
  const cargoHome = join(base, 'cargo');
  write(cargoHome, 'registry/source', 's\n');
  prepare(dir);
  const tree = freshTree(source, dir, commit, env);
  const box = sandbox({ dir, cargoHome, rustupHome: '/nowhere', env: { PATH: '/usr/bin:/bin' } });
  const sh = (script) => spawnSync('bwrap', [...box, '--chdir', tree, 'sh', '-c', script], { encoding: 'utf8' });
  // the tree, the target and the sources are writable as before
  const ok = sh(`touch new '${join(dir, 'target')}/built' '${join(cargoHome, 'registry')}/generated'`);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(!existsSync(join(cargoHome, 'registry', 'generated')));
  return { source, commit, env, dir, tree, victim, cargoHome, sh };
}

test('attack 1: git config of the tree cannot be written', noSandbox, (t) => {
  const { tree, sh } = attack(t);
  const before = readFileSync(join(tree, '.git', 'config'), 'utf8');
  for (const script of [`git config core.fsmonitor 'touch /x'`, 'echo x >> .git/config', 'mv .git moved', 'rm -f .git/config']) {
    assert.notEqual(sh(script).status, 0, script);
  }
  assert.equal(readFileSync(join(tree, '.git', 'config'), 'utf8'), before);
});

test('attack 2: the tree cannot be replaced with a link', noSandbox, (t) => {
  const { dir, tree, victim, sh } = attack(t);
  assert.notEqual(sh(`cd / && mv '${tree}' '${tree}.old' && ln -s '${victim}' '${tree}'`).status, 0);
  assert.ok(lstatSync(join(dir, 'tree')).isDirectory());
});

test('attack 3: the overlay of the sources is not there to replace', noSandbox, (t) => {
  const { dir, victim, sh } = attack(t);
  assert.notEqual(sh(`rmdir '${dir}/overlay/registry' 2>/dev/null; mv '${dir}/overlay/registry' '${dir}/x' && ln -s '${victim}' '${dir}/overlay/registry'`).status, 0);
  assert.ok(lstatSync(join(dir, 'overlay', 'registry')).isDirectory());
});

test('attack 4: a link at `used` stays in the sandbox', noSandbox, (t) => {
  const { dir, victim, sh } = attack(t);
  sh(`ln -sf '${victim}/precious' '${dir}/used'`);
  assert.ok(lstatSync(join(dir, 'used')).isFile());
  prepare(dir);
  assert.equal(readFileSync(join(victim, 'precious'), 'utf8'), 'keep\n');
});

test('links found in the outputs are removed, never followed', linux, (t) => {
  const base = temp(t);
  const victim = join(base, 'victim');
  write(victim, 'precious', 'keep\n');
  for (const [link, target] of [['tree', victim], ['overlay/registry', victim], ['used', join(victim, 'precious')], ['target', victim], ['', victim]]) {
    const dir = join(base, `repo-${link.replace('/', '-') || 'self'}`);
    mkdirSync(join(dir, link, '..'), { recursive: true });
    symlinkSync(target, join(dir, link));
    prepare(dir);
    assert.ok(lstatSync(dir).isDirectory() && lstatSync(join(dir, 'used')).isFile(), link);
    assert.deepEqual(readdirSync(victim), ['precious'], link);
    assert.equal(readFileSync(join(victim, 'precious'), 'utf8'), 'keep\n', link);
  }
  symlinkSync(victim, join(base, 'root'));
  assert.equal(outputRoot(join(base, 'root')), null);
});

test('git outside runs no fsmonitor of the tree; a tree with a left index.lock is made anew', linux, (t) => {
  const { source, commit, env } = repository(t, { 'a.txt': 'a\n' });
  const dir = temp(t);
  const tree = freshTree(source, dir, commit, env);
  const ran = join(dir, 'ran');
  writeFileSync(join(dir, 'hook'), `#!/bin/sh\ntouch '${ran}'\n`);
  chmodSync(join(dir, 'hook'), 0o755);
  execFileSync('git', ['config', 'core.fsmonitor', join(dir, 'hook')], { cwd: tree, env });
  treeGit(tree, ['diff', '--exit-code'], env);
  freshTree(source, dir, commit, env);
  assert.ok(!existsSync(ran));
  writeFileSync(join(tree, '.git', 'index.lock'), '');
  writeFileSync(join(tree, 'a.txt'), 'changed\n');
  freshTree(source, dir, commit, env);
  assert.equal(readFileSync(join(tree, 'a.txt'), 'utf8'), 'a\n');
});

test('old outputs are removed to make room, also those without permissions, and links are not followed', linux, (t) => {
  const root = temp(t);
  const outside = temp(t);
  chmodSync(outside, 0o500);
  for (const name of ['old', 'current']) write(root, `${name}/target/locked/file`, 'x');
  symlinkSync(outside, join(root, 'old', 'link'));
  chmodSync(join(root, 'old', 'target', 'locked'), 0);
  let asked = 0;
  assert.ok(makeRoom(root, join(root, 'current'), () => ++asked > 1));
  assert.deepEqual(readdirSync(root), ['current']);
  // the outputs about to be used again are never removed
  assert.ok(!makeRoom(root, join(root, 'current'), () => false));
  assert.deepEqual(readdirSync(root), ['current']);
  assert.equal(lstatSync(outside).mode & 0o777, 0o500);
});
