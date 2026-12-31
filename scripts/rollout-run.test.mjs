// node --test scripts/rollout-run.test.mjs (needs git)
// rollout run from end to end on local repositories: https://github.com/ is rewritten to them, and pull requests and
// CI are stood in for by an object that works on the same repositories.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Rollout } from './rollout.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const OLD = '<path d="M1 1h2"/>';
const NEW = '<path d="M3 5v14"/>';
const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n  ${inner}\n</svg>\n`;

const base = mkdtempSync(join(tmpdir(), 'rollout-test-'));
after(() => rmSync(base, { recursive: true, force: true }));
for (const k of Object.keys(process.env)) if (/^(GITHUB_|GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE)/.test(k)) delete process.env[k];
process.env.GIT_CONFIG_NOSYSTEM = '1';

/** A set of repositories under its own directory: works (v0.1.0), a shared part `kit`, and the apps `demo` and `solo`. */
function world(name) {
  const root = join(base, name);
  mkdirSync(root, { recursive: true });
  process.env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig');
  // the rewritten URL still reads github.com/3pino/<name>: check-pins tells the repository itself from it
  writeFileSync(
    process.env.GIT_CONFIG_GLOBAL,
    `[user]\n\tname = t\n\temail = t@example.com\n[url "${pathToFileURL(root).href}/github.com/"]\n\tinsteadOf = https://github.com/\n`,
  );
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const bare = (repo) => join(root, 'github.com', '3pino', `${repo}.git`);

  /** Commits files to the default branch, from a throwaway clone. */
  let clones = 0;
  const commit = (repo, files, message, { branch = 'main', tag } = {}) => {
    const dir = join(root, 'clones', String(clones++));
    git(root, 'clone', '-q', bare(repo), dir);
    if (branch !== 'main') git(dir, 'checkout', '-q', '-B', branch, `origin/${branch}`);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '--allow-empty', '-m', message);
    git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    if (tag) {
      git(dir, 'tag', '-a', tag, '-m', tag);
      git(dir, 'push', '-q', 'origin', tag);
    }
  };
  const create = (repo, files, tag) => {
    mkdirSync(bare(repo), { recursive: true });
    git(bare(repo), 'init', '-q', '--bare', '-b', 'main');
    commit(repo, files, 'first', { tag });
  };

  const hook = (version) => `#!/bin/sh\n# works の hooks/pre-push のコピー\nexec npx --yes -p github:3pino/works#${version} check-push --hook "$@"\n`;
  const ci = 'jobs:\n  check:\n    steps:\n      - run: npx --yes -p github:3pino/works#v0.1.0 check-pins\n';
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const apps = (icon) =>
    json({ apps: [{ id: 'demo', repo: '3pino/demo', hue: 144, icon }, { id: 'solo', repo: '3pino/solo', hue: 24, icon: OLD }] });

  const worksFiles = Object.fromEntries(['check-pins', 'release-version', 'make-app-icons'].map((s) => [`scripts/${s}.mjs`, '']));
  create('works', {
    ...worksFiles,
    'package.json': json({ name: 'works', version: '0.1.0', files: ['apps.json', 'scripts'] }),
    'apps.json': apps(OLD),
    'android.json': '{}\n',
    'README.md': '# works\n\n最終更新: v0.1.0\n\nnpx -p github:3pino/works#v0.1.0 check-docs\n',
    'hooks/pre-push': hook('v0.1.0'),
  });
  // the real tools, so that the check before a tag is the real one
  const tools = join(root, 'tools');
  git(root, 'clone', '-q', bare('works'), tools);
  for (const s of ['check-pins', 'release-version', 'make-app-icons']) copyFileSync(join(SCRIPTS, `${s}.mjs`), join(tools, 'scripts', `${s}.mjs`));
  copyFileSync(join(SCRIPTS, '..', 'android.json'), join(tools, 'android.json'));
  git(tools, 'commit', '-q', '-am', 'tools');
  git(tools, 'push', '-q', 'origin', 'HEAD:main');
  git(tools, 'tag', 'v0.1.0');
  git(tools, 'push', '-q', 'origin', 'v0.1.0');

  create('kit', {
    'package.json': json({ name: '@3pino/kit', version: '0.1.0', files: ['src'] }),
    'src/brandIcons.ts': `export const BRAND_ICONS = {\n  'demo-logo': {\n    body: '${OLD}',\n  },\n  'solo-logo': {\n    body: '${OLD}',\n  },\n};\n`,
    '.github/workflows/ci.yml': ci,
  }, 'v0.1.0');
  create('demo', {
    'icon.svg': svg(OLD),
    'scripts/version-files.txt': 'package.json\n',
    'package.json': json({ version: '1.0.0', dependencies: { '@3pino/kit': 'github:3pino/kit#v0.1.0' } }),
    '.github/workflows/release.yml': ci,
    '.githooks/pre-push': hook('v0.1.0'),
  }, 'v1.0.0');
  create('solo', { 'icon.svg': svg(OLD), 'scripts/version-files.txt': 'package.json\n', 'package.json': json({ version: '1.0.0' }), '.github/workflows/ci.yml': ci });

  const tags = (repo) => git(bare(repo), 'tag', '--list').split('\n').filter(Boolean);
  const read = (repo, path, ref = 'main') => git(bare(repo), 'show', `${ref}:${path}`);

  // pull requests and CI
  const prs = [];
  const failing = new Set();
  const busy = [];
  const hooks = { onRuns: null };
  const head = (repo, branch) => git(bare(repo), 'rev-parse', `refs/heads/${branch}`);
  const short = (repo) => repo.split('/')[1];
  const host = {
    url: (repo) => `https://github.com/${repo}.git`,
    openPRs: async (repo) =>
      prs.filter((p) => p.repo === repo && p.state === 'OPEN').map((p) => ({ ...p, headRefOid: head(short(repo), p.headRefName) })),
    createPR: async (repo, { head: branch, base: into, title, body }) => {
      const number = prs.length + 1;
      const pr = { repo, number, url: `https://github.com/${repo}/pull/${number}`, headRefName: branch, baseRefName: into, title, body, state: 'OPEN', isCrossRepository: false };
      prs.push(pr);
      return pr;
    },
    editPR: async (repo, number, change) => Object.assign(prs[number - 1], change),
    closePR: async (repo, number) => (prs[number - 1].state = 'CLOSED'),
    viewPR: async (repo, number) => ({ state: prs[number - 1].state, mergeable: 'MERGEABLE' }),
    mergePR: async (repo, number, sha) => {
      const pr = prs[number - 1];
      const dir = bare(short(repo));
      assert.equal(head(short(repo), pr.headRefName), sha);
      const tree = git(dir, 'merge-tree', '--write-tree', 'main', sha);
      const merged = git(dir, 'commit-tree', tree, '-p', 'main', '-p', sha, '-m', `Merge pull request #${number}`);
      git(dir, 'update-ref', 'refs/heads/main', merged);
      git(dir, 'update-ref', '-d', `refs/heads/${pr.headRefName}`);
      pr.state = 'MERGED';
    },
    runs: async (repo, sha) => {
      await hooks.onRuns?.(short(repo), sha);
      return [{ id: 1, workflow_id: 1, event: 'push', run_number: 1, status: 'completed', conclusion: failing.has(short(repo)) ? 'failure' : 'success', html_url: `https://ci/${short(repo)}` }];
    },
    failedJob: async (repo) => `https://ci/${short(repo)}/job`,
    recentRuns: async (repo) => (busy.length > 0 && short(repo) === busy[0].repo ? [busy.shift().run] : []),
  };

  const run = async (options = {}) => {
    const output = [];
    const work = mkdtempSync(join(root, 'work-'));
    const rollout = new Rollout({ host, work, log: (line) => output.push(line), pollMs: 1, ...options });
    const complete = await rollout.run(options);
    return { complete, output: output.join('\n') };
  };
  /** A new logo for demo in works. */
  const newLogo = () => commit('works', { 'apps.json': apps(NEW) }, 'new logo');
  return { run, commit, git, bare, tags, read, prs, failing, busy, hooks, newLogo };
}

test('a new logo goes through works and the shared part to the apps, and a second run has nothing to do', async () => {
  const w = world('logo');
  w.newLogo();

  const listed = await w.run({ dryRun: true });
  assert.match(listed.output, /works: .*tag v0\.1\.1/);
  assert.match(listed.output, /kit: .*logos src\/brandIcons\.ts.*tag v0\.1\.1/);
  assert.match(listed.output, /demo: .*kit v0\.1\.0 → v0\.1\.1.*logos icon\.svg/);
  assert.equal(w.prs.length, 0);
  assert.deepEqual(w.tags('works'), ['v0.1.0']);

  const first = await w.run();
  assert.ok(first.complete, first.output);
  assert.deepEqual(w.tags('works'), ['v0.1.0', 'v0.1.1'], first.output);
  assert.deepEqual(w.tags('kit'), ['v0.1.0', 'v0.1.1'], first.output);
  // apps are merged, never released
  assert.deepEqual(w.tags('demo'), ['v1.0.0']);
  assert.match(w.read('works', 'README.md'), /works#v0\.1\.1/);
  assert.match(w.read('works', 'hooks/pre-push'), /works#v0\.1\.1/);
  assert.match(w.read('kit', 'src/brandIcons.ts'), new RegExp(`'demo-logo': \\{\\s*body: '${NEW}'`));
  assert.match(w.read('kit', 'package.json'), /"version": "0\.1\.1"/);
  assert.match(w.read('demo', 'icon.svg'), /M3 5v14/);
  assert.match(w.read('demo', 'package.json'), /kit#v0\.1\.1/);
  assert.match(w.read('demo', '.githooks/pre-push'), /works#v0\.1\.1/);
  assert.match(w.read('solo', '.github/workflows/ci.yml'), /works#v0\.1\.1/);
  assert.ok(w.prs.every((p) => p.state === 'MERGED'));

  const count = w.prs.length;
  const again = await w.run();
  assert.ok(again.complete, again.output);
  assert.equal(w.prs.length, count, again.output);
  assert.match(again.output, /✓ demo: no change/);
});

test('a failure stops what needs it and nothing else, and the next run goes on with the same pull request', async () => {
  const w = world('failure');
  w.newLogo();
  w.failing.add('kit');

  const first = await w.run();
  assert.equal(first.complete, false);
  assert.match(first.output, /✗ kit: failed: CI failed https:\/\/ci\/kit\/job/);
  assert.match(first.output, /✗ demo: not run: waiting for kit/);
  assert.match(first.output, /✓ solo: merged/);
  assert.deepEqual(w.tags('kit'), ['v0.1.0']);
  const open = w.prs.filter((p) => p.state === 'OPEN');
  assert.deepEqual(open.map((p) => p.repo), ['3pino/kit']);

  w.failing.clear();
  const second = await w.run();
  assert.ok(second.complete, second.output);
  assert.equal(open[0].state, 'MERGED');
  assert.equal(w.prs.filter((p) => p.repo === '3pino/kit').length, 1);
  assert.deepEqual(w.tags('kit'), ['v0.1.0', 'v0.1.1']);
});

test('takes in the default branch when it moves, and waits for a release before a tag', async () => {
  const w = world('moved');
  w.newLogo();
  let moved = false;
  w.hooks.onRuns = (repo) => {
    if (repo !== 'demo' || moved) return;
    moved = true;
    w.commit('demo', { 'other.txt': 'from somebody else\n' }, 'another change');
  };
  const release = { repo: 'demo', run: { status: 'in_progress', path: '.github/workflows/release.yml', head_branch: 'v1.0.1', html_url: 'https://ci/release' } };
  w.busy.push(release, release);

  const { complete, output } = await w.run();
  assert.ok(complete, output);
  assert.match(output, /demo: main has new commits/);
  assert.match(output, /a release is running; waiting before tag v0\.1\.1: https:\/\/ci\/release/);
  assert.equal(w.read('demo', 'other.txt'), 'from somebody else');
  assert.match(w.read('demo', 'icon.svg'), /M3 5v14/);
  assert.equal(w.prs.filter((p) => p.repo === '3pino/demo').length, 1);
});

test('does not merge a pull request that holds somebody else\'s commit', async () => {
  const w = world('foreign');
  w.newLogo();
  w.failing.add('solo');
  await w.run();
  const pr = w.prs.find((p) => p.repo === '3pino/solo' && p.state === 'OPEN');
  w.commit('solo', { 'fix.txt': 'by hand\n' }, 'Fix the build', { branch: pr.headRefName });
  w.failing.clear();

  const { complete, output } = await w.run();
  assert.equal(complete, false);
  assert.match(output, /✗ solo: failed: commits not made by rollout/);
  assert.equal(pr.state, 'OPEN');
});
