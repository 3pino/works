// node --test scripts/check-app.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { canonicalIcon, checkApp, checkBrandIcons, loadApps, readmeRows, validate } from './check-app.mjs';

const apps = loadApps();
const ICON = '<path d="M3 5v14"/><circle cx="8" cy="7" r="4"/>';
const app = {
  id: 'demo',
  name: 'Demo',
  description: 'ためし',
  repo: '3pino/demo',
  hue: 144,
  icon: ICON,
  identifier: 'dev.demo.app',
  platforms: ['android', 'linux', 'windows'],
  androidCertSha256: 'a'.repeat(64),
  androidMinSdk: 26,
  updaterPubkey: 'cHVia2V5',
};

test('apps.json: is valid', () => {
  assert.deepEqual(validate(apps), []);
});

test('apps.json: the README table lists every app as apps.json has it', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const rows = readme.split('\n').filter((l) => /^\| \[[^\]]+\]\(https:\/\/github\.com\/3pino\/[^)]+\) \|/.test(l));
  const expected = readmeRows(apps);
  assert.deepEqual(rows.slice(0, expected.length), expected);
});

test('canonicalIcon: one form for the same line art', () => {
  const pretty = '<svg\n  xmlns="http://www.w3.org/2000/svg"\n  width="24"\n>\n  <path d="M3 5v14" />\n  <circle cx="8" cy="7" r="4" />\n</svg>\n';
  assert.equal(canonicalIcon(pretty), ICON);
  assert.equal(canonicalIcon('<svg><path d="M2 2a2 2 0 0 1 -2 2"/></svg>'), '<path d="M2 2a2 2 0 0 1-2 2"/>');
});

test('validate: catches the mistakes', () => {
  assert.deepEqual(validate([app]), []);
  assert.match(validate([{ ...app, hue: 400 }]).join(), /hue/);
  assert.match(validate([{ ...app, platforms: ['linux'] }]).join(), /androidCertSha256/);
  assert.match(validate([{ ...app, androidMinSdk: undefined }]).join(), /androidMinSdk/);
  assert.match(validate([{ ...app, androidMinSdk: 19 }]).join(), /androidMinSdk/);
  assert.match(validate([{ ...app, icon: '<path d="M3 5v14" />' }]).join(), /canonicalIcon/);
  assert.match(validate([app, app]).join(), /twice/);
  assert.match(validate([{ ...app, name: 'demo' }]).join(), /official name/);
});

test('readmeRows: beta apps say so', () => {
  assert.deepEqual(readmeRows([{ ...app, beta: true }]), ['| [Demo](https://github.com/3pino/demo) | （ベータ版）ためし |']);
});

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'check-app-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  return root;
}

const good = {
  'icon.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n  ${ICON}\n</svg>\n`,
  'app/package.json': JSON.stringify({ scripts: { icons: 'npx --yes -p github:3pino/works#v0.16.0 make-app-icons --hue 144 && tauri icon' } }),
  'app/src/app.css': ':root {\n  --hue: 144;\n}\n',
  'app/src-tauri/tauri.conf.json': JSON.stringify({ identifier: 'dev.demo.app', plugins: { updater: { pubkey: 'cHVia2V5' } } }),
  '.github/workflows/release.yml': 'uses: 3pino/works/.github/actions/android-apk@v0.16.0\nruns-on: windows-latest\n',
};

test('checkApp: a matching repository passes', () => {
  assert.deepEqual(checkApp(app, repo(good)), []);
});

test('checkApp: names each difference', () => {
  const errors = checkApp(app, repo({
    ...good,
    'icon.svg': '<svg><path d="M3 6v14"/></svg>',
    'app/src/app.css': ':root {}\n',
    'app/src-tauri/tauri.conf.json': JSON.stringify({ identifier: 'dev.demo.tool' }),
    '.github/workflows/release.yml': 'runs-on: windows-latest\n',
  }));
  assert.equal(errors.length, 5);
  assert.match(errors.join('\n'), /icon\.svg/);
  assert.match(errors.join('\n'), /--hue is 248 \(the design-system default\)/);
  assert.match(errors.join('\n'), /identifier/);
  assert.match(errors.join('\n'), /updater pubkey/);
  assert.match(errors.join('\n'), /does not build android/);
});

test('checkBrandIcons: every app needs its logo', () => {
  const source = `export const BRAND_ICONS = {\n  'demo-logo': {\n    body: '<path d="M3 5v14"/><circle cx="8" cy="7" r="4"/>',\n    attrs: {},\n  },\n};`;
  assert.deepEqual(checkBrandIcons(source, [app]), []);
  assert.match(checkBrandIcons('', [app]).join(), /demo-logo: missing/);
});
