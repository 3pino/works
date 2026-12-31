#!/usr/bin/env node
// Takes changes of the shared parts into every 3pino Works repository, through pull requests and CI (no dependencies).
//
//   rollout                    update what is behind: a pull request per repository, wait for CI, merge,
//                              and tag the shared parts that changed
//   rollout --dry-run          only list what would change
//   rollout --only a,b         these repositories only; --skip a,b: all but these
//   rollout --version a=1.2.0  the next version of a shared part (default: the version its package.json declares,
//                              when that is newer than the tag, else the next patch)
//
// The repositories are works, the apps of apps.json and every 3pino repository they pin; the order comes from the
// pins in package.json, Cargo.toml, workflows and hooks. A repository with scripts/version-files.txt (an app, the
// server) is only merged; the others are shared parts, tagged when what their users get has changed. Apps are never
// released. Before a tag, rollout waits until no app is being released.
//
// Nothing is kept between runs: run it again to go on. It works in clones under the temporary directory, with this
// device's git and gh logins, and only merges its own pull requests (branch rollout/…, commits with `Rollout: true`).
// Needs git, gh, node, npm, cargo, and inkscape for icons. Nothing is compiled.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { findPins, latestVersion, parseTagRefs, RELEASE_REPOS } from './check-pins.mjs';
import { exec, execRetry, githubHost } from './rollout-github.mjs';
import {
  brandLogos, compareVersions, DEPENDENCY_FILE, frontendDir, isShipped, nextPatch, outdatedIcons, pinnedIn,
  refreshCargoLocks, refreshNpmLocks, runIcons, setVersion, syncHooks, textsOf, updateLogos, updatePins,
} from './rollout-update.mjs';

const WORKS = '3pino/works';
const MARKER = '<!-- rollout -->';
const TRAILER = 'Rollout: true';
const BRANCH_PREFIX = 'rollout/';
const PASSED = ['success', 'skipped', 'neutral'];
/** How often a wait that goes on says so again. */
const REMIND_MS = 10 * 60_000;

/** Why a repository cannot be finished now; `url` is where to look. */
export class Stop extends Error {
  constructor(message, url) {
    super(message);
    this.url = url;
  }
}

/** The workflow runs of a commit, taken together: waiting, success, or failed (with the run). */
export function ciState(runs) {
  const latest = new Map();
  for (const run of runs) {
    const key = `${run.workflow_id} ${run.event}`;
    if (!latest.has(key) || latest.get(key).run_number < run.run_number) latest.set(key, run);
  }
  const list = [...latest.values()];
  const failed = list.find((r) => r.status === 'completed' && !PASSED.includes(r.conclusion));
  if (failed) return { state: 'failed', run: failed };
  return { state: list.length > 0 && list.every((r) => r.status === 'completed') ? 'success' : 'waiting' };
}

/**
 * Whether a run belongs to a release that is going on: the release workflow of a tag, the CI of a version bump commit,
 * or the CI of a `wip` branch (which moves the default branch when it passes).
 */
export function isReleaseRun(run) {
  if (run.status === 'completed') return false;
  const version = /^v\d+\.\d+\.\d+/;
  // release.yml also builds the default branch without publishing (for its caches), so only its run of a tag counts
  if (/\/release\.yml\b/.test(run.path)) return version.test(run.head_branch);
  return run.head_branch === 'wip' || version.test(run.head_commit?.message ?? '');
}

/** The repositories so that each comes after the shared parts it pins. `repos`: repo -> { product, deps }. */
export function order(repos) {
  const out = [];
  const seen = new Map();
  const visit = (repo, path) => {
    if (seen.get(repo) === 'done') return;
    if (seen.get(repo) === 'open') throw new Error(`the shared parts pin each other: ${[...path, repo].join(' -> ')}`);
    seen.set(repo, 'open');
    for (const dep of [...repos.get(repo).deps].sort()) {
      // apps and the server are never tagged, so nothing waits for them
      if (dep !== repo && repos.has(dep) && !repos.get(dep).product) visit(dep, [...path, repo]);
    }
    seen.set(repo, 'done');
    out.push(repo);
  };
  for (const repo of [...repos.keys()].sort()) visit(repo, []);
  return out;
}

const short = (repo) => repo.slice(repo.indexOf('/') + 1);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const stamp = () => new Date().toISOString().replace(/\D/g, '').slice(0, 14);

/** `works v0.1.0 → v0.2.0, kit v1.0.0 → v1.1.0` */
function pinList(pins) {
  const byRepo = new Map();
  for (const p of pins) {
    const entry = byRepo.get(p.repo) ?? { from: new Set(), to: p.to };
    entry.from.add(p.from);
    byRepo.set(p.repo, entry);
  }
  return [...byRepo].map(([repo, { from, to }]) => `${short(repo)} ${[...from].join('/')} → ${to}`).join(', ');
}

export class Rollout {
  constructor({ host, work, log = console.log, versions = {}, only = null, skip = [], pollMs = 30_000 }) {
    Object.assign(this, { host, work, print: log, versions, only, skip, pollMs });
    this.repos = new Map();
    this.worksCache = new Map();
    this.majors = new Map();
  }

  log(r, message) {
    this.print(`${r.name}: ${message}`);
  }

  git(r, ...args) {
    return execRetry('git', args, { cwd: r.dir });
  }

  /** Fetches, one at a time for each clone. */
  fetch(r) {
    const done = r.queue.then(() => this.git(r, 'fetch', '--quiet', '--prune', '--tags', 'origin'));
    r.queue = done.catch(() => {});
    return done;
  }

  async show(r, ref, path) {
    try {
      return await this.git(r, 'show', `${ref}:${path}`);
    } catch {
      return null;
    }
  }

  async head(r) {
    return (await this.git(r, 'rev-parse', `origin/${r.branch}`)).trim();
  }

  async isAncestor(r, commit, of) {
    try {
      await this.git(r, 'merge-base', '--is-ancestor', commit, of);
      return true;
    } catch (e) {
      if (e.code !== 1) throw e;
      return false;
    }
  }

  /** Whether the default branch has a commit that `sha` does not. */
  async moved(r, sha) {
    await this.fetch(r);
    return !(await this.isAncestor(r, `origin/${r.branch}`, sha));
  }

  async checkout(r, ref) {
    await this.git(r, 'checkout', '--quiet', '--force', '--detach', ref);
    await this.git(r, 'clean', '-fdxq');
  }

  /** The version the others have to pin: the highest tag, or the published release where files are downloaded. */
  latest(repo) {
    // while only listing, one reading of each repository is enough
    if (this.listed?.has(repo)) return this.listed.get(repo);
    const version = this.readLatest(repo);
    this.listed?.set(repo, version);
    return version;
  }

  async readLatest(repo) {
    try {
      if (RELEASE_REPOS.has(repo)) return await this.host.published(repo);
      const out = await execRetry('git', ['ls-remote', '--tags', this.host.url(repo)]);
      return latestVersion([...parseTagRefs(out).keys()], 'full');
    } catch (e) {
      throw new Error(`could not read the latest version of ${repo}: ${e.message}`);
    }
  }

  /** The newest major tag (`vN`) of an action's repository, or null when it has none. */
  latestMajor(repo) {
    if (!this.majors.has(repo)) {
      const read = execRetry('git', ['ls-remote', '--tags', this.host.url(repo)]).then((out) => latestVersion([...parseTagRefs(out).keys()], 'major'));
      this.majors.set(repo, read);
    }
    return this.majors.get(repo);
  }

  /** The latest version of everything the checkout pins: { latest, majors } as updatePins takes them. */
  async latestPins(r, latestOf) {
    const latest = {};
    const majors = {};
    const pins = textsOf(r.dir).flatMap(({ text }) => findPins(text));
    await Promise.all(
      pins.map(async ({ repo, kind }) => {
        if (kind === 'major') majors[repo] = await this.latestMajor(repo);
        else latest[repo] = await latestOf(repo);
      }),
    );
    return { latest, majors };
  }

  async add(repo) {
    const r = { repo, name: short(repo), queue: Promise.resolve(), deps: new Set() };
    this.repos.set(repo, r);
    r.dir = join(this.work, r.name);
    await execRetry('git', ['clone', '--quiet', '--filter=blob:none', this.host.url(repo), r.dir]);
    r.branch = (await this.git(r, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD')).trim().replace(/^origin\//, '');
    r.deps = pinnedIn(textsOf(r.dir, (rel) => DEPENDENCY_FILE.test(rel)));
    r.deps.delete(repo);
    r.product = existsSync(join(r.dir, 'scripts/version-files.txt'));
    r.release = existsSync(join(r.dir, '.github/workflows/release.yml'));
    return r;
  }

  /** works, the apps of its apps.json, and every repository one of them pins. */
  async discover() {
    this.works = await this.add(WORKS);
    let next = JSON.parse(readFileSync(join(this.works.dir, 'apps.json'), 'utf8')).apps.map((a) => a.repo);
    while (next.length > 0) {
      const added = await Promise.all(next.map((repo) => this.add(repo)));
      next = [...new Set(added.flatMap((r) => [...r.deps]))].filter((repo) => !this.repos.has(repo));
    }
    const names = [...this.repos.values()].map((r) => r.name);
    const unknown = [...(this.only ?? []), ...this.skip, ...Object.keys(this.versions)].filter((n) => !names.includes(n));
    if (unknown.length > 0) throw new Error(`no such repository: ${unknown.join(', ')} (one of ${names.join(', ')})`);
  }

  excluded(r) {
    return (this.only !== null && !this.only.includes(r.name)) || this.skip.includes(r.name);
  }

  componentDeps(r) {
    return [...r.deps].map((repo) => this.repos.get(repo)).filter((d) => d && !d.product);
  }

  /** apps.json, android.json, the hooks and the tools of works at `ref`. */
  async worksData(ref) {
    const sha = (await this.git(this.works, 'rev-parse', `${ref}^{commit}`)).trim();
    if (!this.worksCache.has(sha)) this.worksCache.set(sha, this.readWorks(sha));
    return this.worksCache.get(sha);
  }

  async readWorks(sha) {
    const dir = join(this.work, `.works-${sha}`);
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    const files = ['android.json', 'scripts/make-app-icons.mjs', 'scripts/check-pins.mjs', 'scripts/release-version.mjs'];
    for (const file of files) writeFileSync(join(dir, file), (await this.show(this.works, sha, file)) ?? '');
    return {
      apps: JSON.parse(await this.show(this.works, sha, 'apps.json')).apps,
      android: JSON.parse((await this.show(this.works, sha, 'android.json')) ?? 'null'),
      hooks: {
        'pre-commit': await this.show(this.works, sha, 'hooks/pre-commit'),
        'pre-push': await this.show(this.works, sha, 'hooks/pre-push'),
      },
      icons: await import(pathToFileURL(join(dir, 'scripts/make-app-icons.mjs')).href),
      checkPins: join(dir, 'scripts/check-pins.mjs'),
    };
  }

  /** The works data to use: of the latest works tag, or of the default branch where that tag is still to be made. */
  async currentWorks(predicted = {}) {
    const tag = predicted[WORKS] ? null : await this.latest(WORKS);
    if (tag) await this.fetch(this.works);
    return this.worksData(tag ?? `origin/${this.works.branch}`);
  }

  declared(r) {
    const file = join(r.dir, 'package.json');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')).version ?? null) : null;
  }

  /** Whether the checkout's index changes something that the users of the tag `since` get. */
  async shipped(r, since) {
    if (!since) return false;
    const changed = (await this.git(r, 'diff', '--cached', '--name-only', '--no-renames', since)).split('\n').filter(Boolean);
    const manifest = join(r.dir, 'package.json');
    const after = existsSync(manifest) ? readFileSync(manifest, 'utf8') : null;
    const before = changed.includes('package.json') ? await this.show(r, since, 'package.json') : null;
    const files = after ? JSON.parse(after).files : undefined;
    return changed.some((path) => isShipped(path, { before, after, files }));
  }

  stage(r) {
    return this.git(r, 'add', '-A', '--', '.', ':(exclude,glob)**/node_modules/**');
  }

  /**
   * Makes, on top of the commit `base`, the tree that rollout wants the default branch to have. `full` also runs npm,
   * cargo and the repository's tools; without it, only what can be told from the files is listed. `predicted` holds
   * the tags that are still to be made (repo -> tag).
   */
  async change(r, base, { full, predicted = {} }) {
    await this.checkout(r, base);
    const latestOf = async (repo) => predicted[repo] ?? (await this.latest(repo));
    const data = await this.currentWorks(predicted);
    const app = data.apps.find((a) => a.repo === r.repo) ?? null;
    const { latest, majors } = await this.latestPins(r, latestOf);

    const hooks = syncHooks(r.dir, data.hooks);
    const { pins, android } = updatePins(r.dir, { latest, majors, android: data.android, self: r.repo, selfPins: false });
    const logos = updateLogos(r.dir, { app, apps: data.apps });

    // a shared part whose users get something new needs a new version, and its pins to itself follow it
    let tag = null;
    let version = null;
    if (!r.product) {
      const latestTag = await latestOf(r.repo);
      const declared = this.declared(r);
      await this.stage(r);
      if (declared && latestTag && compareVersions(declared, latestTag) > 0) tag = `v${declared}`;
      else if (await this.shipped(r, latestTag)) {
        const next = this.versions[r.name] ?? nextPatch(latestTag);
        if (compareVersions(next, latestTag) <= 0) throw new Stop(`--version ${r.name}=${next} is not newer than ${latestTag}`);
        tag = `v${next}`;
        if (declared) {
          setVersion(r.dir, next);
          version = { from: declared, to: next };
        }
      }
      // without a declared version, pins to itself cannot name a tag before it exists, and are no reason on their own
      const self = declared ? (tag ?? latestTag) : hooks.length + pins.length + android.length > 0 ? latestTag : null;
      if (self) pins.push(...updatePins(r.dir, { latest: { [r.repo]: self }, self: r.repo, selfPins: true }).pins);
    }

    const extra = [];
    if (full) {
      if ((await refreshNpmLocks(r.dir, execRetry)).length + (await refreshCargoLocks(r.dir, pins, execRetry)).length > 0) extra.push('lock');
      if (existsSync(join(r.dir, 'scripts/works-apps.mjs'))) {
        const status = () => this.git(r, 'diff', '--name-only');
        const before = await status();
        await execRetry('node', ['scripts/works-apps.mjs'], { cwd: r.dir });
        if ((await status()) !== before) extra.push('app table regenerated');
      }
    }
    let icons = app ? outdatedIcons(r.dir, { app, icons: data.icons }) : null;
    // some apps draw more from ui-kit-web's logos (Kakiume's input modes)
    const ui = pins.find((p) => p.repo === '3pino/ui-kit-web');
    if (app && !icons && ui && !predicted[ui.repo]) {
      const clone = this.repos.get(ui.repo);
      await this.fetch(clone);
      const logosAt = async (ref) => brandLogos(await this.show(clone, ref, 'src/brandIcons.ts'), app.id);
      if ((await logosAt(ui.from)) !== (await logosAt(ui.to))) icons = frontendDir(r.dir);
    }
    if (icons) {
      if (full) await runIcons(r.dir, icons, execRetry);
      extra.push('icons remade');
    }

    await this.stage(r);
    const changed = (await this.git(r, 'diff', '--cached', '--name-only', base)).split('\n').filter(Boolean);
    const items = [];
    if (version) items.push(`version ${version.from} → ${version.to}`);
    if (pins.length > 0) items.push(`pins ${pinList(pins)}`);
    if (android.length > 0) items.push(`Android versions ${android.map((a) => `${a.key} ${a.from} → ${a.to}`).join(', ')}`);
    if (logos.length > 0) items.push(`logos ${logos.join(', ')}`);
    if (hooks.length > 0) items.push('git hooks');
    items.push(...extra);
    const tree = (await this.git(r, 'write-tree')).trim();
    return { tree, changed, items, tag, version, pins, logos };
  }

  /** The open pull request that rollout made, or null. */
  async ownPR(r) {
    const prs = await this.host.openPRs(r.repo);
    const own = prs.filter(
      (p) => p.headRefName.startsWith(BRANCH_PREFIX) && !p.isCrossRepository && p.baseRefName === r.branch && p.body?.includes(MARKER),
    );
    return own.sort((a, b) => b.number - a.number)[0] ?? null;
  }

  /** Whether the pull request's branch holds a commit that rollout did not make. */
  async hasOtherCommits(r, pr) {
    await this.fetch(r);
    const messages = await this.git(r, 'log', '--format=%B%x00', `origin/${r.branch}..origin/${pr.headRefName}`);
    return messages.split('\0').some((m) => m.trim() && !m.trim().split('\n').includes(TRAILER));
  }

  /** Commits and pushes the change, on the open pull request or on a new one. Never rewrites what was pushed. */
  async propose(r, base, change) {
    const what = [
      ...(change.logos.length > 0 ? ['update the logos'] : []),
      ...(change.pins.length > 0 ? [`update pins: ${[...new Set(change.pins.map((p) => `${short(p.repo)} ${p.to}`))].join(', ')}`] : []),
    ].join('; ') || 'follow works';
    const subject = change.version ? `v${change.version.to}: ${what}` : what[0].toUpperCase() + what.slice(1);
    const targets = [...new Set(change.pins.map((p) => `${short(p.repo)} ${p.to}`))].join('、');
    const title = `${change.version ? `v${change.version.to}: ` : ''}${change.logos.length > 0 ? 'ロゴと固定を更新' : '固定を更新'}${targets ? `（${targets}）` : ''}`;
    const body = `${MARKER}\n共通の部品の変更を取り込みます。\n\n${change.items.map((i) => `- ${i}`).join('\n')}\n`;
    const commit = async (parents) =>
      (await this.git(r, 'commit-tree', change.tree, ...parents.flatMap((p) => ['-p', p]), '-m', subject, '-m', TRAILER)).trim();

    let pr = await this.ownPR(r);
    if (!pr) {
      const branch = `${BRANCH_PREFIX}${stamp()}`;
      const head = await commit([base]);
      await this.git(r, 'push', '--quiet', 'origin', `${head}:refs/heads/${branch}`);
      pr = await this.host.createPR(r.repo, { head: branch, base: r.branch, title, body });
      this.log(r, `opened PR ${pr.url}`);
      return { pr, head };
    }
    if (await this.hasOtherCommits(r, pr)) throw new Stop('commits not made by rollout; check and merge by hand, then run rollout again', pr.url);
    let head = (await this.git(r, 'rev-parse', `origin/${pr.headRefName}`)).trim();
    const current = await this.isAncestor(r, base, head);
    if (!current || (await this.git(r, 'rev-parse', `${head}^{tree}`)).trim() !== change.tree) {
      head = await commit(current ? [head] : [head, base]);
      await this.git(r, 'push', '--quiet', 'origin', `${head}:refs/heads/${pr.headRefName}`);
      await this.host.editPR(r.repo, pr.number, { title, body });
      this.log(r, `updated PR ${pr.url}`);
    } else this.log(r, `going on with PR ${pr.url}`);
    return { pr, head };
  }

  /** Says what a wait is for when it changes, and again from time to time. Returns a function for each turn. */
  waiting(r) {
    const start = Date.now();
    let said = null;
    let at = 0;
    return (what) => {
      const now = Date.now();
      if (what === said && now - at < REMIND_MS) return;
      const minutes = Math.floor((now - start) / 60_000);
      this.log(r, minutes > 0 ? `${what} (${minutes} min so far)` : what);
      said = what;
      at = now;
    };
  }

  /**
   * Waits for the workflow runs of `sha`, for as long as they take. Returns 'success', { url } of a failure, or, for a
   * pull request, 'moved' when CI cannot start because the default branch conflicts with it.
   */
  async waitCI(r, sha, pr = null) {
    const say = this.waiting(r);
    for (;;) {
      await sleep(this.pollMs);
      try {
        const runs = await this.host.runs(r.repo, sha);
        const { state, run } = ciState(runs);
        if (state === 'success') return 'success';
        if (state === 'failed') return { url: (await this.host.failedJob(r.repo, run.id)) ?? run.html_url };
        if (runs.length === 0 && pr && (await this.moved(r, sha))) {
          if ((await this.host.viewPR(r.repo, pr.number)).mergeable === 'CONFLICTING') return 'moved';
        }
        say(runs.length === 0 ? `waiting for CI to start ${pr?.url ?? `https://github.com/${r.repo}/actions`}` : `waiting for CI ${runs[0].html_url}`);
      } catch (e) {
        say(`cannot read GitHub, trying again: ${e.message.split('\n')[0]}`);
      }
    }
  }

  /** Waits until none of `repos` is being released. */
  async waitNoRelease(r, repos, before) {
    const say = this.waiting(r);
    for (;;) {
      let busy;
      try {
        busy = (await Promise.all(repos.map(async (other) => (await this.host.recentRuns(other.repo)).filter(isReleaseRun)))).flat();
      } catch (e) {
        say(`cannot read GitHub, trying again: ${e.message.split('\n')[0]}`);
        await sleep(this.pollMs);
        continue;
      }
      if (busy.length === 0) return;
      say(`a release is running; waiting before ${before}: ${busy.map((run) => run.html_url).join(' ')}`);
      await sleep(this.pollMs);
    }
  }

  /** Brings the change into the default branch. Returns the pull request, or 'moved' to do it again on the new base. */
  async deliver(r, base, change) {
    const { pr, head } = await this.propose(r, base, change);
    const ci = await this.waitCI(r, head, pr);
    if (ci === 'moved') return 'moved';
    if (ci !== 'success') {
      if (await this.moved(r, head)) return 'moved';
      throw new Stop('CI failed', ci.url);
    }
    if (r.release) await this.waitNoRelease(r, [r], 'the merge');
    for (;;) {
      if (await this.moved(r, head)) {
        this.log(r, `${r.branch} has new commits; taking them in and running CI again`);
        return 'moved';
      }
      const view = await this.host.viewPR(r.repo, pr.number);
      if (view.state === 'MERGED') break;
      if (view.state !== 'OPEN') throw new Stop('the PR is closed', pr.url);
      if (view.mergeable === 'CONFLICTING') return 'moved';
      if (view.mergeable === 'UNKNOWN') {
        await sleep(this.pollMs);
        continue;
      }
      try {
        await this.host.mergePR(r.repo, pr.number, head);
      } catch (e) {
        if (await this.moved(r, head)) return 'moved';
        throw new Stop(`cannot merge: ${e.message.split('\n').slice(1).join(' ').trim()}`, pr.url);
      }
      break;
    }
    this.log(r, `merged ${pr.url}`);
    return pr;
  }

  /**
   * Tags the default branch of a shared part when its users get something new. Returns the tag, null when there is
   * nothing to tag, or 'again' when the default branch needs another change first. `unchanged`: rollout had nothing
   * to change in this turn.
   */
  async tag(r, { unchanged }) {
    await this.fetch(r);
    const head = await this.head(r);
    await this.checkout(r, head);
    const latestTag = await this.latest(r.repo);
    const declared = this.declared(r);
    let version = declared;
    if (!declared || !latestTag || compareVersions(declared, latestTag) <= 0) {
      if (!(await this.shipped(r, latestTag))) return null;
      // the version has to be in the files first
      if (declared) return 'again';
      version = this.versions[r.name] ?? nextPatch(latestTag);
    }
    const tag = `v${version}`;
    const ci = await this.waitCI(r, head);
    if (ci !== 'success') {
      if (await this.moved(r, head)) return 'again';
      throw new Stop(`CI failed; tag ${tag} not made`, ci.url);
    }
    await this.waitNoRelease(r, [...this.repos.values()].filter((other) => other.release), `tag ${tag}`);
    await this.fetch(r);
    if ((await this.head(r)) !== head) return 'again';
    // as the pre-push hook of a tag does: nothing may be behind
    const { checkPins } = await this.currentWorks();
    try {
      await exec('node', [checkPins, '--strict'], { cwd: r.dir });
    } catch (e) {
      if (unchanged) throw new Stop(`check-pins --strict failed; tag ${tag} not made\n${e.stdout}`);
      return 'again';
    }
    const range = latestTag ? `${latestTag}..${head}` : head;
    const subjects = (await this.git(r, 'log', '--no-merges', '--format=- %s', range)).trim();
    await this.git(r, 'tag', '-a', tag, head, '-m', tag, '-m', subjects);
    try {
      await this.git(r, 'push', '--quiet', 'origin', `refs/tags/${tag}`);
    } catch (e) {
      await this.git(r, 'tag', '-d', tag);
      await this.fetch(r);
      if ((await this.latest(r.repo)) !== latestTag) return 'again';
      throw e;
    }
    this.log(r, `tagged ${tag}`);
    return tag;
  }

  async process(r) {
    const done = { pr: null, tag: null };
    for (;;) {
      await this.fetch(r);
      const base = await this.head(r);
      const change = await this.change(r, base, { full: true });
      r.nextTag = change.tag;
      if (change.changed.length > 0) {
        const pr = await this.deliver(r, base, change);
        if (pr === 'moved') continue;
        done.pr = pr.url;
      } else {
        const stale = await this.ownPR(r);
        // closing deletes the branch, so a pull request with somebody's commits is left alone
        if (stale && !(await this.hasOtherCommits(r, stale))) await this.host.closePR(r.repo, stale.number, '取り込む変更がなくなったため、閉じます。');
      }
      if (!r.product) {
        const tag = await this.tag(r, { unchanged: change.changed.length === 0 });
        if (tag === 'again') continue;
        done.tag = tag;
      }
      return done;
    }
  }

  /** Whether a shared part still has a new version to give, so that what pins it cannot be finished either. */
  async pendingTag(r) {
    if (r.product) return false;
    if (r.nextTag) return true;
    await this.fetch(r);
    await this.checkout(r, await this.head(r));
    const latestTag = await this.latest(r.repo);
    const declared = this.declared(r);
    return (declared && latestTag && compareVersions(declared, latestTag) > 0) || (await this.shipped(r, latestTag));
  }

  async one(r, results) {
    const deps = await Promise.all(this.componentDeps(r).map((d) => results.get(d.repo)));
    if (this.excluded(r)) return { r, ok: true, excluded: true };
    const blockers = deps.filter((d) => !d.ok && d.pending);
    const failure = async (extra) => ({ r, ok: false, ...extra, pending: await this.pendingTag(r).catch(() => true) });
    if (blockers.length > 0) return failure({ blocked: blockers.map((b) => b.r.name) });
    try {
      return { r, ok: true, ...(await this.process(r)) };
    } catch (e) {
      this.log(r, `${e.message}${e.url ? ` ${e.url}` : ''}`);
      return failure({ error: e });
    }
  }

  /** What would change now, one line for each repository. */
  async plan(names) {
    const predicted = {};
    const lines = [];
    this.listed = new Map();
    for (const repo of names) {
      const r = this.repos.get(repo);
      if (this.excluded(r)) {
        lines.push(`${r.name}: excluded`);
        continue;
      }
      await this.fetch(r);
      try {
        const change = await this.change(r, await this.head(r), { full: false, predicted });
        const parts = [...change.items, ...(change.tag ? [`tag ${change.tag}`] : [])];
        lines.push(`${r.name}: ${parts.join('; ') || 'no change'}`);
        if (change.tag) predicted[repo] = change.tag;
      } catch (e) {
        lines.push(`${r.name}: cannot check: ${e.message.split('\n')[0]}`);
      }
    }
    this.listed = null;
    return lines;
  }

  /** Lists the changes and, unless `dryRun`, makes them. Returns false when something is left. */
  async run({ dryRun = false } = {}) {
    await this.discover();
    const names = order(this.repos);
    this.print('changes');
    for (const line of await this.plan(names)) this.print(`  ${line}`);
    if (dryRun) return true;
    this.print('');

    const results = new Map();
    for (const repo of names) results.set(repo, this.one(this.repos.get(repo), results));
    const all = await Promise.all(results.values());
    this.print('\nresults');
    for (const { r, ok, excluded, blocked, error, pr, tag } of all) {
      let text;
      if (excluded) text = 'excluded';
      else if (blocked) text = `not run: waiting for ${blocked.join(', ')}`;
      else if (error) text = `failed: ${error.message}${error.url ? ` ${error.url}` : ''}`;
      else text = [tag && `tagged ${tag}`, pr && `merged ${pr}`].filter(Boolean).join(', ') || 'no change';
      this.print(`  ${ok ? '✓' : '✗'} ${r.name}: ${text}`);
    }
    const complete = all.every((result) => result.ok);
    if (!complete) this.print('run rollout again to go on.');
    return complete;
  }
}

/** Only one rollout at a time on this device. Returns a function that lets the next one in. */
function lock() {
  const file = join(process.env.XDG_RUNTIME_DIR || tmpdir(), '3pino-rollout.pid');
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx' });
  } catch {
    const pid = Number(readFileSync(file, 'utf8'));
    if (pid && alive(pid)) throw new Error(`another rollout is running (PID ${pid})`);
    writeFileSync(file, String(process.pid));
  }
  return () => rmSync(file, { force: true });
}

const USAGE = 'usage: rollout [--dry-run] [--only <repo,...>] [--skip <repo,...>] [--version <repo>=<X.Y.Z>]';

export function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      'dry-run': { type: 'boolean' },
      only: { type: 'string' },
      skip: { type: 'string' },
      version: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const list = (text) => text?.split(',').map((s) => s.trim()).filter(Boolean);
  const versions = Object.fromEntries(
    (values.version ?? []).map((v) => {
      const m = /^([\w.-]+)=v?(\d+\.\d+\.\d+)$/.exec(v);
      if (!m) throw new Error(`--version needs <repo>=<X.Y.Z>, not ${v}`);
      return [m[1], m[2]];
    }),
  );
  return { help: values.help ?? false, dryRun: values['dry-run'] ?? false, only: list(values.only) ?? null, skip: list(values.skip) ?? [], versions };
}

async function main() {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    process.exit(2);
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const unlock = options.dryRun ? () => {} : lock();
  const work = mkdtempSync(join(tmpdir(), 'rollout-'));
  const clean = () => {
    rmSync(work, { recursive: true, force: true });
    unlock();
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      console.log('\ninterrupted; run rollout again to go on.');
      clean();
      process.exit(130);
    });
  }
  try {
    const complete = await new Rollout({ host: githubHost(), work, ...options }).run(options);
    if (!complete) process.exitCode = 1;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    clean();
  }
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
