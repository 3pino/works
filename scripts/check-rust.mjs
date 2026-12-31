// The Rust part of check-push: runs the Linux clippy and tests of ci.yml on a commit, on this PC (no dependencies).
//
// - Only the workspaces that the pushed changes can reach.
// - Every output (checkout, target, temporary files) stays on a tmpfs: nothing compiled is written to a disk.
//   Only the sources of missing crates are written to CARGO_HOME.
// - Build scripts and tests run in a sandbox (bwrap): the file system is read-only, the home directories, /run and /tmp
//   are empty, and there is no network, so they cannot reach the user's files, D-Bus, display or running programs.
//   Of the outputs they can write only the checkout (not its .git) and the target. What runs outside the sandbox
//   trusts nothing else there: links are not followed, and git runs without fsmonitor and hooks.
// - A reason that has nothing to do with the code (a missing library, little memory, ...) skips the check and says so.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { CI_FILE, checkOut, commandLines, isRelevant, parseYaml } from './check-push.mjs';

const GIB = 1024 ** 3;
/** What the outputs of all repositories may take; the repositories unused for the longest are removed first. */
export const LIMIT = 24 * GIB;
/** One repository over this starts again from nothing (old artifacts pile up in a target directory). */
const REPOSITORY_LIMIT = 8 * GIB;
/** Memory and tmpfs space that must be free to start. */
const MIN_FREE = 16 * GIB;
/** The size of each tmpfs of the sandbox (/tmp, the empty home, ...). */
const SANDBOX_TMP = 4 * GIB;
const TIMEOUT_MINUTES = 10;
const LOCK_WAIT_SECONDS = 15 * 60;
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

// ---- what the changes reach ------------------------------------------------------------------------------------------

const under = (file, dir) => dir === '' || file === dir || file.startsWith(`${dir}/`);
const parent = (file) => (posix.dirname(file) === '.' ? '' : posix.dirname(file));

/**
 * The directories of the crates a manifest's workspace can build: the packages beside and below it, and those they
 * reach by `path =`. `files` = the files of the commit, `read(file)` = its text.
 */
export function crateDirs(manifest, files, read) {
  const manifests = new Set(files.filter((f) => posix.basename(f) === 'Cargo.toml'));
  const queue = [...manifests].filter((f) => under(f, parent(manifest)));
  const seen = new Set();
  const dirs = [];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = read(file);
    if (/^\[package\]/m.test(text)) dirs.push(parent(file));
    for (const [, path] of text.matchAll(/\bpath\s*=\s*"([^"]+)"/g)) {
      const target = posix.join(parent(file), path, 'Cargo.toml');
      if (manifests.has(target)) queue.push(target);
    }
  }
  return dirs;
}

/**
 * The files and directories outside their own that Rust sources name (`include_str!("../...")`,
 * `join("../examples")` and the like): [{ crate, target }]. `lines` = [[file, line]] of the sources that hold such a
 * literal. A relative path may start at the file's directory (include_str!) or at the crate's (tests run there), so
 * both count; one that holds a whole crate is left out, as it would count every file.
 */
export function outsideFiles(lines, crates) {
  const out = [];
  for (const [file, line] of lines) {
    const crate = crates.filter((d) => under(file, d)).sort((a, b) => b.length - a.length)[0];
    if (crate === undefined) continue;
    for (const [, literal] of line.matchAll(/"(\/?\.\.\/[^"]*)"/g)) {
      // "/.." follows env!("CARGO_MANIFEST_DIR")
      const bases = literal.startsWith('/') ? [crate] : [parent(file), crate];
      for (const target of new Set(bases.map((base) => posix.join(base, literal).replace(/\/$/, '')))) {
        if (/^(\.\.?)?(\/|$)/.test(target) || crates.some((d) => under(d, target))) continue;
        out.push({ crate, target });
      }
    }
  }
  return out;
}

/** Whether the changes (null: everything) can change what cargo does with a manifest. */
export function reaches(manifest, changed, crates, outside) {
  if (changed === null) return true;
  const base = parent(manifest);
  return changed.some(
    (f) =>
      f === CI_FILE ||
      f === posix.join(base, 'Cargo.toml') ||
      f === posix.join(base, 'Cargo.lock') ||
      /(^|\/)(\.cargo\/[^/]+|rust-toolchain(\.toml)?)$/.test(f) ||
      outside.some((o) => under(f, o.target) && crates.includes(o.crate)) ||
      // Kotlin and Swift of the plugins, and documents and images, do not reach cargo
      (isRelevant(f) && crates.some((d) => under(f, d) && !/(^|\/)(android|ios)\//.test(d ? f.slice(d.length + 1) : f))),
  );
}

// ---- the failures that are not the code's ----------------------------------------------------------------------------

/**
 * Why a failed cargo run says nothing about the code, or null. `otherVersion`: the Rust used here is not known to be
 * the CI's.
 */
export function environmentReason(output, { otherVersion = false } = {}) {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  let m;
  if (/^bwrap: /.test(text)) return `cannot start the sandbox (${text.split('\n')[0].slice(0, 200)})`;
  if ((m = /The system library `([^`]+)` required by/.exec(text))) return `this PC has no library ${m[1]}`;
  if ((m = /(?:unable to find library|cannot find) -l(\S+)/.exec(text))) return `this PC has no library ${m[1]}`;
  if (/pkg-config.*(could not be run|command could not be found)|failed to find tool|is `cmake` not installed|linker `[^`]+` not found|Unable to find libclang|Could not find `protoc`/i.test(text)) {
    return 'this PC has no build tool it needs';
  }
  if (/No space left on device/.test(text)) return 'the tmpfs for the outputs is full';
  if (/signal: 9\b|SIGKILL/.test(text)) return 'the compiler was killed (out of memory)';
  if (/requires rustc [\d.]+ or newer|is not supported by the following packages?:|requires a newer version of Cargo/i.test(text)) return 'the Rust of this PC is too old';
  if ((m = /^.*Read-only file system.*$/m.exec(text))) return `the sandbox is read-only where it needs to write (${m[0].trim().slice(0, 300)})`;
  if (/failed to lookup address information|Temporary failure in name resolution/.test(text)) return 'the sandbox has no network';
  if (otherVersion) {
    const errors = text.split('\n').filter((l) => /^error(\[E\d+\])?: /.test(l) && !/^error: (could not compile|aborting due)/.test(l));
    if (errors.length > 0 && errors.every((l) => /^error\[E0658\]|unknown lint|lint expectation is unfulfilled/.test(l))) {
      return 'the Rust of this PC differs from the one of CI';
    }
  }
  return null;
}

/** Why a failed `cargo fetch` says nothing about the code, or null. */
export function fetchReason(output) {
  return /Couldn't resolve|Could not resolve|failed to (download|connect)|network|timed out|Connection (reset|refused)|SSL|spurious/i.test(output)
    ? 'cannot fetch the crates (network)'
    : environmentReason(output);
}

// ---- the outputs -----------------------------------------------------------------------------------------------------

const onTmpfs = (path) => {
  try {
    return statfsSync(path).type === TMPFS_MAGIC;
  } catch {
    return false;
  }
};

const stat = (path) => lstatSync(path, { throwIfNoEntry: false });

/** The directory for all outputs, a real directory of this user on a tmpfs, or null. */
export function outputRoot(root) {
  let existing = root;
  while (!stat(existing)) existing = dirname(existing);
  if (stat(existing).isSymbolicLink() || !onTmpfs(existing)) return null;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const found = stat(root);
  return found.isDirectory() && found.uid === process.getuid() && onTmpfs(root) ? realpathSync(root) : null;
}

/** Removes a directory of the outputs, giving back the permissions that a test or overlayfs took. Follows no links. */
export function removeOutputs(path) {
  const open = (dir) => {
    chmodSync(dir, (lstatSync(dir).mode & 0o7777) | 0o700);
    for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) open(join(dir, e.name));
  };
  if (stat(path)?.isDirectory()) open(path);
  rmSync(path, { recursive: true, force: true });
}

const DIRECTORIES = ['tree', 'tree/.git', 'target', 'overlay', 'overlay/registry', 'overlay/registry.work', 'overlay/git', 'overlay/git.work'];

/**
 * A repository's directory, ready for use outside the sandbox: none of its parts is a link (or anything but what it
 * should be), else it starts again from nothing.
 */
export function prepare(dir) {
  const is = (path, kind) => !stat(path) || stat(path)[kind]();
  if (!is(dir, 'isDirectory') || !DIRECTORIES.every((d) => is(join(dir, d), 'isDirectory')) || !is(join(dir, 'used'), 'isFile')) {
    removeOutputs(dir);
  }
  mkdirSync(join(dir, 'target'), { recursive: true });
  writeFileSync(join(dir, 'used'), '');
}

/** Checks out `commit` in the repository's tree. A tree that cannot be (an index.lock left behind) is made anew. */
export function freshTree(source, dir, commit, env) {
  const tree = join(dir, 'tree');
  try {
    checkOut(source, tree, commit, env, []);
  } catch {
    removeOutputs(tree);
    checkOut(source, tree, commit, env, []);
  }
  return tree;
}

/** git in the tree after the sandbox has written it: nothing in there may make git run a program. */
export const treeGit = (tree, args, env) =>
  output('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: tree, env });

function freeSpace(root) {
  const m = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
  const tmpfs = statfsSync(root);
  return Math.min(m ? Number(m[1]) * 1024 : Infinity, tmpfs.bavail * tmpfs.bsize);
}

const size = (path) => {
  try {
    return Number(execFileSync('du', ['-s', '--block-size=1', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\t')[0]);
  } catch (e) {
    // du fails on the unreadable work directory of an overlay, but still prints the total
    return Number(`${e.stdout ?? ''}`.split('\t')[0]) || 0;
  }
};

/** The directories of the repositories in `root`, the one used the longest ago first and `keep` last. */
function repositories(root, keep) {
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const dir = join(root, e.name);
      return { dir, used: dir === keep ? Infinity : (stat(join(dir, 'used'))?.mtimeMs ?? 0) };
    })
    .sort((a, b) => a.used - b.used)
    .map((e) => e.dir);
}

/** Removes the outputs of the repositories used the longest ago until all fit in `limit`. `keep` goes last. */
export function evict(root, keep, limit = LIMIT, measure = size) {
  const entries = repositories(root, keep).map((dir) => ({ dir, bytes: measure(dir) }));
  let total = entries.reduce((sum, e) => sum + e.bytes, 0);
  for (const e of entries) {
    if (total <= limit) break;
    removeOutputs(e.dir);
    total -= e.bytes;
  }
  return total;
}

/** Removes the outputs of other repositories, the oldest first, until `enough()`. Returns whether it is. */
export function makeRoom(root, keep, enough) {
  for (const dir of repositories(root, keep)) {
    if (dir === keep || enough()) break;
    removeOutputs(dir);
  }
  return enough();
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

/**
 * The toolchains that are installed. Nothing here may install one: rustup does that by itself for a toolchain that a
 * command or a rust-toolchain file names, unless RUSTUP_AUTO_INSTALL is 0.
 */
export function installedToolchains(env, rustupHome) {
  const quiet = { ...env, RUSTUP_AUTO_INSTALL: '0' };
  return output('rustup', ['toolchain', 'list'], { env: quiet })
    .split('\n')
    .map((l) => l.split(' ')[0])
    .filter(Boolean)
    .map((name) => {
      try {
        const version = output('rustc', [`+${name}`, '-V'], { env: quiet }).split(' ')[1];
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
  const known = stat(file)?.isFile() ? statSync(file).mtimeMs : null;
  if (known !== null && Date.now() - known < 6 * 3600_000) return readFileSync(file, 'utf8');
  try {
    const manifest = output('curl', ['-fsSL', '-m', '15', 'https://static.rust-lang.org/dist/channel-rust-stable.toml']);
    const version = /\[pkg\.rustc\]\s*\nversion = "([\d.]+)/.exec(manifest)?.[1] ?? null;
    if (version) writeFileSync(file, version);
    return version;
  } catch {
    return known === null ? null : readFileSync(file, 'utf8');
  }
}

// ---- running ---------------------------------------------------------------------------------------------------------

/**
 * The arguments of bwrap: the system read-only, the user's places empty, no network. Of the outputs in `dir` only the
 * checkout (with a read-only .git) and the target are there and can be written. `/` is a new directory of the user
 * rather than a bind of the real one: the real root would appear owned by nobody, which code that checks the owners of
 * parent directories (dev-ipc) rejects.
 */
export function sandbox({ dir, cargoHome, rustupHome, env }) {
  const args = ['--unshare-all', '--die-with-parent', '--new-session'];
  const empty = ['home', 'root', 'run', 'tmp', 'mnt', 'media'];
  const tmpfs = (path) => args.push('--size', String(SANDBOX_TMP), '--tmpfs', path);
  for (const e of readdirSync('/', { withFileTypes: true })) {
    if (e.name === 'dev' || e.name === 'proc' || empty.includes(e.name)) continue;
    if (e.isSymbolicLink()) args.push('--symlink', readlinkSync(`/${e.name}`), `/${e.name}`);
    else if (e.isDirectory()) args.push('--ro-bind-try', `/${e.name}`, `/${e.name}`);
  }
  args.push('--dev', '/dev', '--proc', '/proc');
  tmpfs('/dev/shm');
  for (const name of empty) tmpfs(`/${name}`);
  for (const path of ['/var/tmp', homedir()]) if (existsSync(path)) tmpfs(realpathSync(path));
  for (const path of [rustupHome, join(cargoHome, 'bin'), join(cargoHome, 'config.toml')]) {
    if (existsSync(path)) args.push('--ro-bind', realpathSync(path), path);
  }
  // The sources of the crates: build scripts of tauri plugins write into them. The writes go to an overlay kept beside
  // the target (cargo does not run those build scripts again), never to the real CARGO_HOME.
  for (const source of ['registry', 'git']) {
    const path = join(cargoHome, source);
    if (!existsSync(path)) continue;
    const upper = join(dir, 'overlay', source);
    const work = join(dir, 'overlay', `${source}.work`);
    mkdirSync(upper, { recursive: true });
    mkdirSync(work, { recursive: true });
    args.push('--overlay-src', realpathSync(path), '--overlay', upper, work, path);
  }
  const tree = join(dir, 'tree');
  args.push('--bind', tree, tree, '--ro-bind', join(tree, '.git'), join(tree, '.git'));
  args.push('--bind', join(dir, 'target'), join(dir, 'target'), '--remount-ro', '/');
  args.push('--clearenv', '--dir', '/tmp/home', '--perms', '0700', '--dir', '/tmp/run');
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

const label = (c) => `cargo ${c.tool} ${c.args.join(' ')}${c.manifest === 'Cargo.toml' ? '' : ` (${posix.dirname(c.manifest)})`}`;

/**
 * What a commit's changes call for: { todo: [command], diffs, unknown: [line], files }, or null when nothing of Rust is
 * reached. Reads the repository only, so that a push without Rust neither waits for the lock nor needs memory.
 */
export function planRust({ source, commit, changed, env }) {
  const git = (...args) => output('git', ['--git-dir', source.commonDir, '-c', 'core.quotePath=false', ...args], { env });
  let ci;
  try {
    ci = git('show', `${commit}:${CI_FILE}`);
  } catch {
    return null;
  }
  const { commands, diffs, unknown } = rustSteps(parseYaml(ci));
  if (commands.length === 0 && unknown.length === 0) return null;
  const files = git('ls-tree', '-r', '--name-only', '-z', commit).split('\0').filter(Boolean);
  let lines = [];
  try {
    lines = git('grep', '-I', '--no-color', '-E', '"/?\\.\\./', commit, '--', '*.rs')
      .split('\n')
      .map((l) => /^[^:]+:([^:]+):(.*)$/.exec(l))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]);
  } catch {
    // git grep fails when nothing matches
  }
  const read = (file) => git('show', `${commit}:${file}`);
  const reached = (manifest) => {
    const crates = crateDirs(manifest, files, read);
    return reaches(manifest, changed, crates, outsideFiles(lines, crates));
  };
  const todo = commands.filter((c) => {
    if (!files.includes(c.manifest)) return false;
    // generated files that are checked after the tests of the job
    const generated = changed !== null && diffs.some((d) => d.job === c.job && d.paths.some((p) => changed.some((f) => under(f, p.replace(/\/$/, '')))));
    return (c.tool === 'test' && generated) || reached(c.manifest);
  });
  const others = unknown.length > 0 && (todo.length > 0 || reached('Cargo.toml')) ? unknown : [];
  return todo.length === 0 && others.length === 0 ? null : { todo, diffs, unknown: others, files };
}

/**
 * Checks the Rust of one commit. `changed` (null: everything) decides which workspaces are checked; `root` holds the
 * outputs. Resolves to { ran, failures: [{ label, output }], skipped: [reason], toolchain } (toolchain: what was used).
 */
export async function checkRust({ source, name, commit, changed, env, log = (line) => console.error(line), root = `/dev/shm/check-push-rust-${process.getuid?.()}` }) {
  const result = { ran: 0, failures: [], skipped: [], toolchain: null };
  const skip = (reason) => {
    result.skipped.push(reason);
    return result;
  };
  // the check itself broke (not a failure of cargo): say so, and do not stop the push
  const broken = (e) => skip(`cannot run the Rust check: ${e.stderr?.toString().trim() || e.message}`);
  if (process.env.GITHUB_ACTIONS) return result;
  let release;
  let umask;
  try {
    const plan = planRust({ source, commit, changed, env });
    if (!plan) return result;
    const { todo, diffs, files } = plan;
    for (const line of plan.unknown) result.skipped.push(`unsupported command: ${line}`);
    if (todo.length === 0) return result;
    if (env.CHECK_PUSH_RUST === '0') return skip('CHECK_PUSH_RUST=0 is set');
    if (process.platform !== 'linux') return skip('runs on Linux only');

    const base = outputRoot(root);
    if (!base) return skip('no tmpfs for the outputs');
    const cargoHome = env.CARGO_HOME || join(homedir(), '.cargo');
    const rustupHome = env.RUSTUP_HOME || join(homedir(), '.rustup');
    try {
      output('bwrap', ['--unshare-all', '--ro-bind', '/', '/', 'true']);
    } catch {
      return skip('cannot use bwrap for the sandbox');
    }

    release = await lock(join(base, 'lock'), () => log('waiting for another Rust check to end'));
    if (!release) return skip(`another Rust check did not end in ${LOCK_WAIT_SECONDS / 60} min`);
    // CI's umask: tests check the permissions of the directories and files they make
    umask = process.umask(0o022);

    const dir = join(base, name);
    if (stat(dir)?.isDirectory() && size(dir) > REPOSITORY_LIMIT) removeOutputs(dir);
    prepare(dir);
    evict(base, dir);
    // this repository's outputs are used again, so they count as room for them
    const own = size(dir);
    if (!makeRoom(base, dir, () => freeSpace(base) + own >= MIN_FREE)) return skip(`less than ${MIN_FREE / GIB} GiB of memory is free`);
    const tree = freshTree(source, dir, commit, env);

    const latest = latestStable(base);
    const toolchain = chooseToolchain(installedToolchains(env, rustupHome), latest);
    if (!toolchain) return skip('no Rust with clippy (run: rustup component add clippy)');
    const otherVersion = latest !== toolchain.version;
    result.toolchain = latest && otherVersion ? `${toolchain.version}; CI uses ${latest}` : toolchain.version;
    log(`starting the Rust check (${result.toolchain})`);

    // the sources of missing crates, outside the sandbox (cargo fetch runs no code of them)
    const outside = { ...env, RUSTUP_TOOLCHAIN: toolchain.name, RUSTUP_AUTO_INSTALL: '0' };
    const unfetched = new Set();
    for (const manifest of new Set(todo.map((c) => c.manifest))) {
      const locked = todo.some((c) => c.manifest === manifest && c.args.includes('--locked'));
      const fetched = await run('cargo', ['fetch', '--target', TARGET, '--manifest-path', manifest, ...(locked ? ['--locked'] : [])], { cwd: tree, env: outside });
      if (fetched.ok) continue;
      unfetched.add(manifest);
      const reason = fetched.timedOut ? 'fetching the crates timed out' : fetchReason(fetched.output);
      if (reason) result.skipped.push(reason);
      else result.failures.push({ label: `cargo fetch (${manifest})`, output: fetched.output });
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
    const box = sandbox({ dir, cargoHome, rustupHome, env: inside });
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
      const reason = ran.timedOut ? `did not end in ${TIMEOUT_MINUTES} min` : environmentReason(ran.output, { otherVersion });
      if (reason) result.skipped.push(`${label(command)}: ${reason}`);
      else result.failures.push({ label: label(command), output: ran.output });
    }
    // generated files that must be committed (written by the tests)
    for (const diff of diffs.filter((d) => tested.has(d.job))) {
      try {
        treeGit(tree, ['diff', '--no-ext-diff', '--no-textconv', '--exit-code', '--stat', '--', ...diff.paths], env);
        result.ran++;
      } catch (e) {
        result.failures.push({ label: `git diff --exit-code ${diff.paths.join(' ')}`, output: `the tests rewrote files; commit them\n${e.stdout}` });
      }
    }
    evict(base, dir);
    return result;
  } catch (e) {
    return broken(e);
  } finally {
    if (umask !== undefined) process.umask(umask);
    await release?.();
  }
}

/** The lines of `check-push --list`. */
export function listRust(ciText) {
  const { commands, unknown } = rustSteps(parseYaml(ciText));
  return [...commands.map(label), ...unknown.map((l) => `${l}: unsupported, not run`)];
}
