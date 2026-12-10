// node --test scripts/check-pins.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyFixes, changedNpmSpecs, findPins, latestVersion, stalePins } from './check-pins.mjs';

const brief = (pins) => pins.map((p) => `${p.line} ${p.repo} ${p.version} ${p.kind}`);

test('findPins: npm, Cargo, works (npx, raw URL, action) and GitHub Actions', () => {
  const text = [
    '"a": "github:3pino/design-system#v0.4.3",',
    '"b": "git+https://github.com/3pino/ui-kit-web.git#v0.3.9",',
    'tauri-kit = { git = "https://github.com/3pino/tauri-kit", tag = "v0.3.0" }',
    '  run: npx --yes -p github:3pino/works#v0.11.0 check-docs',
    '  run: curl -fsSL https://raw.githubusercontent.com/3pino/works/v0.10.0/scripts/retry-transient.sh -o x',
    '  - uses: 3pino/works/.github/actions/android-apk@v0.11.0',
    '  - uses: actions/checkout@v7',
    '  - uses: dtolnay/rust-toolchain@stable',
  ].join('\n');
  assert.deepEqual(brief(findPins(text)), [
    '1 3pino/design-system v0.4.3 full',
    '2 3pino/ui-kit-web v0.3.9 full',
    '3 3pino/tauri-kit v0.3.0 full',
    '4 3pino/works v0.11.0 full',
    '5 3pino/works v0.10.0 full',
    '6 3pino/works v0.11.0 full',
    '7 actions/checkout v7 major',
  ]);
});

test('findPins: a range, a branch and an ignored line are not pins', () => {
  const text = [
    '"peer": ">=0.4.1",',
    'uses: 3pino/works/.github/actions/release-create@main',
    'npm install git+https://github.com/3pino/ui-kit-web.git#v0.3.9 # check-pins:ignore',
  ].join('\n');
  assert.deepEqual(findPins(text), []);
});

test('latestVersion: the highest semver, or the highest major', () => {
  assert.equal(latestVersion(['v0.9.0', 'v0.10.0', 'v0.2.1', 'nightly', 'v0.10'], 'full'), 'v0.10.0');
  assert.equal(latestVersion(['v4', 'v5', 'v7', 'v7.0.1', 'v6.2.0'], 'major'), 'v7');
  assert.equal(latestVersion([], 'full'), null);
  assert.equal(latestVersion(['main'], 'major'), null);
});

test('stalePins and applyFixes: only the version is rewritten', () => {
  const text = 'a: github:3pino/works#v0.9.0 and github:3pino/works#v0.9.0\nuses: actions/checkout@v5\nuses: actions/setup-node@v7\n';
  const latest = { '3pino/works': 'v0.11.0', 'actions/checkout': 'v7', 'actions/setup-node': 'v7' };
  const stale = stalePins(findPins(text), (repo) => latest[repo]);
  assert.equal(stale.length, 3);
  assert.equal(
    applyFixes(text, stale),
    'a: github:3pino/works#v0.11.0 and github:3pino/works#v0.11.0\nuses: actions/checkout@v7\nuses: actions/setup-node@v7\n',
  );
  // an unknown latest version (null) is not stale
  assert.deepEqual(stalePins(findPins(text), () => null), []);
});

test('changedNpmSpecs: the dependencies to install by name after --fix (git dependencies keep their locked commit)', () => {
  const before = JSON.stringify({
    scripts: { icons: 'npx --yes -p github:3pino/works#v0.12.0 make-app-icons' },
    dependencies: { '@3pino/app-kit-web': 'github:3pino/app-kit-web#v0.7.0', svelte: '^5.0.0' },
    devDependencies: { '@3pino/ui-kit-web': 'git+https://github.com/3pino/ui-kit-web.git#v0.3.9' },
  });
  const pins = { '3pino/works': 'v0.13.0', '3pino/app-kit-web': 'v0.10.0', '3pino/ui-kit-web': 'v0.3.10' };
  const after = applyFixes(before, stalePins(findPins(before), (repo) => pins[repo]));
  // Scripts (npx) are not dependencies; they need no install
  assert.deepEqual(changedNpmSpecs(before, after), [
    '@3pino/app-kit-web@github:3pino/app-kit-web#v0.10.0',
    '@3pino/ui-kit-web@git+https://github.com/3pino/ui-kit-web.git#v0.3.10',
  ]);
  assert.deepEqual(changedNpmSpecs('not json', after), []);
});
