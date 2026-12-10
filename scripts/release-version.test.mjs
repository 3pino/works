// node --test scripts/release-version.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { isBeta, lockDirs, parseFileList, parseLockLines, readVersion, VERSION, versionProblems, writeVersion } from './release-version.mjs';

const script = fileURLToPath(new URL('./release-version.mjs', import.meta.url));

test('parseFileList: skips comments and blank lines', () => {
  assert.deepEqual(parseFileList('# files\n\napp/package.json\n  Cargo.toml  \n'), ['app/package.json', 'Cargo.toml']);
});

test('lock lines: kept apart from the files', () => {
  const text = '# c\nCargo.toml\nlock app/src-tauri\n';
  assert.deepEqual(parseFileList(text), ['Cargo.toml']);
  assert.deepEqual(parseLockLines(text), ['app/src-tauri']);
});

test('readVersion: json (top-level) and Cargo.toml (first version line)', () => {
  assert.equal(readVersion('a.json', '{"name":"x","version":"1.2.3","dependencies":{"version":"9.9.9"}}'), '1.2.3');
  assert.equal(readVersion('a.json', '{"name":"x"}'), null);
  assert.equal(readVersion('Cargo.toml', '[workspace.package]\nversion = "0.3.10"\nedition = "2021"\n'), '0.3.10');
  assert.equal(readVersion('app/Cargo.toml', '[package]\nname = "a"\nversion = "0.1.0"\n\n[dependencies]\nx = { version = "1" }\n'), '0.1.0');
  assert.throws(() => readVersion('a.txt', ''), /unsupported/);
});

test('writeVersion: replaces only the version and keeps the formatting', () => {
  const json = '{\n  "productName": "x",\n  "version": "1.2.3",\n  "plugins": { "updater": { "version": "1.2.3" } }\n}\n';
  assert.equal(
    writeVersion('t.json', json, '1.2.4'),
    '{\n  "productName": "x",\n  "version": "1.2.4",\n  "plugins": { "updater": { "version": "1.2.3" } }\n}\n',
  );
  const cargo = '[package]\nname = "a"\nversion = "0.1.0"\n\n[dependencies]\nx = { version = "0.1.0" }\n';
  assert.equal(
    writeVersion('Cargo.toml', cargo, '0.2.0'),
    '[package]\nname = "a"\nversion = "0.2.0"\n\n[dependencies]\nx = { version = "0.1.0" }\n',
  );
  assert.throws(() => writeVersion('a.json', '{}', '1.0.0'), /no version/);
});

const npmLock = (top, root) =>
  `{\n  "name": "a",\n  "version": "${top}",\n  "lockfileVersion": 3,\n  "packages": {\n    "": {\n      "name": "a",\n      "version": "${root}",\n      "dependencies": { "x": "^1.0.0" }\n    },\n    "node_modules/x": { "version": "${root}" }\n  }\n}\n`;

test('package-lock.json: reads and writes both the top-level and the root package version', () => {
  assert.equal(readVersion('app/package-lock.json', npmLock('0.1.0', '0.1.0')), '0.1.0');
  assert.equal(readVersion('app/package-lock.json', npmLock('0.1.0', '0.0.9')), '0.1.0 (packages[""] has 0.0.9)');
  // Only the lock file of npm has the second place; other JSON files keep the plain rule
  assert.equal(readVersion('other.json', npmLock('0.1.0', '0.0.9')), '0.1.0');
  const out = writeVersion('app/package-lock.json', npmLock('0.1.0', '0.0.9'), '0.2.0');
  assert.equal(readVersion('app/package-lock.json', out), '0.2.0');
  // A dependency that happens to have the same version is left alone
  assert.match(out, /"node_modules\/x": \{ "version": "0\.0\.9" \}/);
});

test('versionProblems: names every file that differs', () => {
  const entries = [
    { path: 'a.json', version: '1.0.0' },
    { path: 'b.json', version: '1.0.1' },
    { path: 'Cargo.toml', version: null },
  ];
  assert.deepEqual(versionProblems(entries, '1.0.0'), [
    'b.json has 1.0.1, the tag has 1.0.0',
    'Cargo.toml has no version, the tag has 1.0.0',
  ]);
  assert.deepEqual(versionProblems([entries[0]], '1.0.0'), []);
  assert.deepEqual(versionProblems(entries.slice(0, 2), '1.0.0', 'a.json'), ['b.json has 1.0.1, a.json has 1.0.0']);
});

test('lockDirs: the nearest directory with a Cargo.lock, once', () => {
  const have = new Set(['/r/Cargo.lock', '/r/app/src-tauri/Cargo.lock']);
  const exists = (p) => have.has(p);
  assert.deepEqual(
    lockDirs('/r', ['Cargo.toml', 'app/package.json', 'app/src-tauri/Cargo.toml', 'crates/server/Cargo.toml'], exists).sort(),
    ['.', 'app/src-tauri'],
  );
});

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'works-release-version-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
const run = (cwd, ...args) => spawnSync('node', [script, ...args], { cwd, encoding: 'utf8' });

test('cli check: passes for a matching tag, fails with the list of files otherwise', () => {
  const dir = repo({
    'scripts/version-files.txt': '# files\napp/tauri.conf.json\napp/package.json\n',
    'app/tauri.conf.json': '{"version":"0.3.10"}',
    'app/package.json': '{"version":"0.3.9"}',
  });
  try {
    const bad = run(dir, 'check', 'v0.3.10');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /app\/package\.json has 0\.3\.9, the tag has 0\.3\.10/);
    assert.equal(run(dir, 'check', 'v0.3.9').status, 1);
    assert.equal(run(dir, 'check', '0.3.10').status, 1, 'a tag without v is rejected');
    // no tag (a manual run, CI): the files must agree with each other
    const disagree = run(dir, 'check');
    assert.equal(disagree.status, 1);
    assert.match(disagree.stderr, /app\/package\.json has 0\.3\.9, app\/tauri\.conf\.json has 0\.3\.10/);
    writeFileSync(join(dir, 'app/package.json'), '{"version":"0.3.10"}');
    assert.equal(run(dir, 'check').stdout.trim(), '0.3.10');
    assert.equal(run(dir, 'check', '').stdout.trim(), '0.3.10');
    const ok = run(dir, 'check', 'v0.3.10');
    assert.equal(ok.status, 0);
    assert.equal(ok.stdout.trim(), '0.3.10');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli bump: writes every file, and the result passes check', () => {
  const dir = repo({
    'scripts/version-files.txt': 'tauri.conf.json\npackage.json\npackage-lock.json\nCargo.toml\n',
    'tauri.conf.json': '{\n  "version": "0.1.0"\n}\n',
    'package-lock.json': npmLock('0.1.0', '0.1.0'),
    'package.json': '{\n  "name": "a",\n  "version": "0.1.0"\n}\n',
    'Cargo.toml': '[package]\nname = "a"\nversion = "0.1.0"\n',
  });
  try {
    assert.equal(run(dir, 'bump', 'x').status, 1);
    const done = run(dir, 'bump', '0.2.0');
    assert.equal(done.status, 0, done.stderr);
    assert.equal(readFileSync(join(dir, 'tauri.conf.json'), 'utf8'), '{\n  "version": "0.2.0"\n}\n');
    assert.match(readFileSync(join(dir, 'Cargo.toml'), 'utf8'), /version = "0\.2\.0"/);
    assert.equal(readFileSync(join(dir, 'package-lock.json'), 'utf8'), npmLock('0.2.0', '0.2.0').replace('"node_modules/x": { "version": "0.2.0" }', '"node_modules/x": { "version": "0.1.0" }'));
    assert.equal(run(dir, 'check', 'v0.2.0').status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('beta versions: X.Y.Z-beta.N only', () => {
  for (const v of ['1.2.3', '0.2.0-beta.1', '0.2.0-beta.12']) assert.ok(VERSION.test(v), v);
  for (const v of ['1.2', '0.2.0-beta', '0.2.0-rc.1', '0.2.0-beta.1.2', 'v0.2.0']) assert.ok(!VERSION.test(v), v);
  assert.ok(isBeta('0.2.0-beta.1'));
  assert.ok(!isBeta('0.2.0'));
});

test('cli bump and check: a beta', () => {
  const dir = repo({
    'scripts/version-files.txt': 'package.json\nCargo.toml\n',
    'package.json': '{\n  "name": "a",\n  "version": "0.1.0"\n}\n',
    'Cargo.toml': '[package]\nname = "a"\nversion = "0.1.0"\n',
  });
  try {
    assert.equal(run(dir, 'bump', '0.2.0-rc.1').status, 1);
    const done = run(dir, 'bump', '0.2.0-beta.1');
    assert.equal(done.status, 0, done.stderr);
    assert.match(readFileSync(join(dir, 'Cargo.toml'), 'utf8'), /version = "0\.2\.0-beta\.1"/);
    const ok = run(dir, 'check', 'v0.2.0-beta.1');
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), '0.2.0-beta.1');
    assert.equal(run(dir, 'check', 'v0.2.0').status, 1);
    assert.equal(run(dir, 'check', 'v0.2.0-rc.1').status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli: a missing list is an error that says what to add', () => {
  const dir = repo({ 'x.txt': '' });
  try {
    const r = run(dir, 'check', 'v1.0.0');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /scripts\/version-files\.txt not found/);
    assert.equal(run(dir).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
