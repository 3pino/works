// The Rust part of check-push: runs the Linux clippy and tests of ci.yml on a commit, on this PC (no dependencies).
//
// - Only the workspaces (and crates) that the pushed changes can affect.
// - Every output (checkout, target, temporary files) stays on a tmpfs: nothing compiled is written to a disk.
//   Only the sources of missing crates are written to CARGO_HOME.
// - Build scripts and tests run in a sandbox (bwrap): the file system is read-only, the home directories, /run and /tmp
//   are empty, and there is no network, so they cannot reach the user's files, D-Bus, display or running programs.
// - A reason that has nothing to do with the code (a missing library, little memory, ...) skips the check and says so.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { CI_FILE, checkOut, commandLines, isRelevant, parseYaml } from './check-push.mjs';

const GIB = 1024 ** 3;
/** What the outputs of all repositories may take; the repositories unused for the longest are removed first. */
export const LIMIT = 24 * GIB;
/** One repository over this starts again from nothing (old artifacts pile up in a target directory). */
const REPOSITORY_LIMIT = 8 * GIB;
/** Memory and tmpfs space that must be free to start. */
const MIN_FREE = 16 * GIB;
const TIMEOUT_MINUTES = 40;
const LOCK_WAIT_SECONDS = 3600;
const TMPFS_MAGIC = 0x01021994;
const TARGET = 'x86_64-unknown-linux-gnu';

// ---- ci.yml ----------------------------------------------------------------------------------------------------------

const FLAGS = new Set(['--workspace', '--all-targets', '--locked', '--lib', '--bins', '--tests', '--no-default-features', '--all-features']);
const VALUES = new Set(['-p', '--package', '--features', '--manifest-path']);

/** `cargo clippy ...` or `cargo test ...` with only known arguments: { tool, args, manifest }, else null. */
export function cargoCommand(line, dir) {
  const words = line.split(/\s+/);
  const [cargo, tool, ...rest] = words;
  if (cargo !== 'cargo' || (tool !== 'clippy' && tool !== 'test') || /[;&|<>`$(){}'"\\]/.test(line)) return null;
  const args = [];
  let manifest = 'Cargo.toml';
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--') {
      const after = rest.slice(i);
      if (tool !== 'clippy' || after.join(' ') !== '-- -D warnings') return null;
      args.push(...after);
      break;
    }
    if (FLAGS.has(rest[i])) args.push(rest[i]);
    else if (VALUES.has(rest[i]) && rest[i + 1] !== undefined) {
      if (rest[i] === '--manifest-path') manifest = rest[++i];
      else args.push(rest[i], rest[++i]);
    } else return null;
  }
  return { tool, args, manifest: posix.join(dir, manifest) };
}

/**
 * The Rust checks of the Linux jobs of a workflow: { commands: [{ job, tool, args, manifest }], diffs: [{ job, paths }],
 * unknown: [line] }. A `tauri build --no-bundle` of 3pino/works' tauri-build becomes `cargo check` when nothing else
 * compiles its crate. Steps under a condition other than `runner.os == 'Linux'` are not run.
 */
export function rustSteps(workflow) {
  const commands = [];
  const diffs = [];
  const unknown = [];
  const builds = [];
  for (const [job, def] of Object.entries(workflow.jobs ?? {})) {
    const runsOn = `${def?.['runs-on']} ${def?.['runs-on']?.includes?.('matrix.') ? JSON.stringify(def.strategy?.matrix) : ''}`;
    if (def?.if !== undefined || !/ubuntu/.test(runsOn)) continue;
    for (const step of def.steps ?? []) {
      if (/^3pino\/works\/\.github\/actions\/tauri-build@/.test(step?.uses ?? '') && step.with?.job === 'desktop-check') {
        builds.push({ job, tool: 'check', args: ['--locked'], manifest: posix.join(step.with['project-path'] ?? '.', 'src-tauri/Cargo.toml') });
      }
      if (typeof step?.run !== 'string') continue;
      const lines = commandLines(step.run);
      const dir = step['working-directory'] ?? def.defaults?.run?.['working-directory'] ?? workflow.defaults?.run?.['working-directory'] ?? '.';
      // a step for another OS is not part of the Linux job
      if (/^(\$\{\{ *)?runner\.os *== *'(Windows|macOS)'( *\}\})?$/.test(step.if)) continue;
      const conditional = step.if !== undefined && !/^(\$\{\{ *)?runner\.os *== *'Linux'( *\}\})?$/.test(step.if);
      for (const line of lines) {
        const diff = /^git diff --exit-code ((?:[\w./-]+ ?)+)$/.exec(line);
        if (diff && !conditional) diffs.push({ job, paths: diff[1].trim().split(' ').map((p) => posix.join(dir, p)) });
        if (!/^cargo (clippy|test)\b/.test(line)) continue;
        const command = cargoCommand(line, dir);
        if (conditional || !command) unknown.push(line);
        else commands.push({ job, ...command });
      }
    }
  }
  const seen = new Set();
  const all = [...commands, ...builds.filter((b) => !commands.some((c) => c.manifest === b.manifest))].filter((c) => {
    const key = JSON.stringify([c.tool, c.args, c.manifest]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { commands: all, diffs, unknown };
}

// ---- which crates ----------------------------------------------------------------------------------------------------

const under = (file, dir) => dir === '' || file === dir || file.startsWith(`${dir}/`);

/**
 * The command narrowed to the crates the changes can affect, or null when they cannot affect it.
 * `workspace` = { root, packages: [{ name, dir, member, deps: [name], includes: [file] }] }, paths relative to the repository.
 * `changed` = null: everything.
 */
export function affected(command, changed, workspace) {
  if (changed === null) return command;
  const { root, packages } = workspace;
  const global = (f) =>
    f === CI_FILE ||
    f === posix.join(root, 'Cargo.toml') ||
    f === posix.join(root, 'Cargo.lock') ||
    /(^|\/)(\.cargo\/[^/]+|rust-toolchain(\.toml)?)$/.test(f);
  const touched = new Set();
  let everything = false;
  for (const file of changed) {
    if (global(file)) everything = true;
    for (const p of packages) if (p.includes.includes(file)) touched.add(p.name);
    // Kotlin and Swift of the plugins, and documents and images, do not reach cargo
    if (!isRelevant(file)) continue;
    const owner = packages.filter((p) => under(file, p.dir)).sort((a, b) => b.dir.length - a.dir.length)[0];
    if (owner && !/(^|\/)(android|ios)\//.test(owner.dir ? file.slice(owner.dir.length + 1) : file)) touched.add(owner.name);
  }
  if (everything) return command;
  if (touched.size === 0) return null;
  if (!command.args.includes('--workspace')) return command;
  if (packages.some((p) => !p.member && touched.has(p.name))) return command;
  // the crates that depend on a changed one
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of packages) {
      if (!touched.has(p.name) && p.deps.some((d) => touched.has(d))) {
        touched.add(p.name);
        grew = true;
      }
    }
  }
  const names = packages.filter((p) => p.member && touched.has(p.name)).map((p) => p.name).sort();
  if (names.length === packages.filter((p) => p.member).length) return command;
  return { ...command, args: command.args.flatMap((a) => (a === '--workspace' ? names.flatMap((n) => ['-p', n]) : [a])) };
}

function rustFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === 'target' || e.name === 'node_modules' || e.name === '.git' ? [] : rustFiles(join(dir, e.name));
    return e.name.endsWith('.rs') ? [join(dir, e.name)] : [];
  });
}

/** The workspace of a manifest: its members, and the local crates they depend on. */
function readWorkspace(tree, manifest, cargo) {
  const rel = (p) => relative(tree, p).split(sep).join('/');
  const metadata = (m) => JSON.parse(cargo(['metadata', '--no-deps', '--offline', '--format-version', '1', '--manifest-path', m]));
  const first = metadata(join(tree, manifest));
  const found = new Map();
  const queue = [];
  const add = (p, member) => {
    const dir = rel(dirname(p.manifest_path));
    if (found.has(dir)) return;
    const local = p.dependencies.filter((d) => d.path && !rel(d.path).startsWith('..'));
    found.set(dir, { name: p.name, dir, member, deps: local.map((d) => d.name), includes: [] });
    queue.push(...local.map((d) => d.path));
  };
  for (const p of first.packages) add(p, true);
  while (queue.length > 0) {
    const path = queue.pop();
    if (found.has(rel(path))) continue;
    const p = metadata(join(path, 'Cargo.toml')).packages.find((x) => dirname(x.manifest_path) === path);
    if (p) add(p, false);
  }
  for (const p of found.values()) {
    for (const file of rustFiles(join(tree, p.dir))) {
      for (const [, target] of readFileSync(file, 'utf8').matchAll(/\binclude(?:_str|_bytes)?!\(\s*"([^"]+)"/g)) {
        p.includes.push(rel(resolve(dirname(file), target)));
      }
    }
  }
  return { root: rel(first.workspace_root), packages: [...found.values()] };
}

// ---- the failures that are not the code's ----------------------------------------------------------------------------

/** Why a failed cargo run says nothing about the code, or null. */
export function environmentReason(output) {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  let m;
  if ((m = /The system library `([^`]+)` required by/.exec(text))) return `この PC にライブラリ ${m[1]} がありません`;
  if ((m = /(?:unable to find library|cannot find) -l(\S+)/.exec(text))) return `この PC にライブラリ ${m[1]} がありません`;
  if (/pkg-config.*(could not be run|command could not be found)|failed to find tool|is `cmake` not installed/i.test(text)) return 'この PC にビルドの道具がありません';
  if (/No space left on device/.test(text)) return '出力を置く tmpfs がいっぱいです';
  if (/signal: 9\b|SIGKILL/.test(text)) return 'コンパイラが強制終了されました（メモリ不足）';
  if (/requires rustc [\d.]+ or newer|is not supported by the following packages?:|requires a newer version of Cargo/i.test(text)) return 'この PC の Rust が古い版です';
  if ((m = /^.*Read-only file system.*$/m.exec(text))) return `隔離した環境では書けない場所が必要です（${m[0].trim().slice(0, 300)}）`;
  return null;
}

/** Why a failed `cargo fetch` says nothing about the code, or null. */
export function fetchReason(output) {
  return /Couldn't resolve|Could not resolve|failed to (download|connect)|network|timed out|Connection (reset|refused)|SSL|spurious/i.test(output)
    ? '依存 crate を取得できません（ネットワーク）'
    : null;
}

// ---- the machine -----------------------------------------------------------------------------------------------------

const onTmpfs = (path) => {
  try {
    return statfsSync(path).type === TMPFS_MAGIC;
  } catch {
    return false;
  }
};

/** The directory for all outputs, on a tmpfs, or null. */
export function outputRoot(env) {
  const root = resolve(env.CHECK_PUSH_RUST_DIR || `/dev/shm/check-push-rust-${process.getuid()}`);
  let parent = root;
  while (!existsSync(parent)) parent = dirname(parent);
  if (!onTmpfs(parent)) return null;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return onTmpfs(root) && statSync(root).uid === process.getuid() ? realpathSync(root) : null;
}

function freeMemory() {
  const m = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
  return m ? Number(m[1]) * 1024 : Infinity;
}

const size = (path) => {
  try {
    return Number(execFileSync('du', ['-s', '--block-size=1', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\t')[0]);
  } catch (e) {
    // du fails on the unreadable work directory of an overlay, but still prints the total
    return Number(`${e.stdout ?? ''}`.split('\t')[0]) || 0;
  }
};

/** overlayfs leaves a directory without any permission in its work directory, which would stop the removal. */
function removeOutputs(dir) {
  for (const source of ['registry', 'git']) {
    const work = join(dir, 'overlay', `${source}.work`, 'work');
    if (existsSync(work)) chmodSync(work, 0o700);
  }
  rmSync(dir, { recursive: true, force: true });
}

/** Removes the outputs of the repositories used the longest ago until all fit in `limit`. `keep` goes last. */
export function evict(root, keep, limit = LIMIT, measure = size) {
  const entries = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const dir = join(root, e.name);
      const stamp = join(dir, 'used');
      return { dir, bytes: measure(dir), used: dir === keep ? Infinity : existsSync(stamp) ? statSync(stamp).mtimeMs : 0 };
    })
    .sort((a, b) => a.used - b.used);
  let total = entries.reduce((sum, e) => sum + e.bytes, 0);
  for (const e of entries) {
    if (total <= limit) break;
    removeOutputs(e.dir);
    total -= e.bytes;
  }
  return total;
}

/**
 * Takes the lock that lets one Rust check run at a time. A child holds it with flock and ends when this process does,
 * however it ends. Resolves to the release function, or null after waiting too long.
 */
export function lock(file, waiting = () => {}, seconds = LOCK_WAIT_SECONDS) {
  const hold = (args) =>
    new Promise((done) => {
      const child = spawn('flock', [...args, file, 'sh', '-c', 'echo locked; exec cat >/dev/null'], { stdio: ['pipe', 'pipe', 'ignore'] });
      child.on('error', () => done(null));
      child.on('close', () => done(null));
      child.stdout.once('data', () =>
        done(
          () =>
            new Promise((closed) => {
              child.on('close', closed);
              child.stdin.end();
            }),
        ),
      );
    });
  return hold(['-n']).then((release) => {
    if (release) return release;
    waiting();
    return hold(['-w', String(seconds)]);
  });
}

// ---- toolchain -------------------------------------------------------------------------------------------------------

const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;

/** The installed toolchain to use: the CI's version (the latest stable), else the newest that has clippy. */
export function chooseToolchain(installed, latest) {
  const usable = installed.filter((t) => t.clippy);
  return usable.find((t) => t.version === latest) ?? usable.sort((a, b) => (newer(a.version, b.version) ? -1 : 1))[0] ?? null;
}

const output = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26, ...options });

function installedToolchains(env, rustupHome) {
  return output('rustup', ['toolchain', 'list'], { env })
    .split('\n')
    .map((l) => l.split(' ')[0])
    .filter(Boolean)
    .map((name) => {
      try {
        const version = output('rustc', [`+${name}`, '-V'], { env: { ...env, RUSTUP_AUTO_INSTALL: '0' } }).split(' ')[1];
        return { name, version, clippy: existsSync(join(rustupHome, 'toolchains', name, 'bin', 'cargo-clippy')) };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** The version of the latest stable Rust (what `dtolnay/rust-toolchain@stable` installs), or null. */
function latestStable(root) {
  const file = join(root, 'stable-version');
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < 6 * 3600_000) return readFileSync(file, 'utf8');
  try {
    const manifest = output('curl', ['-fsSL', '-m', '15', 'https://static.rust-lang.org/dist/channel-rust-stable.toml']);
    const version = /\[pkg\.rustc\]\s*\nversion = "([\d.]+)/.exec(manifest)?.[1] ?? null;
    if (version) writeFileSync(file, version);
    return version;
  } catch {
    return null;
  }
}

// ---- running ---------------------------------------------------------------------------------------------------------

/**
 * The arguments of bwrap: the system read-only, the user's places empty, no network, only `writable` of the real disk
 * and memory can be written. `/` is a new directory of the user rather than a bind of the real one: the real root
 * would appear owned by nobody, which code that checks the owners of parent directories (dev-ipc) rejects.
 */
export function sandbox({ writable, cargoHome, rustupHome, env }) {
  const args = ['--unshare-all', '--die-with-parent', '--new-session'];
  const empty = ['home', 'root', 'run', 'tmp', 'mnt', 'media'];
  for (const e of readdirSync('/', { withFileTypes: true })) {
    if (e.name === 'dev' || e.name === 'proc' || empty.includes(e.name)) continue;
    if (e.isSymbolicLink()) args.push('--symlink', readlinkSync(`/${e.name}`), `/${e.name}`);
    else if (e.isDirectory()) args.push('--ro-bind-try', `/${e.name}`, `/${e.name}`);
  }
  args.push('--dev', '/dev', '--proc', '/proc');
  for (const name of empty) args.push('--tmpfs', `/${name}`);
  for (const dir of ['/var/tmp', homedir()]) if (existsSync(dir)) args.push('--tmpfs', realpathSync(dir));
  for (const dir of [rustupHome, join(cargoHome, 'bin'), join(cargoHome, 'config.toml')]) {
    if (existsSync(dir)) args.push('--ro-bind', realpathSync(dir), dir);
  }
  // The sources of the crates: build scripts of tauri plugins write into them. The writes go to an overlay kept beside
  // the target (cargo does not run those build scripts again), never to the real CARGO_HOME.
  for (const source of ['registry', 'git']) {
    const dir = join(cargoHome, source);
    if (!existsSync(dir)) continue;
    const upper = join(writable, 'overlay', source);
    const work = join(writable, 'overlay', `${source}.work`);
    mkdirSync(upper, { recursive: true });
    mkdirSync(work, { recursive: true });
    args.push('--overlay-src', realpathSync(dir), '--overlay', upper, work, dir);
  }
  args.push('--bind', writable, writable, '--clearenv', '--dir', '/tmp/home', '--perms', '0700', '--dir', '/tmp/run');
  for (const [k, v] of Object.entries(env)) args.push('--setenv', k, v);
  return args;
}

/** Runs a command at low priority. Resolves to { ok, output, timedOut }. */
function run(command, args, options) {
  return new Promise((done) => {
    const chunks = [];
    const child = spawn('nice', ['-n', '19', 'ionice', '-c', '3', command, ...args], { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, TIMEOUT_MINUTES * 60_000);
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    child.on('error', (e) => chunks.push(Buffer.from(`${e.message}\n`)));
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ ok: code === 0, output: Buffer.concat(chunks).toString('utf8'), timedOut });
    });
  });
}

/** tauri's build script and `generate_context!` need the files a build of the front end and of the sidecars would make. */
export function placeholders(tree, files) {
  for (const file of files.filter((f) => /(^|\/)tauri\.conf\.json$/.test(f))) {
    const dir = join(tree, dirname(file));
    const read = (name) => {
      try {
        return JSON.parse(readFileSync(join(dir, name), 'utf8'));
      } catch {
        return {};
      }
    };
    const base = read('tauri.conf.json');
    const linux = read('tauri.linux.conf.json');
    const inside = (p) => {
      const path = resolve(dir, p);
      return path.startsWith(`${tree}${sep}`) ? path : null;
    };
    const front = linux.build?.frontendDist ?? base.build?.frontendDist;
    if (typeof front === 'string' && !front.includes('://') && inside(front)) mkdirSync(inside(front), { recursive: true });
    for (const bin of linux.bundle?.externalBin ?? base.bundle?.externalBin ?? []) {
      const path = inside(`${bin}-${TARGET}`);
      if (!path || existsSync(path)) continue;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '#!/bin/sh\nexit 1\n');
      chmodSync(path, 0o755);
    }
  }
}

const label = (c) => `cargo ${c.tool} ${c.args.join(' ')}${c.manifest === 'Cargo.toml' ? '' : `（${posix.dirname(c.manifest)}）`}`;

/**
 * Checks the Rust of one commit. `changed` (null: everything) narrows the workspaces and crates.
 * Resolves to { ran, failures: [{ label, output }], skipped: [reason], toolchain } (toolchain: what was used, or null).
 */
export async function checkRust({ source, name, commit, changed, env, log = (line) => console.error(line) }) {
  const result = { ran: 0, failures: [], skipped: [], toolchain: null };
  const skip = (reason) => {
    result.skipped.push(reason);
    return result;
  };
  if (process.env.GITHUB_ACTIONS) return result;
  if (changed !== null && !changed.some(isRelevant)) return result;
  let ci;
  try {
    ci = output('git', ['--git-dir', source.commonDir, 'show', `${commit}:${CI_FILE}`], { env });
  } catch {
    return result;
  }
  const { commands, diffs, unknown } = rustSteps(parseYaml(ci));
  if (commands.length === 0 && unknown.length === 0) return result;
  if (env.CHECK_PUSH_RUST === '0') return skip('CHECK_PUSH_RUST=0 が指定されています');
  if (process.platform !== 'linux') return skip('Linux 以外では動かしません');

  const root = outputRoot(env);
  if (!root) return skip('出力を置く場所が tmpfs ではありません');
  const cargoHome = env.CARGO_HOME || join(homedir(), '.cargo');
  const rustupHome = env.RUSTUP_HOME || join(homedir(), '.rustup');
  try {
    output('bwrap', ['--unshare-all', '--ro-bind', '/', '/', 'true']);
  } catch {
    return skip('隔離に使う bwrap が使えません');
  }

  const release = await lock(join(root, 'lock'), () => log('別の Rust の検査が終わるのを待っています'));
  if (!release) return skip('別の Rust の検査が終わりません');
  // CI's umask: tests check the permissions of the directories and files they make
  const umask = process.umask(0o022);
  try {
    const dir = join(root, name);
    if (existsSync(dir) && size(dir) > REPOSITORY_LIMIT) removeOutputs(dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'used'), '');
    evict(root, dir);
    if (freeMemory() < MIN_FREE || statfsSync(root).bavail * statfsSync(root).bsize < MIN_FREE) {
      return skip(`空きメモリが ${MIN_FREE / GIB} GiB 未満です`);
    }

    const tree = join(dir, 'tree');
    checkOut(source, tree, commit, env);
    const files = output('git', ['ls-files', '-z'], { cwd: tree, env }).split('\0').filter(Boolean);
    const present = commands.filter((c) => files.includes(c.manifest));
    if (present.length === 0) return result;

    let toolchain;
    let latest;
    try {
      latest = latestStable(root);
      toolchain = chooseToolchain(installedToolchains(env, rustupHome), latest);
    } catch {
      toolchain = null;
    }
    if (!toolchain) return skip('clippy の入った Rust がありません（rustup component add clippy）');
    const outside = { ...env, RUSTUP_TOOLCHAIN: toolchain.name, RUSTUP_AUTO_INSTALL: '0', CARGO_TARGET_DIR: join(dir, 'target') };
    const cargo = (args) => output('cargo', args, { cwd: tree, env: outside });

    // which crates the changes can affect
    const workspaces = new Map();
    const todo = [];
    for (const command of present) {
      if (!workspaces.has(command.manifest)) {
        try {
          workspaces.set(command.manifest, readWorkspace(tree, command.manifest, cargo));
        } catch (e) {
          workspaces.set(command.manifest, null);
          result.failures.push({ label: `cargo metadata（${command.manifest}）`, output: `${e.stderr ?? e.message}` });
        }
      }
      const workspace = workspaces.get(command.manifest);
      const narrowed = workspace && affected(command, changed, workspace);
      if (narrowed) todo.push(narrowed);
    }
    if (todo.length === 0) return result;
    result.toolchain = latest && latest !== toolchain.version ? `${toolchain.version}。CI は ${latest}` : toolchain.version;
    for (const line of unknown) result.skipped.push(`対応していないコマンドです: ${line}`);
    log(`Rust の検査を始めます（${result.toolchain}）`);

    // the sources of missing crates, outside the sandbox (cargo fetch runs no code of them)
    const unfetched = new Set();
    for (const manifest of new Set(todo.map((c) => c.manifest))) {
      const locked = todo.some((c) => c.manifest === manifest && c.args.includes('--locked'));
      const fetched = await run('cargo', ['fetch', '--target', TARGET, '--manifest-path', manifest, ...(locked ? ['--locked'] : [])], { cwd: tree, env: outside });
      if (fetched.ok) continue;
      unfetched.add(manifest);
      const reason = fetched.timedOut ? '依存 crate の取得が時間内に終わりません' : fetchReason(fetched.output);
      if (reason) result.skipped.push(reason);
      else result.failures.push({ label: `cargo fetch（${manifest}）`, output: fetched.output });
    }

    placeholders(tree, files);
    const jobs = String(Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2))));
    const inside = {
      PATH: `${join(cargoHome, 'bin')}:/usr/local/bin:/usr/bin:/bin`,
      HOME: '/tmp/home',
      TMPDIR: '/tmp',
      XDG_RUNTIME_DIR: '/tmp/run',
      LANG: 'C.UTF-8',
      CI: 'true',
      CARGO_HOME: cargoHome,
      RUSTUP_HOME: rustupHome,
      RUSTUP_TOOLCHAIN: toolchain.name,
      RUSTUP_AUTO_INSTALL: '0',
      CARGO_TARGET_DIR: join(dir, 'target'),
      CARGO_BUILD_JOBS: jobs,
      RUST_TEST_THREADS: jobs,
      CARGO_INCREMENTAL: '0',
      CARGO_PROFILE_DEV_DEBUG: '0',
      CARGO_PROFILE_TEST_DEBUG: '0',
      CARGO_NET_OFFLINE: 'true',
    };
    const box = sandbox({ writable: dir, cargoHome, rustupHome, env: inside });
    const tested = new Set();
    // clippy (and check) first: they report compile errors soonest
    for (const command of [...todo].sort((a, b) => (a.tool === 'test') - (b.tool === 'test'))) {
      if (unfetched.has(command.manifest)) continue;
      const args = [command.tool, '--manifest-path', command.manifest, ...command.args];
      const ran = await run('bwrap', [...box, '--chdir', tree, 'cargo', ...args], { env });
      if (ran.ok) {
        result.ran++;
        if (command.tool === 'test') tested.add(command.job);
        continue;
      }
      const reason = ran.timedOut ? `${TIMEOUT_MINUTES} 分で終わりません` : environmentReason(ran.output);
      if (reason) result.skipped.push(`${label(command)}: ${reason}`);
      else result.failures.push({ label: label(command), output: ran.output });
    }
    // generated files that must be committed (written by the tests)
    for (const diff of diffs.filter((d) => tested.has(d.job))) {
      try {
        output('git', ['diff', '--exit-code', '--stat', '--', ...diff.paths], { cwd: tree, env });
        result.ran++;
      } catch (e) {
        result.failures.push({ label: `git diff --exit-code ${diff.paths.join(' ')}`, output: `試験が書き直したファイルがコミットされていません\n${e.stdout}` });
      }
    }
    evict(root, dir);
    return result;
  } catch (e) {
    // the check itself broke (not a failure of cargo): say so, and do not stop the push
    return skip(`Rust の検査を実行できません: ${e.stderr?.toString().trim() || e.message}`);
  } finally {
    process.umask(umask);
    await release();
  }
}

/** The lines of `check-push --list`. */
export function listRust(ciText) {
  const { commands, unknown } = rustSteps(parseYaml(ciText));
  return [...commands.map(label), ...unknown.map((l) => `${l}（対応していないため動かさない）`)];
}
