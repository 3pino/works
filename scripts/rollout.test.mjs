// node --test scripts/rollout.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkBrandIcons, fixBrandIcons, fixHue, fixIcon, canonicalIcon } from './check-app.mjs';
import { notificationXml, pathData, spacedPath } from './make-app-icons.mjs';
import { ciState, isReleaseRun, order, parseOptions } from './rollout.mjs';
import { brandLogos, compareVersions, isShipped, nextPatch } from './rollout-update.mjs';

test('order: a shared part comes before what pins it; apps make nobody wait', () => {
  const repo = (product, ...deps) => ({ product, deps: new Set(deps) });
  const repos = new Map([
    ['3pino/app', repo(true, '3pino/ui', '3pino/works', '3pino/server')],
    ['3pino/server', repo(true, '3pino/app', '3pino/works')],
    ['3pino/ui', repo(false, '3pino/ds', '3pino/works')],
    ['3pino/ds', repo(false, '3pino/works')],
    ['3pino/works', repo(false)],
  ]);
  const names = order(repos);
  assert.equal(names.length, 5);
  assert.deepEqual(names.filter((n) => !/app|server/.test(n)), ['3pino/works', '3pino/ds', '3pino/ui']);
  repos.get('3pino/ds').deps.add('3pino/ui');
  assert.throws(() => order(repos), /pin each other/);
});

test('ciState: every workflow of the commit has to pass', () => {
  const run = (workflow_id, status, conclusion, run_number = 1) => ({ workflow_id, event: 'pull_request', run_number, status, conclusion });
  assert.equal(ciState([]).state, 'waiting');
  assert.equal(ciState([run(1, 'completed', 'success'), run(2, 'in_progress', null)]).state, 'waiting');
  assert.equal(ciState([run(1, 'completed', 'success'), run(2, 'completed', 'skipped')]).state, 'success');
  assert.equal(ciState([run(1, 'completed', 'failure'), run(2, 'in_progress', null)]).state, 'failed');
  assert.equal(ciState([run(1, 'completed', 'cancelled', 1), run(1, 'completed', 'success', 2)]).state, 'success');
});

test('isReleaseRun: release.yml of a tag, the CI of a version commit and of wip', () => {
  const run = (over) => ({ status: 'in_progress', path: '.github/workflows/ci.yml', head_branch: 'main', head_commit: { message: 'Fix' }, ...over });
  assert.equal(isReleaseRun(run({})), false);
  const release = (over) => run({ path: '.github/workflows/release.yml', head_branch: 'v0.2.0-beta.1', ...over });
  assert.equal(isReleaseRun(release({})), true);
  assert.equal(isReleaseRun(release({ status: 'queued' })), true);
  assert.equal(isReleaseRun(release({ status: 'completed' })), false);
  // a cache build of the default branch
  assert.equal(isReleaseRun(release({ head_branch: 'master', head_commit: { message: 'v0.2.0' } })), false);
  assert.equal(isReleaseRun(run({ head_branch: 'wip' })), true);
  assert.equal(isReleaseRun(run({ head_commit: { message: 'v0.2.0: new screen' } })), true);
});

test('versions', () => {
  assert.equal(nextPatch('v0.28.2'), '0.28.3');
  assert.ok(compareVersions('v0.10.0', 'v0.9.9') > 0);
  assert.ok(compareVersions('v1.0.0', 'v1.0.0-beta.3') > 0);
  assert.equal(compareVersions('0.1.0', 'v0.1.0'), 0);
});

test('isShipped: only what reaches the users of a shared part', () => {
  const files = ['src', 'scripts', '!scripts/*.test.mjs', '!src/**/*.test.ts'];
  assert.ok(isShipped('src/a/b.ts', { files }));
  assert.ok(isShipped('scripts/check.mjs', { files }));
  assert.ok(!isShipped('scripts/check.test.mjs', { files }));
  assert.ok(!isShipped('src/a/b.test.ts', { files }));
  assert.ok(!isShipped('src/README.md', { files }));
  assert.ok(!isShipped('vite.config.ts', { files }));
  assert.ok(isShipped('hooks/pre-push', { files }));
  assert.ok(isShipped('.github/actions/x/action.yml', { files }));
  // without `files`, everything but documents, tests and CI
  assert.ok(isShipped('crates/kit/src/lib.rs'));
  assert.ok(!isShipped('.github/workflows/ci.yml'));
  assert.ok(!isShipped('Cargo.lock'));
  assert.ok(!isShipped('CONTRIBUTING.md'));
  const pkg = (over) => JSON.stringify({ name: 'x', version: '1.0.0', peerDependencies: { a: '>=1' }, devDependencies: { b: '1' }, ...over });
  assert.ok(!isShipped('package.json', { before: pkg(), after: pkg({ version: '1.0.1', devDependencies: { b: '2' } }) }));
  assert.ok(isShipped('package.json', { before: pkg(), after: pkg({ peerDependencies: { a: '>=2' } }) }));
});

const LOGO = '<path d="M3 5v14"/><circle cx="8" cy="7" r="4"/>';

test('the logo fixes agree with the checks', () => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n  <path d="M1 1h2" />\n</svg>\n';
  const fixed = fixIcon(source, LOGO);
  assert.equal(canonicalIcon(fixed), LOGO);
  assert.equal(fixed, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n  <path d="M3 5v14"/>\n  <circle cx="8" cy="7" r="4"/>\n</svg>\n');
  assert.equal(fixHue('"icons": "npx -p x make-app-icons --hue 248 && tauri icon"', 144), '"icons": "npx -p x make-app-icons --hue 144 && tauri icon"');
  assert.equal(fixHue(':root {\n  --hue: 248;\n}\n', 144), ':root {\n  --hue: 144;\n}\n');

  const brand = "export const BRAND_ICONS: Record<string, CustomIconData> = {\n  'old-logo': {\n    body: '<path d=\"M1 1h2\"/>',\n    attrs: {},\n  },\n};\n";
  const apps = [{ id: 'old', icon: LOGO }, { id: 'new', icon: LOGO }];
  const both = fixBrandIcons(brand, apps);
  assert.deepEqual(checkBrandIcons(both, apps), []);
  assert.equal(fixBrandIcons(both, apps), both);
  assert.match(brandLogos(both, 'old'), /M3 5v14/);
  assert.equal(brandLogos(both, 'other'), '');
});

test('the Android path data sets every number apart', () => {
  assert.equal(spacedPath('M14 3H4a2 2 0 00-2 2v16'), 'M14 3H4a2 2 0 0 0 -2 2v16');
  assert.equal(spacedPath('a2 2 0 01-.4 1.2L2.2.5'), 'a2 2 0 0 1 -.4 1.2L2.2 .5');
  assert.throws(() => spacedPath('M1 x'), /cannot read/);
  assert.deepEqual(pathData('<path d="m2 2 20 20"/><circle cx="12" cy="7" r="4"/><line x1="1" y1="2" x2="3" y2="4"/>'), [
    'm2 2 20 20',
    'M8 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0z',
    'M1 2L3 4',
  ]);
  assert.match(pathData('<rect x="3" y="3" width="18" height="18" rx="4"/>')[0], /^M7 3h10a4 4 0 0 1 4 4v10/);
  assert.equal(pathData('<rect x="1" y="2" width="3" height="4"/>')[0], 'M1 2h3v4h-3z');
  const xml = notificationXml(LOGO);
  assert.equal(xml.match(/<path/g).length, 2);
  assert.match(xml, /android:strokeColor="#FFFFFFFF"/);
});

test('parseOptions', () => {
  assert.deepEqual(parseOptions(['--only', 'a,b', '--version', 'a=v1.2.0', '--dry-run']), {
    help: false,
    dryRun: true,
    only: ['a', 'b'],
    skip: [],
    versions: { a: '1.2.0' },
  });
  assert.throws(() => parseOptions(['--version', 'a']), /--version needs/);
});
