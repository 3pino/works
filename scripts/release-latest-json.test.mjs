// node --test scripts/release-latest-json.test.mjs (needs bash and jq)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('./release-latest-json.sh', import.meta.url));
function render(version, app = 'disnans') {
  const dir = mkdtempSync(join(tmpdir(), 'works-latest-json-'));
  try {
    writeFileSync(join(dir, 'gh'), [
      '#!/bin/sh',
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = --dir ]; then shift; dest=$1; fi',
      '  shift',
      'done',
      'for name in "${TEST_APP}_${TEST_VERSION}_amd64.AppImage" "${TEST_APP}_${TEST_VERSION}_amd64.deb" "${TEST_APP}_${TEST_VERSION}_x64-setup.exe"; do',
      '  printf "signature:%s\\n" "$name" > "$dest/$name.sig"',
      'done',
      '',
    ].join('\n'), { mode: 0o755 });
    execFileSync('bash', [script, `v${version}`, version, `3pino/${app}`, app], {
      cwd: dir,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TMPDIR: dir, TEST_VERSION: version, TEST_APP: app },
    });
    return JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('pins every platform URL and signature to the same release tag', () => {
  const data = render('0.2.1');
  assert.equal(data.version, '0.2.1');
  assert.equal(Object.keys(data.platforms).length, 5);
  for (const platform of Object.values(data.platforms)) {
    assert.match(platform.url, /^https:\/\/github\.com\/3pino\/disnans\/releases\/download\/v0\.2\.1\//);
    assert.equal(platform.signature.trim(), `signature:${platform.url.split('/').at(-1)}`);
  }
  const next = render('0.2.2');
  assert.match(next.platforms['windows-x86_64'].url, /\/v0\.2\.2\/disnans_0\.2\.2_x64-setup\.exe$/);
  // Old metadata must not depend on /latest/, so a newer release does not change it.
  assert.ok(Object.values(data.platforms).every((p) => !p.url.includes('/latest/')));
});

test('puts the app name in URLs and file names', () => {
  for (const app of ['disnans', 'fixplor', 'offsave']) {
    const data = render('1.0.0', app);
    assert.equal(data.platforms['linux-x86_64-deb'].url, `https://github.com/3pino/${app}/releases/download/v1.0.0/${app}_1.0.0_amd64.deb`);
  }
});

test('fails when an argument is missing', () => {
  assert.throws(() => execFileSync('bash', [script, 'v1.0.0', '1.0.0', '3pino/x'], { stdio: 'pipe' }));
});
