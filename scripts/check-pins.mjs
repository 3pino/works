#!/usr/bin/env node
// Finds pins to 3pino repositories and GitHub Actions that are not the latest version (no dependencies).
//
//   check-pins          list the pins that are behind (exit code 1 if there are any)
//   check-pins --fix    rewrite them to the latest version in the files, and print the commands that refresh the lock files
//                       (`npm install "<name>@<spec>"`: a plain `npm install` keeps the locked commit of a git dependency)
//
// Searched in every tracked text file, except lock files and tests:
//   npm       github:3pino/<repo>#vX.Y.Z  /  git+https://github.com/3pino/<repo>.git#vX.Y.Z
//   Cargo     git = "https://github.com/3pino/<repo>", tag = "vX.Y.Z"
//   works     github:3pino/works#vX.Y.Z (npx)  /  raw.githubusercontent.com/3pino/works/vX.Y.Z/...  /  3pino/works/.github/actions/<name>@vX.Y.Z
//   Actions   actions/<name>@vN  (the latest major version)
// The latest version is the highest tag of the repository (git ls-remote). Every app uses the latest versions (docs/conventions.md).
// A line containing `check-pins:ignore` is skipped.
// Exit code: 1 if a pin is behind (without --fix), 2 if the latest version could not be read, 0 otherwise.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const IGNORE_MARKER = 'check-pins:ignore';
// Lock files hold resolved versions; tests may hold old versions on purpose
const SKIPPED_FILE = /(^|\/)(package-lock\.json|Cargo\.lock|pnpm-lock\.yaml|yarn\.lock)$|\.(test|spec)\.[^/]+$/;
const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;

/**
 * Each pattern captures the repository in `repo` (owner/name) and the pinned version in `version`.
 * `kind` tells how the latest version is chosen: a full version (vX.Y.Z) or only the major (vN).
 */
export const PATTERNS = [
  { kind: 'full', re: /github:(?<repo>3pino\/[\w.-]+?)#(?<version>v\d+\.\d+\.\d+)/g },
  { kind: 'full', re: /github\.com\/(?<repo>3pino\/[\w-]+?)(?:\.git)?#(?<version>v\d+\.\d+\.\d+)/g },
  { kind: 'full', re: /github\.com\/(?<repo>3pino\/[\w-]+?)(?:\.git)?"[^\n]*?tag\s*=\s*"(?<version>v\d+\.\d+\.\d+)"/g },
  { kind: 'full', re: /raw\.githubusercontent\.com\/(?<repo>3pino\/[\w-]+)\/(?<version>v\d+\.\d+\.\d+)\//g },
  { kind: 'full', re: /uses:\s*(?<repo>3pino\/[\w-]+)\/\.github\/actions\/[\w-]+@(?<version>v\d+\.\d+\.\d+)/g },
  { kind: 'major', re: /uses:\s*(?<repo>actions\/[\w-]+)@(?<version>v\d+)\b/g },
];

/** Pins in a file's text: [{ line, repo, version, kind, index (offset of the version in the text) }]. */
export function findPins(text) {
  const pins = [];
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const lines = text.split('\n');
  for (const { kind, re } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const line = lineOf(m.index);
      if (lines[line].includes(IGNORE_MARKER)) continue;
      const offset = m.index + m[0].lastIndexOf(m.groups.version);
      pins.push({ line: line + 1, repo: m.groups.repo, version: m.groups.version, kind, index: offset });
    }
  }
  return pins.sort((a, b) => a.index - b.index);
}

/** The latest version among tags: the highest vX.Y.Z (kind `full`) or the highest major vN (kind `major`). Null if none. */
export function latestVersion(tags, kind) {
  if (kind === 'major') {
    const majors = tags.map((t) => /^v(\d+)$/.exec(t)).filter(Boolean).map((m) => Number(m[1]));
    return majors.length > 0 ? `v${Math.max(...majors)}` : null;
  }
  const versions = tags.map((t) => SEMVER.exec(t)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  if (versions.length === 0) return null;
  versions.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return `v${versions.at(-1).join('.')}`;
}

/** Pins that are behind: [{ ...pin, latest }]. `latestOf(repo, kind)` returns the latest version (or null). */
export function stalePins(pins, latestOf) {
  const stale = [];
  for (const pin of pins) {
    const latest = latestOf(pin.repo, pin.kind);
    if (latest && latest !== pin.version) stale.push({ ...pin, latest });
  }
  return stale;
}

/**
 * The npm dependencies whose spec changed between two texts of a package.json, as `name@spec`.
 * A plain `npm install` keeps the commit of a git dependency that is already in package-lock.json,
 * so these have to be installed by name.
 */
export function changedNpmSpecs(before, after) {
  let a;
  let b;
  try {
    a = JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    return [];
  }
  const specs = [];
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, spec] of Object.entries(b[field] ?? {})) {
      if (a[field]?.[name] !== spec) specs.push(`${name}@${spec}`);
    }
  }
  return specs;
}

/** The text with the given stale pins rewritten (from the end, so offsets stay valid). */
export function applyFixes(text, stale) {
  let out = text;
  for (const pin of [...stale].sort((a, b) => b.index - a.index)) {
    out = out.slice(0, pin.index) + pin.latest + out.slice(pin.index + pin.version.length);
  }
  return out;
}

function remoteTags(repo) {
  const out = execFileSync('git', ['ls-remote', '--tags', '--refs', `https://github.com/${repo}.git`], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return out
    .split('\n')
    .map((l) => l.split('refs/tags/')[1])
    .filter(Boolean);
}

function main() {
  const fix = process.argv.includes('--fix');
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((rel) => rel && !SKIPPED_FILE.test(rel) && existsSync(join(root, rel)));

  const cache = new Map();
  let failed = false;
  const latestOf = (repo, kind) => {
    const key = `${repo}\t${kind}`;
    if (!cache.has(key)) {
      let latest = null;
      try {
        latest = latestVersion(remoteTags(repo), kind);
      } catch (e) {
        console.error(`Could not read the tags of ${repo}: ${String(e.message).split('\n')[0]}`);
        failed = true;
      }
      cache.set(key, latest);
    }
    return cache.get(key);
  };

  let behind = 0;
  const npmInstalls = [];
  for (const rel of files) {
    const buf = readFileSync(join(root, rel));
    if (buf.includes(0)) continue;
    const text = buf.toString('utf8');
    const stale = stalePins(findPins(text), latestOf);
    if (stale.length === 0) continue;
    for (const p of stale) console.log(`${rel}:${p.line}: ${p.repo} ${p.version} -> ${p.latest}`);
    behind += stale.length;
    if (fix) {
      const fixed = applyFixes(text, stale);
      writeFileSync(join(root, rel), fixed);
      if (/(^|\/)package\.json$/.test(rel)) {
        const specs = changedNpmSpecs(text, fixed);
        if (specs.length > 0) npmInstalls.push({ dir: dirname(rel), specs });
      }
    }
  }

  if (failed) process.exitCode = 2;
  else if (behind === 0) console.log('All pins are the latest.');
  else if (fix) {
    console.log(`Updated ${behind} pin(s). Refresh the lock files:`);
    // npm keeps the locked commit of a git dependency on a plain `npm install`; name them
    for (const { dir, specs } of npmInstalls) {
      const cd = dir === '.' ? '' : `cd ${dir} && `;
      console.log(`  ${cd}npm install ${specs.map((s) => `"${s}"`).join(' ')}`);
    }
    console.log('  Cargo.toml: cargo update -p <crate> (or any cargo build)');
  }
  else process.exitCode = 1;
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
