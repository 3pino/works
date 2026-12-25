// node --test scripts/release-android-mapping.test.mjs (needs bash, zip, unzip and gzip)
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';

const script = fileURLToPath(new URL('./release-android-mapping.sh', import.meta.url));

// What R8 and D8 write into the dex files, and the header of R8's mapping.txt (R8 9.5)
const r8 = (id) => `~~R8{"backend":"dex","compilation-mode":"release","min-api":24,"pg-map-id":"${id}","r8-mode":"full","version":"9.5.29"}`;
const d8 = '~~D8{"backend":"dex","compilation-mode":"release","min-api":24,"version":"8.7.18"}';
const mappingOf = (id) => `# compiler: R8\n# min_api: 24\n# pg_map_id: ${id}\n# pg_map_hash: SHA-256 ${id}\ndev.example.Main -> a.a:\n`;

/** Runs the script on an APK of `dex` (file name → strings in it) and a mapping.txt of `mapping` (if given). */
function pack(t, dex, mapping) {
  const dir = mkdtempSync(join(tmpdir(), 'works-android-mapping-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, strings] of Object.entries(dex)) {
    writeFileSync(join(dir, name), Buffer.from(`dex\n035\0\x01\x02${strings.map((s) => `${s}\0`).join('')}\x03`));
  }
  execFileSync('zip', ['-q', 'app.apk', ...Object.keys(dex)], { cwd: dir });
  if (mapping !== undefined) writeFileSync(join(dir, 'mapping.txt'), mapping);
  const run = spawnSync('bash', [script, 'app.apk', 'mapping.txt', 'out.gz'], { cwd: dir, encoding: 'utf8' });
  const out = join(dir, 'out.gz');
  return { status: run.status, log: run.stdout + run.stderr, output: existsSync(out) ? gunzipSync(readFileSync(out)).toString() : null };
}

test('packs the mapping.txt of an APK that R8 built', (t) => {
  const { status, output, log } = pack(t, { 'classes.dex': ['La/a;', r8('2fac2f38')] }, mappingOf('2fac2f38'));
  assert.equal(status, 0, log);
  assert.equal(output, mappingOf('2fac2f38'));
});

test('finds R8 in any dex file of the APK', (t) => {
  const { status, output, log } = pack(t, { 'classes.dex': ['La/a;'], 'classes2.dex': [r8('2fac2f38')] }, mappingOf('2fac2f38'));
  assert.equal(status, 0, log);
  assert.equal(output, mappingOf('2fac2f38'));
});

test('keeps nothing when R8 did not build the APK, whether there is a mapping.txt or not', (t) => {
  for (const mapping of [undefined, mappingOf('0ld')]) {
    const { status, output, log } = pack(t, { 'classes.dex': ['La/a;', d8] }, mapping);
    assert.equal(status, 0, log);
    assert.equal(output, null);
  }
});

test('fails when R8 built the APK and mapping.txt is missing or empty', (t) => {
  for (const mapping of [undefined, '']) {
    const { status, output, log } = pack(t, { 'classes.dex': [r8('2fac2f38')] }, mapping);
    assert.equal(status, 1, log);
    assert.match(log, /::error::.*mapping\.txt is missing/);
    assert.equal(output, null);
  }
});

test('fails on the mapping.txt of another build', (t) => {
  for (const mapping of [mappingOf('5753b633'), 'dev.example.Main -> a.a:\n']) {
    const { status, output, log } = pack(t, { 'classes.dex': [r8('2fac2f38')] }, mapping);
    assert.equal(status, 1, log);
    assert.match(log, /::error::.*is not the mapping\.txt of app\.apk/);
    assert.equal(output, null);
  }
});

test('fails on a file that is not an APK', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'works-android-mapping-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'app.apk'), 'not a zip');
  writeFileSync(join(dir, 'mapping.txt'), mappingOf('2fac2f38'));
  const run = spawnSync('bash', [script, 'app.apk', 'mapping.txt', 'out.gz'], { cwd: dir, encoding: 'utf8' });
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
  assert.equal(existsSync(join(dir, 'out.gz')), false);
});
