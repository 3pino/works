#!/usr/bin/env node
// Runs the checks of .github/workflows/ci.yml on the commits being pushed (no dependencies): those that need no
// compilation here, and the Linux clippy and tests of Rust in check-rust.mjs.
//
//   check-push [<commit>]        check a commit (HEAD by default): every check that can run here
//   check-push --list [<commit>] show what would run and what would not, with the reason
//   check-push --hook ...        for git's pre-push hook (works' hooks/pre-push): the refs to push are read from stdin
//                                A version tag (vX.Y.Z) is checked with check-pins --strict: a tag publishes a version,
//                                and the repositories without a release workflow have no other check at that point.
//
// ci.yml is the only list: each `run` step is run as written, in its `working-directory`, when every command in it is
// known to need no compilation (see `commandKind`; `npm test` and `npm run check*` are followed into package.json).
// Everything else is not run, except `cargo clippy` and `cargo test` (check-rust.mjs: outputs only on a tmpfs, tests
// in a sandbox; CHECK_PUSH_RUST=0 skips it).
// The commits are checked out in a cache directory (CHECK_PUSH_CACHE, else ~/.cache/check-push), so the working tree,
// its node_modules and its uncommitted changes are neither used nor touched.
// A check that passed is not run again for the same tree (except check-pins, whose result changes with other releases).
// In a hook, type checks and tests run only when the pushed changes hold more than documents and images.
// Exit code: 0 passed or nothing to check, 1 a check failed, 2 check-push itself could not run.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargoCommand, checkRust, listRust } from './check-rust.mjs';

export const CI_FILE = '.github/workflows/ci.yml';
const TAIL_LINES = 20;

// ---- ci.yml ----------------------------------------------------------------------------------------------------------

/**
 * The subset of YAML that workflows use: block maps and lists, plain and quoted scalars, block scalars (| and >).
 * Flow collections ([...], {...}) are kept as their text; anchors are not supported.
 */
export function parseYaml(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let at = 0;
  const indentOf = (line) => line.length - line.trimStart().length;
  const isEmpty = (line) => /^\s*(#.*)?$/.test(line);
  const peek = () => {
    while (at < lines.length && (isEmpty(lines[at]) || lines[at] === '---')) at++;
    return at < lines.length ? { indent: indentOf(lines[at]), text: lines[at].trim() } : null;
  };
  const KEY = /^("[^"]*"|'[^']*'|[^\s'"#[{][^#]*?):(?:\s+(.*))?$/;

  const scalar = (raw) => {
    const s = raw.trim();
    let m;
    if ((m = /^"((?:\\.|[^"\\])*)"\s*(#.*)?$/.exec(s))) return m[1].replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c));
    if ((m = /^'((?:''|[^'])*)'\s*(#.*)?$/.exec(s))) return m[1].replace(/''/g, "'");
    return s.replace(/(^|\s)#.*$/, '').trim();
  };

  const blockScalar = (style, parentIndent) => {
    const body = [];
    let indent = null;
    for (; at < lines.length; at++) {
      const line = lines[at];
      if (line.trim() === '') {
        body.push('');
        continue;
      }
      if (indentOf(line) <= parentIndent) break;
      indent ??= indentOf(line);
      body.push(line.slice(indent));
    }
    while (body.length && body.at(-1) === '') body.pop();
    if (style === '|') return body.join('\n');
    return body.reduce((out, line, i) => (i === 0 ? line : out + (line === '' || body[i - 1] === '' ? '\n' : ' ') + line), '');
  };

  const node = (minIndent) => {
    const first = peek();
    if (!first || first.indent < minIndent) return null;
    const { indent } = first;
    if (first.text === '-' || first.text.startsWith('- ')) {
      const list = [];
      for (let l = peek(); l && l.indent === indent && (l.text === '-' || l.text.startsWith('- ')); l = peek()) {
        lines[at] = `${lines[at].slice(0, indent)} ${lines[at].slice(indent + 1)}`;
        if (lines[at].trim() === '') at++;
        list.push(node(indent + 1));
      }
      return list;
    }
    if (!KEY.test(first.text)) {
      at++;
      return scalar(first.text);
    }
    const map = {};
    for (let l = peek(); l && l.indent === indent; l = peek()) {
      const m = KEY.exec(l.text);
      if (!m) break;
      at++;
      const key = scalar(m[1]);
      const value = (m[2] ?? '').trim();
      const block = /^([|>])[+-]?\d*\s*(#.*)?$/.exec(value);
      if (block) map[key] = blockScalar(block[1], indent);
      else if (value === '' || value.startsWith('#')) {
        const next = peek();
        // a list may start at the indent of its key
        const list = next && next.indent === indent && /^-(\s|$)/.test(next.text);
        map[key] = node(list ? indent : indent + 1);
      } else {
        let joined = value;
        for (let n = peek(); n && n.indent > indent && !/^["']/.test(value); n = peek()) {
          joined += ` ${n.text}`;
          at++;
        }
        map[key] = scalar(joined);
      }
    }
    return map;
  };
  return node(0) ?? {};
}

/** The `run` steps of a workflow: [{ job, script, dir, skip }] (`skip`: why the step's surroundings rule it out). */
export function runSteps(workflow) {
  const out = [];
  for (const [job, def] of Object.entries(workflow.jobs ?? {})) {
    for (const step of def?.steps ?? []) {
      if (typeof step?.run !== 'string') continue;
      const dir =
        step['working-directory'] ?? def.defaults?.run?.['working-directory'] ?? workflow.defaults?.run?.['working-directory'] ?? '.';
      const shell = step.shell ?? def.defaults?.run?.shell ?? workflow.defaults?.run?.shell;
      let skip = null;
      if (def.if !== undefined || step.if !== undefined) skip = 'conditional';
      else if (step.env !== undefined) skip = 'needs environment variables';
      else if (shell !== undefined && !/^(bash|sh)$/.test(shell)) skip = `shell: ${shell}`;
      else if (dir.includes('${{')) skip = 'working-directory is an expression';
      out.push({ job, script: step.run.trim(), dir: posix.normalize(dir).replace(/\/$/, ''), skip });
    }
  }
  return out;
}

/** The command lines of a script (comments removed, `\` continuations joined). */
export function commandLines(script) {
  return script
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((l) => l.replace(/(^|\s)#.*$/, '').trim())
    .filter(Boolean);
}

// Anything that chains, redirects or expands: such a line is not a single known command
const SHELL_SYNTAX = /[;&|<>`$(){}]/;
const WORKS_TOOL = /^npx (?:(?:--yes|-y) )?(?:-p|--package) github:3pino\/works#v\d+\.\d+\.\d+ (check-docs|check-typos|check-pins|check-app|release-version)(?: (.*))?$/;
const LOCAL_TOOL = /^node (?:\.\/)?scripts\/(check-docs|check-typos|check-pins|check-app|release-version)\.mjs(?: (.*))?$/;

/**
 * The kind of a single command line, or null when it is not known to be a check without compilation.
 *   works  a works tool
 *   light  a quick check of files (`node x.mjs --check`, `bash -n`)
 *   test   a type check or a test: needs node_modules, and runs only when the changes can affect it
 * `pkg` = { read(dir) -> package.json object or null, workspaces(dir) -> directories }.
 */
export function commandKind(line, dir, pkg) {
  if (SHELL_SYNTAX.test(line)) return null;
  const tool = WORKS_TOOL.exec(line) ?? LOCAL_TOOL.exec(line);
  if (tool) {
    const [, name, args = ''] = tool;
    if (name === 'release-version') return /^check( v[\w.-]+)?$/.test(args) ? 'works' : null;
    return /(^| )--(fix|staged)( |$)/.test(args) ? null : 'works';
  }
  if (/^node --test( |$)/.test(line)) return 'test';
  if (/^npx (svelte-check|vitest run)( |$)/.test(line)) return / --(watch|ui)( |$)/.test(line) ? null : 'test';
  if (/^node [\w./-]+\.mjs --check$/.test(line) || /^bash -n [\w./-]+$/.test(line)) return 'light';
  const npm = /^npm (?:(test)|run (check(?::[\w:-]+)?))( --workspaces)?( --if-present)?$/.exec(line);
  if (npm) return npmScriptOk(npm[1] ?? npm[2], dir, Boolean(npm[3]), Boolean(npm[4]), pkg, new Set()) ? 'test' : null;
  return null;
}

/** Whether every command behind `npm run <name>` is a known check. */
function npmScriptOk(name, dir, workspaces, ifPresent, pkg, seen) {
  const dirs = workspaces ? pkg.workspaces(dir) : [dir];
  if (dirs.length === 0) return false;
  return dirs.every((d) => {
    const scripts = pkg.read(d)?.scripts ?? {};
    if (scripts[name] === undefined) return ifPresent;
    const key = `${d}\t${name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    const ok = [`pre${name}`, name, `post${name}`]
      .filter((n) => scripts[n] !== undefined)
      .every((n) =>
        scripts[n].split('&&').every((part) => {
          const command = part.trim();
          if (SHELL_SYNTAX.test(command)) return false;
          if (/ --(watch|ui)( |$)/.test(command)) return false;
          if (/^(svelte-check|vitest run|tsc --noEmit|node --test)( |$)/.test(command)) return true;
          const npm = /^npm (?:(test)|run ([\w:-]+))( --workspaces)?( --if-present)?$/.exec(command);
          return npm !== null && npmScriptOk(npm[1] ?? npm[2], d, Boolean(npm[3]), Boolean(npm[4]), pkg, seen);
        }),
      );
    seen.delete(key);
    return ok;
  });
}

/**
 * What to do with a workflow: { run: [{ script, dir, kind, cache }], skipped: [{ script, dir, reason }] }.
 * `npm ci` steps are neither (check-push installs by itself). The same script in the same directory runs once.
 */
export function plan(ciText, pkg) {
  const run = [];
  const skipped = [];
  const seen = new Set();
  const seenSkipped = new Set();
  for (const step of runSteps(parseYaml(ciText))) {
    const { script, dir } = step;
    const lines = commandLines(script);
    if (lines.every((l) => /^npm ci( |$)/.test(l) && !SHELL_SYNTAX.test(l))) continue;
    const key = `${dir}\t${script}`;
    if (seen.has(key)) continue;
    const kinds = step.skip ? [] : lines.map((l) => commandKind(l, dir, pkg));
    if (step.skip || kinds.includes(null)) {
      if (!seenSkipped.has(key)) skipped.push({ script, dir, reason: step.skip ?? 'not a known check' });
      seenSkipped.add(key);
      continue;
    }
    seen.add(key);
    const kind = kinds.includes('test') ? 'test' : kinds.every((k) => k === 'works') ? 'works' : 'light';
    run.push({ script, dir, kind, cache: !script.includes('check-pins') });
  }
  return { run, skipped };
}

// ---- what to check ---------------------------------------------------------------------------------------------------

/** Documents and images: a change of only these cannot fail a type check or a test. */
export function isRelevant(path) {
  return !/\.(md|png|jpe?g|gif|webp|ico|icns|svg|pdf)$|(^|\/)(LICENSE|\.gitignore)$/i.test(path);
}

const ZERO = /^0+$/;

/** The lines git gives to pre-push (`<local ref> <local sha> <remote ref> <remote sha>`), without tags and deletions. */
export function pushedRefs(input) {
  return input
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((f) => f.length === 4)
    .map(([localRef, localSha, remoteRef, remoteSha]) => ({ localRef, localSha, remoteRef, remoteSha }))
    .filter((r) => !ZERO.test(r.localSha) && !r.remoteRef.startsWith('refs/tags/'));
}

/** The version tags being pushed: [{ name, localSha }]. */
export function pushedVersionTags(input) {
  return input
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((f) => f.length === 4 && !ZERO.test(f[1]))
    .map(([, localSha, remoteRef]) => ({ name: /^refs\/tags\/(v\d+\.\d+\.\d+(?:-beta\.\d+)?)$/.exec(remoteRef)?.[1], localSha }))
    .filter((t) => t.name);
}

/**
 * The files a push changes (null when it pushes nothing new). `git(args)` returns the output, or null on failure.
 * When the remote's commit is unknown here, every file of the commit counts.
 */
export function changedFiles(ref, remote, git) {
  const split = (out) => [...new Set(out.split('\0').map((f) => f.replace(/^\n+/, '')).filter(Boolean))];
  if (!ZERO.test(ref.remoteSha)) {
    const diff = git(['diff', '--name-only', '--no-renames', '-z', ref.remoteSha, ref.localSha]);
    if (diff !== null) return split(diff).length > 0 ? split(diff) : null;
  } else {
    const commits = git(['rev-list', '--max-count=1', ref.localSha, '--not', `--remotes=${remote}`]);
    if (commits === '') return null;
    const log = git(['log', '--name-only', '--no-renames', '--format=', '-z', '-m', ref.localSha, '--not', `--remotes=${remote}`]);
    if (log !== null) return split(log);
  }
  return split(git(['ls-tree', '-r', '--name-only', '-z', ref.localSha]) ?? '');
}

// ---- environment -----------------------------------------------------------------------------------------------------

// git's variables that point at a repository (git rev-parse --local-env-vars), and what an outer `npx` leaves behind
const GIT_VARS = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_OBJECT_DIRECTORY',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_GRAFT_FILE', 'GIT_INDEX_FILE', 'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE', 'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_QUARANTINE_PATH',
];
const NPM_VARS = /^(npm_config_(call|package|local_prefix|yes)$|npm_lifecycle_|npm_package_|npm_command$|INIT_CWD$)/i;

/** The environment of the child processes. Git in them must find its repository from the directory alone. */
export function cleanEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (GIT_VARS.includes(k.toUpperCase()) || /^GIT_CONFIG_(KEY|VALUE)_\d+$/i.test(k) || NPM_VARS.test(k)) continue;
    out[k] = /^path$/i.test(k)
      ? v
          .split(process.platform === 'win32' ? ';' : ':')
          .filter((p) => !/node_modules[\\/]\.bin$|node-gyp-bin$/.test(p))
          .join(process.platform === 'win32' ? ';' : ':')
      : v;
  }
  return out;
}

// ---- running ---------------------------------------------------------------------------------------------------------

/** Runs a script as CI does (`sh -e`; the system's shell where there is no sh). Resolves to { ok, output }. */
function runScript(script, cwd, env) {
  return new Promise((done) => {
    const chunks = [];
    const start = (command, args, options) => {
      const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], ...options });
      child.stdout.on('data', (c) => chunks.push(c));
      child.stderr.on('data', (c) => chunks.push(c));
      let missing = false;
      child.on('error', (e) => {
        if (e.code === 'ENOENT' && command === 'sh' && existsSync(cwd)) {
          missing = true;
          start(script.replace(/\n/g, ' && '), [], { shell: true });
        } else chunks.push(Buffer.from(`${e.message}\n`));
      });
      child.on('close', (code) => {
        if (!missing) done({ ok: code === 0, output: Buffer.concat(chunks).toString('utf8') });
      });
    };
    start('sh', ['-e', '-c', script]);
  });
}

export function tail(output, lines = TAIL_LINES) {
  return output.replace(/\x1b\[[0-9;]*m/g, '').trimEnd().split('\n').slice(-lines).join('\n');
}

const hash = (...parts) => createHash('sha256').update(parts.join('\0')).digest('hex');

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** A checkout directory of this repository that no other run is using (several worktrees may push at once). */
export function takeSlot(repoCache) {
  for (let i = 0; ; i++) {
    const slot = join(repoCache, String(i));
    const lock = join(slot, 'lock');
    mkdirSync(slot, { recursive: true });
    for (let retry = 0; retry < 2; retry++) {
      try {
        const fd = openSync(lock, 'wx');
        writeSync(fd, String(process.pid));
        closeSync(fd);
        return { dir: join(slot, 'tree'), release: () => rmSync(lock, { force: true }) };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        const pid = Number(existsSync(lock) ? readFileSync(lock, 'utf8') : '');
        if (!pid || alive(pid)) break;
        rmSync(lock, { force: true });
      }
    }
  }
}

/** Checks out `commit` of the repository `source` in `dir`, keeping only what `keep` names from the last run. */
export function checkOut(source, dir, commit, env, keep = ['node_modules']) {
  const git = (...args) =>
    execFileSync('git', ['-c', `core.hooksPath=${join(dir, '.git', 'no-hooks')}`, '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', ...args], {
      cwd: dir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, '.git', 'HEAD'))) git('init', '-q');
  writeFileSync(join(dir, '.git', 'objects', 'info', 'alternates'), `${join(source.commonDir, 'objects').replace(/\\/g, '/')}\n`);
  const shallow = join(source.commonDir, 'shallow');
  if (existsSync(shallow)) writeFileSync(join(dir, '.git', 'shallow'), readFileSync(shallow));
  if (source.origin) git('config', 'remote.origin.url', source.origin);
  git('checkout', '-q', '-f', '--detach', commit);
  git('clean', '-q', '-ffdx', ...keep.flatMap((name) => ['-e', name]));
}

function packageReader(dir, files) {
  const read = (d) => {
    const file = join(dir, d, 'package.json');
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  };
  const workspaces = (d) => {
    const patterns = [read(d)?.workspaces ?? []].flat();
    const res = patterns.map((p) => new RegExp(`^${posix.join(d, p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+')}$`));
    return files.filter((f) => f.endsWith('/package.json')).map((f) => posix.dirname(f)).filter((f) => res.some((re) => re.test(f)));
  };
  return { read, workspaces };
}

/** The directory with the package-lock.json that serves `dir`, or null. */
function lockRoot(root, dir) {
  for (let d = dir; !d.startsWith('..'); d = posix.dirname(d)) {
    if (existsSync(join(root, d, 'package-lock.json'))) return d;
    if (d === '.') break;
  }
  return null;
}

/** `npm ci` unless node_modules was installed from this package-lock.json. */
async function install(root, dir, env) {
  const read = (f) => readFileSync(join(root, dir, f), 'utf8');
  const want = hash(read('package-lock.json'), read('package.json'), process.version);
  const marker = join(root, dir, 'node_modules', '.check-push');
  if (existsSync(marker) && readFileSync(marker, 'utf8') === want) return { ok: true };
  const result = await runScript('npm ci --no-audit --no-fund', join(root, dir), env);
  if (result.ok) {
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, want);
  }
  return result;
}

/**
 * Checks one commit. `changed` (null: everything) decides whether the type checks and tests run.
 * Returns { passed, failures: [{ script, dir, output }], ran, skipped, omitted }.
 */
async function checkCommit({ source, commit, tree, changed, cache, env }) {
  const slot = takeSlot(cache);
  try {
    checkOut(source, slot.dir, commit, env);
    const ciFile = join(slot.dir, CI_FILE);
    if (!existsSync(ciFile)) return { failures: [], ran: 0, skipped: 0, omitted: false };
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: slot.dir, env, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0');
    const { run, skipped } = plan(readFileSync(ciFile, 'utf8'), packageReader(slot.dir, files));
    const relevant = changed === null || changed.some(isRelevant);
    const wanted = run.filter((c) => c.kind !== 'test' || relevant);
    const record = (c) => join(cache, 'passed', hash(tree, c.dir, c.script));
    const todo = wanted.filter((c) => !c.cache || !existsSync(record(c)));
    const failures = [];

    const one = async (c) => {
      const result = await runScript(c.script, join(slot.dir, c.dir), env);
      if (!result.ok) failures.push({ script: c.script, dir: c.dir, output: result.output });
      else if (c.cache) {
        mkdirSync(join(cache, 'passed'), { recursive: true });
        writeFileSync(record(c), '');
      }
    };
    // npx calls that fetch a git package share npm's cache and must not overlap: they run one after another
    const usesNpx = (c) => /npx .*github:/.test(c.script);
    const inTurn = async () => {
      for (const c of todo.filter(usesNpx)) await one(c);
    };
    const together = async () => {
      const rest = todo.filter((c) => !usesNpx(c));
      const roots = [...new Set(rest.filter((c) => c.kind === 'test').map((c) => lockRoot(slot.dir, c.dir)))].filter((d) => d !== null);
      const broken = new Set();
      for (const dir of roots) {
        const result = await install(slot.dir, dir, env);
        if (result.ok) continue;
        broken.add(dir);
        failures.push({ script: 'npm ci', dir, output: result.output });
      }
      await Promise.all(rest.filter((c) => c.kind !== 'test' || !broken.has(lockRoot(slot.dir, c.dir))).map(one));
    };
    await Promise.all([inTurn(), together()]);
    // the steps that are only cargo clippy and test are check-rust's
    const others = skipped.filter((c) => !commandLines(c.script).every((l) => cargoCommand(l, c.dir)));
    return { failures, ran: wanted.length, skipped: others.length, omitted: wanted.length < run.length };
  } finally {
    slot.release();
  }
}

/** check-pins --strict on the commit of a version tag, for a repository whose CI runs check-pins. */
async function checkTag({ source, commit, cache, env }) {
  const slot = takeSlot(cache);
  try {
    checkOut(source, slot.dir, commit, env);
    const ciFile = join(slot.dir, CI_FILE);
    if (!existsSync(ciFile) || !/check-pins/.test(readFileSync(ciFile, 'utf8'))) return { ok: true };
    const script = join(dirname(fileURLToPath(import.meta.url)), 'check-pins.mjs').replace(/\\/g, '/');
    return await runScript(`node "${script}" --strict`, slot.dir, env);
  } finally {
    slot.release();
  }
}

function cacheRoot(env) {
  if (env.CHECK_PUSH_CACHE) return resolve(env.CHECK_PUSH_CACHE);
  if (process.platform === 'win32' && env.LOCALAPPDATA) return join(env.LOCALAPPDATA, 'check-push');
  return join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'check-push');
}

const label = (c) => `${commandLines(c.script).join(' && ')}${c.dir === '.' ? '' : ` (${c.dir})`}`;

async function main(args) {
  // RUSTUP_AUTO_INSTALL: no check may put a toolchain on the disk
  const env = { ...cleanEnv(process.env), CI: 'true', GIT_TERMINAL_PROMPT: '0', RUSTUP_AUTO_INSTALL: '0' };
  const hook = args[0] === '--hook';
  const list = args[0] === '--list';
  const rest = hook ? args.slice(1) : list ? args.slice(1) : args;
  if (!hook && (rest.length > 1 || rest[0]?.startsWith('-'))) {
    console.error('usage: check-push [--list] [<commit>]');
    return 2;
  }
  const git = (...a) => {
    try {
      return execFileSync('git', a, { env, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return null;
    }
  };
  const commonDir = git('rev-parse', '--git-common-dir');
  if (commonDir === null) {
    console.error('not a git repository');
    return 2;
  }
  const source = { commonDir: realpathSync(commonDir), origin: git('config', '--get', 'remote.origin.url') };
  const name = basename(source.commonDir) === '.git' ? basename(dirname(source.commonDir)) : basename(source.commonDir);
  const cache = join(cacheRoot(env), `${name}-${hash(source.commonDir).slice(0, 8)}`);

  // tree -> { commit, changed }
  const targets = new Map();
  const add = (commit, changed) => {
    const tree = git('rev-parse', `${commit}^{tree}`);
    const known = targets.get(tree);
    if (!known) targets.set(tree, { commit, changed });
    else known.changed = known.changed && changed ? known.changed.concat(changed) : null;
  };
  const tags = [];
  if (hook) {
    const [remote = 'origin'] = rest;
    const input = readFileSync(0, 'utf8');
    tags.push(...pushedVersionTags(input));
    for (const ref of pushedRefs(input)) {
      const changed = changedFiles(ref, remote, (a) => git(...a));
      // an annotated tag pushed to a branch still resolves to its commit
      if (changed) add(git('rev-parse', `${ref.localSha}^{commit}`), changed);
    }
    for (const tag of tags) {
      const commit = git('rev-parse', `${tag.localSha}^{commit}`);
      const result = await checkTag({ source, commit, cache, env });
      if (result.ok) continue;
      console.error(`pre-push check: failed (check-pins of tag ${tag.name})\n${tail(result.output)}`);
      return 1;
    }
    if (targets.size === 0) return 0;
  } else {
    const commit = git('rev-parse', '--verify', '-q', `${rest[0] ?? 'HEAD'}^{commit}`);
    if (!commit) {
      console.error(`no such commit: ${rest[0] ?? 'HEAD'}`);
      return 2;
    }
    add(commit, null);
    if (!rest[0] && git('status', '--porcelain')) console.error('uncommitted changes are not checked');
  }

  if (list) {
    const [[, { commit }]] = targets;
    const slot = takeSlot(cache);
    try {
      checkOut(source, slot.dir, commit, env);
      if (!existsSync(join(slot.dir, CI_FILE))) {
        console.log(`no ${CI_FILE}`);
        return 0;
      }
      const files = execFileSync('git', ['ls-files', '-z'], { cwd: slot.dir, env, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0');
      const { run, skipped } = plan(readFileSync(join(slot.dir, CI_FILE), 'utf8'), packageReader(slot.dir, files));
      console.log('checks to run');
      for (const c of run) console.log(`  ${label(c)}`);
      console.log('not run');
      for (const c of skipped.filter((s) => !commandLines(s.script).every((l) => cargoCommand(l, s.dir)))) {
        const [first, ...more] = commandLines(c.script);
        console.log(`  ${label({ script: first ?? '', dir: c.dir })}${more.length ? ' …' : ''}: ${c.reason}`);
      }
      const rust = listRust(readFileSync(join(slot.dir, CI_FILE), 'utf8'));
      if (rust.length > 0) console.log(`Rust checks (in a sandbox, on a tmpfs)\n${rust.map((l) => `  ${l}`).join('\n')}`);
      return 0;
    } finally {
      slot.release();
    }
  }

  const started = Date.now();
  const version = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
  let ran = 0;
  let skipped = 0;
  let omitted = false;
  const rust = { ran: 0, skipped: new Set(), toolchain: null };
  for (const [tree, { commit, changed }] of targets) {
    const result = await checkCommit({ source, commit, tree, changed, cache, env });
    if (result.failures.length > 0) {
      console.error(`pre-push check: failed (checks: ${result.failures.length})`);
      for (const f of result.failures) console.error(`\n✗ ${label(f)}\n${tail(f.output)}`);
      const at = git('rev-parse', 'HEAD') === commit ? '' : ` ${commit.slice(0, 12)}`;
      console.error(`\nto run again: npx --yes -p github:3pino/works#v${version} check-push${at}`);
      return 1;
    }
    ran += result.ran;
    skipped = Math.max(skipped, result.skipped);
    omitted ||= result.omitted;

    const checked = await checkRust({ source, name: basename(cache), commit, changed, env });
    if (checked.failures.length > 0) {
      console.error(`pre-push check: failed (Rust checks: ${checked.failures.length})`);
      for (const f of checked.failures) console.error(`\n✗ ${f.label}\n${tail(f.output, 60)}`);
      const at = git('rev-parse', 'HEAD') === commit ? '' : ` ${commit.slice(0, 12)}`;
      console.error(`\nto run again: npx --yes -p github:3pino/works#v${version} check-push${at}`);
      return 1;
    }
    rust.ran += checked.ran;
    rust.toolchain ??= checked.toolchain;
    for (const reason of checked.skipped) rust.skipped.add(reason);
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  const notes = [
    rust.ran > 0 ? `Rust: ${rust.ran} with ${rust.toolchain}` : '',
    skipped > 0 ? `not run: ${skipped}` : '',
    omitted ? 'type checks and tests left out' : '',
  ].filter(Boolean);
  const summary = `checks: ${ran + rust.ran}, ${seconds} s${notes.length ? `; ${notes.join(', ')}` : ''}`;
  if (rust.skipped.size === 0) console.log(`pre-push check: passed (${summary})`);
  else {
    // not a success: part of Rust was not checked
    for (const reason of rust.skipped) console.log(`skipped a Rust check: ${reason}`);
    console.log(`pre-push check: some Rust not checked, the rest passed (${summary})`);
  }
  return 0;
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`cannot run the pre-push check: ${e.stderr?.toString().trim() || e.message}`);
      process.exitCode = 2;
    },
  );
}
