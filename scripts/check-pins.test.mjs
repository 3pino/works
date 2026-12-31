// node --test scripts/check-pins.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyFixes, changedNpmSpecs, findPins, isUnpublished, latestBeta, latestVersion, npmInstallCommands, pinDifference, releaseVersion, selfTarget, stalePins, staleLocks, usesRelease } from './check-pins.mjs';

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

test('findPins: other actions by their major version (the repo, not the path)', () => {
  const text = [
    '  - uses: gradle/actions/setup-gradle@v6',
    '  - uses: tauri-apps/tauri-action@v0',
    '  - uses: Swatinem/rust-cache@v2',
    '  - uses: zmkfirmware/zmk/.github/workflows/build-user-config.yml@v0.3',
    '  - uses: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0',
    '  - uses: ./.github/workflows/env-daemons.yml',
  ].join('\n');
  assert.deepEqual(brief(findPins(text)), [
    '1 gradle/actions v6 major',
    '2 tauri-apps/tauri-action v0 major',
    '3 Swatinem/rust-cache v2 major',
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

test('latestBeta: the last beta tag of a stable version', () => {
  const tags = ['v1.2.0', 'v1.2.0-beta.9', 'v1.2.0-beta.10', 'v1.2.0-beta.2', 'v1.2.1-beta.11', 'v11.2.0-beta.12'];
  assert.equal(latestBeta('v1.2.0', tags), 'v1.2.0-beta.10');
  assert.equal(latestBeta('v1.3.0', tags), null);
  // a beta does not come from a beta
  assert.equal(latestBeta('v1.2.0-beta.10', tags), null);
  assert.equal(latestBeta(null, tags), null);
});

test('pinDifference: the repositories pinned at other versions, without the pins to itself', () => {
  const pins = (...lines) => findPins(lines.join('\n'));
  const beta = pins('github:3pino/kit#v0.1.0', 'uses: actions/checkout@v7', 'github:3pino/app#v1.0.0', 'github:3pino/works#v0.2.0');
  // where and how often a version is pinned does not matter, nor does the version of the repository itself
  const same = pins('uses: actions/checkout@v7', 'github:3pino/works#v0.2.0', 'github:3pino/kit#v0.1.0', 'github:3pino/kit#v0.1.0');
  assert.deepEqual(pinDifference(beta, same, '3pino/app'), []);
  const other = pins('github:3pino/kit#v0.1.0', 'uses: actions/checkout@v8', 'github:3pino/new#v0.1.0', 'github:3pino/app#v1.1.0');
  assert.deepEqual(pinDifference(beta, other, '3pino/app'), [
    { repo: '3pino/new', there: '', here: 'v0.1.0' },
    { repo: '3pino/works', there: 'v0.2.0', here: '' },
    { repo: 'actions/checkout', there: 'v7', here: 'v8' },
  ]);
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

test('staleLocks: a 3pino git dependency whose lock holds another version than the pinned tag', () => {
  const pkg = JSON.stringify({
    dependencies: {
      '@3pino/app-kit-web': 'git+https://github.com/3pino/app-kit-web.git#v0.10.0',
      '@3pino/design-system': 'github:3pino/design-system#v0.4.3',
      svelte: '^5.0.0',
      other: 'github:someone/other#v1.0.0',
    },
    devDependencies: { '@3pino/ui-kit-web': 'github:3pino/ui-kit-web#v0.3.11' },
  });
  const lock = JSON.stringify({
    packages: {
      '': {},
      'node_modules/@3pino/app-kit-web': { version: '0.9.0' },
      'node_modules/@3pino/design-system': { version: '0.4.3' },
      'node_modules/svelte': { version: '5.1.0' },
      'node_modules/other': { version: '0.0.1' },
    },
  });
  // Only 3pino packages: their tag is their version. A missing package is behind too
  assert.deepEqual(staleLocks(pkg, lock), [
    { name: '@3pino/app-kit-web', spec: 'git+https://github.com/3pino/app-kit-web.git#v0.10.0', field: 'dependencies', pinned: '0.10.0', locked: '0.9.0' },
    { name: '@3pino/ui-kit-web', spec: 'github:3pino/ui-kit-web#v0.3.11', field: 'devDependencies', pinned: '0.3.11', locked: null },
  ]);
  assert.deepEqual(staleLocks('not json', lock), []);
});

test('npmInstallCommands: dev dependencies are installed with -D (a plain install fails for a peer dependency)', () => {
  const pkg = JSON.stringify({
    peerDependencies: { '@3pino/ui-kit-web': '>=0.3.0' },
    dependencies: { '@3pino/app-kit-web': 'github:3pino/app-kit-web#v0.10.0' },
    devDependencies: { '@3pino/ui-kit-web': 'github:3pino/ui-kit-web#v0.3.11' },
  });
  assert.deepEqual(npmInstallCommands(pkg, ['@3pino/app-kit-web@github:3pino/app-kit-web#v0.10.0', '@3pino/ui-kit-web@github:3pino/ui-kit-web#v0.3.11']), [
    'npm install "@3pino/app-kit-web@github:3pino/app-kit-web#v0.10.0"',
    'npm install -D "@3pino/ui-kit-web@github:3pino/ui-kit-web#v0.3.11"',
  ]);
});

test('findPins: a reusable workflow of works', () => {
  assert.deepEqual(brief(findPins('    uses: 3pino/works/.github/workflows/x.yml@v0.18.0')), ['1 3pino/works v0.18.0 full']);
});

test('androidPins: the versions that differ from android.json, and --fix rewrites them', async () => {
  const { androidPins } = await import('./check-pins.mjs');
  const table = { agp: '9.5.2', gradle: '9.9.2', compileSdk: 37, targetSdk: 37, ndk: '29.0.14206865', java: 21 };
  const text = [
    '        classpath("com.android.tools.build:gradle:9.4.0")',
    'distributionUrl=https\\://services.gradle.org/distributions/gradle-9.9.2-bin.zip',
    '    compileSdk = 36',
    '        targetSdk = 37',
    '      NDK_VERSION: 28.1.13356709',
    '          java-version: 17',
    'JAVA_HOME=/usr/lib/jvm/java-25-openjdk-amd64',
    '    compileSdk = 35 // check-pins:ignore',
  ].join('\n');
  const found = androidPins(text, table);
  assert.deepEqual(found.map((p) => `${p.line} ${p.key} ${p.version}`), [
    '1 agp 9.4.0',
    '3 compileSdk 36',
    '5 ndk 28.1.13356709',
    '6 java 17',
    '7 java 25',
  ]);
  const fixed = applyFixes(text, found);
  assert.deepEqual(androidPins(fixed, table), []);
  assert.match(fixed, /java-21-openjdk/);
});

test('android.json: the defaults of the tauri-build action are its versions', async () => {
  const { readFileSync } = await import('node:fs');
  const table = JSON.parse(readFileSync(new URL('../android.json', import.meta.url), 'utf8'));
  const action = readFileSync(new URL('../.github/actions/tauri-build/action.yml', import.meta.url), 'utf8');
  const defaultOf = (input) => new RegExp(`\\n  ${input}:\\n(?:    .*\\n)*?    default: '?([\\w.]+)'?`).exec(action)?.[1];
  assert.equal(defaultOf('ndk-version'), table.ndk);
  assert.equal(defaultOf('java-version'), String(table.java));
});

test('usesRelease: only the listed repositories, not their own pins nor a beta pin', () => {
  const pinsOf = (text) => findPins(text).map((p) => usesRelease(p, '3pino/disnans'));
  assert.deepEqual(pinsOf('s = { git = "https://github.com/3pino/pino-works-server", tag = "v0.3.14" }'), [true]);
  assert.deepEqual(pinsOf('"a": "github:3pino/ui-kit-web#v0.4.3"'), [false]);
  assert.deepEqual(pinsOf('"a": "github:3pino/pino-works-server#v0.3.14-beta.1"'), [false]);
  const [own] = findPins('github:3pino/pino-works-server#v0.3.14');
  assert.equal(usesRelease(own, '3pino/pino-works-server'), false);
});

test('releaseVersion: the tag that releases/latest redirects to, else an error', () => {
  const headers = (to) => `HTTP/2 302 \r\ncontent-type: text/html\r\nlocation: ${to}\r\n\r\n`;
  assert.equal(releaseVersion(headers('https://github.com/3pino/pino-works-server/releases/tag/v0.3.14')), 'v0.3.14');
  // no published release, or a page that did not redirect
  assert.throws(() => releaseVersion(headers('https://github.com/3pino/works/releases')));
  assert.throws(() => releaseVersion('HTTP/2 200 \r\n\r\n'));
});

test('a pin ahead of the published release is not published; an older one is behind', () => {
  assert.equal(isUnpublished('v0.3.14', 'v0.3.13'), true);
  assert.equal(isUnpublished('v0.10.0', 'v0.9.0'), true);
  assert.equal(isUnpublished('v0.3.13', 'v0.3.14'), false);
  assert.equal(isUnpublished('v0.3.14', 'v0.3.14'), false);
});

test('selfTarget: accepts a bumped local stable version before its tag is pushed, and ignores betas', () => {
  assert.deepEqual(selfTarget('https://github.com/3pino/works.git', '{"version":"0.19.0"}'), {
    repo: '3pino/works',
    version: 'v0.19.0',
  });
  assert.deepEqual(selfTarget('git@github.com:3pino/pino-works-server.git', '', '[package]\nversion = "0.3.9"\n'), {
    repo: '3pino/pino-works-server',
    version: 'v0.3.9',
  });
  assert.equal(selfTarget('https://github.com/3pino/widfull.git', '{"version":"0.0.1-beta.4"}'), null);
  assert.equal(selfTarget('https://github.com/other/repo.git', '{"version":"1.0.0"}'), null);
});
