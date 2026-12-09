#!/usr/bin/env node
// Keeps the app's version in one list of files (no dependencies). Run from the repository root.
//
//   release-version bump <X.Y.Z>   write the version to every listed file, then refresh Cargo.lock
//   release-version check <TAG>    fail unless every listed file has the version of the tag (vX.Y.Z); prints X.Y.Z
//   release-version check          no tag (a manual run): print the version of the first listed file, no comparison
//
// The files are listed in scripts/version-files.txt of the repository (one path per line, relative to the
// repository root; lines starting with # are comments). Supported: *.json (top-level "version") and Cargo.toml
// (the first `version = "..."` line, i.e. [package] or [workspace.package]).
// `bump` then runs `cargo update --workspace` next to each listed Cargo.toml (in the nearest directory that has a Cargo.lock).
// A Cargo.lock that holds the version of a path dependency, without its Cargo.toml being listed, is added with a line
// `lock <directory>` (e.g. `lock app/src-tauri`).
// The tag is pushed after the commit: bump, commit, then `git tag -a vX.Y.Z`.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIST_PATH = 'scripts/version-files.txt';
export const VERSION = /^\d+\.\d+\.\d+$/;
const CARGO_VERSION = /^version\s*=\s*"([^"]*)"/m;

const LOCK_LINE = /^lock\s+(\S+)$/;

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
    const v = JSON.parse(text).version;
    return typeof v === 'string' ? v : null;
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
    out = text.replace(new RegExp(`("version"\\s*:\\s*")${escapeRegExp(old)}(")`), `$1${version}$2`);
  } else {
    out = text.replace(CARGO_VERSION, `version = "${version}"`);
  }
  if (readVersion(path, out) !== version) throw new Error(`${path}: could not replace the version`);
  return out;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Checks [{ path, version }] against the version of the tag. Returns the list of problems (empty if fine). */
export function versionProblems(entries, expected) {
  return entries
    .filter((e) => e.version !== expected)
    .map((e) => `${e.path} has ${e.version === null ? 'no version' : e.version}, the tag has ${expected}`);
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
  if (!VERSION.test(version)) throw new Error('the version must look like 1.2.3');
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
    console.log(entries[0].version);
    return;
  }
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`the tag must look like v1.2.3 (got ${tag})`);
  const expected = tag.slice(1);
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
      console.error('Usage: release-version bump <X.Y.Z> | release-version check [<vX.Y.Z>]');
      process.exit(2);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
