#!/usr/bin/env node
// Keeps the app's version in one list of files (no dependencies). Run from the repository root.
//
//   release-version bump <X.Y.Z>   write the version to every listed file, then refresh Cargo.lock
//                                  (a beta: X.Y.Z-beta.N, published as a pre-release; docs/release.md)
//   release-version check <TAG>    fail unless every listed file has the version of the tag (vX.Y.Z); prints X.Y.Z
//   release-version check          no tag (a manual run, CI): fail unless every listed file has the same version; prints it
//
// The files are listed in scripts/version-files.txt of the repository (one path per line, relative to the
// repository root; lines starting with # are comments). Supported: *.json (top-level "version"; package-lock.json
// also the root package's packages[""].version) and Cargo.toml (the first `version = "..."` line, i.e. [package] or
// [workspace.package]).
// `bump` then runs `cargo update --workspace` next to each listed Cargo.toml (in the nearest directory that has a Cargo.lock).
// A Cargo.lock that holds the version of a path dependency, without its Cargo.toml being listed, is added with a line
// `lock <directory>` (e.g. `lock app/src-tauri`).
// The tag is pushed after the commit: bump, commit, then `git tag -a vX.Y.Z`.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIST_PATH = 'scripts/version-files.txt';
export const VERSION = /^\d+\.\d+\.\d+(-beta\.\d+)?$/;

/** A beta (X.Y.Z-beta.N): published as a pre-release, never as the latest release. */
export const isBeta = (version) => version.includes('-');
const CARGO_VERSION = /^version\s*=\s*"([^"]*)"/m;

const LOCK_LINE = /^lock\s+(\S+)$/;
// The root package's entry of package-lock.json (lockfileVersion 2 and 3); its version comes before any nested object
const NPM_LOCK_ROOT = /(""\s*:\s*\{[^{}]*?"version"\s*:\s*")([^"]*)(")/;

const isNpmLock = (path) => posix.basename(path) === 'package-lock.json';

function listLines(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** Parses the list of files (blank lines, # comments and `lock <dir>` lines skipped). */
export function parseFileList(text) {
  return listLines(text).filter((line) => !LOCK_LINE.test(line));
}

/** The directories given with `lock <dir>` lines. */
export function parseLockLines(text) {
  return listLines(text).flatMap((line) => LOCK_LINE.exec(line)?.slice(1) ?? []);
}

function kindOf(path) {
  if (path.endsWith('.json')) return 'json';
  if (posix.basename(path) === 'Cargo.toml') return 'cargo';
  throw new Error(`${path}: unsupported file (expected *.json or Cargo.toml)`);
}

/** Reads the version of one file's text. Returns null when the file has none. */
export function readVersion(path, text) {
  if (kindOf(path) === 'json') {
    const data = JSON.parse(text);
    const v = typeof data.version === 'string' ? data.version : null;
    // package-lock.json holds the version twice; report both when they differ, so check names the file
    const root = isNpmLock(path) ? data.packages?.['']?.version : undefined;
    if (v !== null && typeof root === 'string' && root !== v) return `${v} (packages[""] has ${root})`;
    return v;
  }
  const m = CARGO_VERSION.exec(text);
  return m ? m[1] : null;
}

/** Returns the text with the version replaced. The rest of the file (formatting) is kept as is. */
export function writeVersion(path, text, version) {
  const old = readVersion(path, text);
  if (old === null) throw new Error(`${path}: no version to replace`);
  let out;
  if (kindOf(path) === 'json') {
    const top = JSON.parse(text).version;
    out = text.replace(new RegExp(`("version"\\s*:\\s*")${escapeRegExp(top)}(")`), `$1${version}$2`);
    if (isNpmLock(path)) out = out.replace(NPM_LOCK_ROOT, `$1${version}$3`);
  } else {
    out = text.replace(CARGO_VERSION, `version = "${version}"`);
  }
  if (readVersion(path, out) !== version) throw new Error(`${path}: could not replace the version`);
  return out;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks [{ path, version }] against the expected version (of the tag, or of the file `source`).
 * Returns the list of problems (empty if fine).
 */
export function versionProblems(entries, expected, source = 'the tag') {
  return entries
    .filter((e) => e.version !== expected)
    .map((e) => `${e.path} has ${e.version === null ? 'no version' : e.version}, ${source} has ${expected}`);
}

function loadList(root) {
  const listFile = join(root, LIST_PATH);
  if (!existsSync(listFile)) throw new Error(`${LIST_PATH} not found (list the files that hold the version)`);
  const text = readFileSync(listFile, 'utf8');
  const paths = parseFileList(text);
  if (paths.length === 0) throw new Error(`${LIST_PATH} lists no file`);
  return { paths, locks: parseLockLines(text) };
}

function readAll(root, { paths }) {
  return paths.map((path) => {
    const file = join(root, path);
    if (!existsSync(file)) throw new Error(`${path}: file not found`);
    return { path, version: readVersion(path, readFileSync(file, 'utf8')) };
  });
}

/** Directories to run `cargo update --workspace` in: the nearest one with a Cargo.lock for each Cargo.toml. */
export function lockDirs(root, paths, exists = existsSync) {
  const dirs = new Set();
  for (const path of paths.filter((p) => posix.basename(p) === 'Cargo.toml')) {
    let dir = posix.dirname(path);
    for (;;) {
      if (exists(join(root, dir, 'Cargo.lock'))) {
        dirs.add(dir);
        break;
      }
      if (dir === '.') break;
      dir = posix.dirname(dir);
    }
  }
  return [...dirs];
}

function cargoUpdate(root, dir) {
  const cwd = join(root, dir);
  const run = (args) => execFileSync('cargo', ['update', '--workspace', ...args], { cwd, stdio: 'ignore' });
  try {
    run(['--offline']);
  } catch {
    run([]);
  }
}

function bump(root, version) {
  if (!VERSION.test(version)) throw new Error('the version must look like 1.2.3 (a beta: 1.2.3-beta.1)');
  const { paths, locks } = loadList(root);
  for (const path of paths) {
    const file = join(root, path);
    writeFileSync(file, writeVersion(path, readFileSync(file, 'utf8'), version));
  }
  console.log(`Set the version to ${version} in:\n${paths.map((p) => `  ${p}`).join('\n')}`);
  for (const dir of [...new Set([...lockDirs(root, paths), ...locks])]) {
    console.log(`Refreshing ${posix.join(dir, 'Cargo.lock')}`);
    cargoUpdate(root, dir);
  }
  console.log(`Commit, then: git tag -a v${version} -m "..." && git push origin v${version}`);
}

function check(root, tag) {
  const entries = readAll(root, loadList(root));
  if (!tag) {
    const problems = versionProblems(entries, entries[0].version, entries[0].path);
    if (problems.length > 0) throw new Error(`the version files do not agree:\n  ${problems.join('\n  ')}`);
    console.log(entries[0].version);
    return;
  }
  const expected = tag.slice(1);
  if (!tag.startsWith('v') || !VERSION.test(expected)) {
    throw new Error(`the tag must look like v1.2.3 or v1.2.3-beta.1 (got ${tag})`);
  }
  const problems = versionProblems(entries, expected);
  if (problems.length > 0) throw new Error(`the version files do not match the tag ${tag}:\n  ${problems.join('\n  ')}`);
  console.log(expected);
}

function main() {
  const [command, arg] = process.argv.slice(2);
  const root = process.cwd();
  try {
    if (command === 'bump' && arg) bump(root, arg);
    else if (command === 'check') check(root, arg);
    else {
      console.error('Usage: release-version bump <X.Y.Z[-beta.N]> | release-version check [<vX.Y.Z[-beta.N]>]');
      process.exit(2);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
