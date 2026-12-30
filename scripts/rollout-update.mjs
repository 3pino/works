// What `rollout` changes in one checkout of a repository (scripts/rollout.mjs). The pins and logos follow the rules of
// check-pins and check-app; lock files, generated tables and icons are made by the repository's own tools.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { androidPins, applyFixes, checkedFiles, findPins, npmInstallArgs, staleLocks } from './check-pins.mjs';
import { appDir, canonicalIcon, fixBrandIcons, fixHue, fixIcon } from './check-app.mjs';
import { writeVersion } from './release-version.mjs';

/** The files that say what a repository is built and checked with: they decide the order of the repositories. */
export const DEPENDENCY_FILE = /(^|\/)(package\.json|Cargo\.toml)$|^\.github\/(workflows|actions)\/.*\.ya?ml$|^(\.githooks|hooks)\//;

/**
 * Files whose change does not reach whoever uses a shared part, so no new version is needed for them. Where
 * package.json names the `files` of the package, only those count (and the actions and hooks that works hands out).
 */
const NOT_SHIPPED = /\.md$|^(docs|development|\.github\/workflows|\.githooks)\/|(^|\/)(test|tests|test-support|android-check)\/|\.(test|spec)\.[^/]+$|^(\.gitignore|LICENSE)$|(^|\/)(package-lock\.json|Cargo\.lock)$/;

/** The fields of package.json that reach whoever installs the package. */
const CONSUMER_FIELDS = ['name', 'type', 'main', 'module', 'svelte', 'style', 'exports', 'files', 'bin', 'engines',
  'dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta'];

const read = (root, rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null);
const lsFiles = (root, ...spec) => execFileSync('git', ['ls-files', '-z', ...spec], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

/** Compares two versions (`vX.Y.Z` or `X.Y.Z`, with an optional `-beta.N`): negative, 0 or positive. */
export function compareVersions(a, b) {
  const parts = (v) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(v);
    if (!m) throw new Error(`not a version: ${v}`);
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])];
  };
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/** The next patch version of a tag, without the `v`. */
export function nextPatch(tag) {
  const [, major, minor, patch] = /^v?(\d+)\.(\d+)\.(\d+)/.exec(tag);
  return `${major}.${minor}.${Number(patch) + 1}`;
}

/** The 3pino repositories pinned in the given files (`[{ rel, text }]`). */
export function pinnedIn(files) {
  const repos = new Set();
  for (const { text } of files) for (const pin of findPins(text)) if (pin.repo.startsWith('3pino/')) repos.add(pin.repo);
  return repos;
}

/** The texts of the checkout's files that `pick(rel)` chooses. */
export function textsOf(root, pick = () => true) {
  const out = [];
  for (const rel of checkedFiles(root)) {
    if (!pick(rel)) continue;
    const buf = readFileSync(join(root, rel));
    if (!buf.includes(0)) out.push({ rel, text: buf.toString('utf8') });
  }
  return out;
}

/**
 * Rewrites the pins that are behind `latest` (repo -> vX.Y.Z) and, for actions pinned to a major, `majors`
 * (repo -> vN), and the Android versions that differ from `android`. A pin is never lowered, and beta pins are left
 * alone. The pins to `self` only with `selfPins`. Returns [{ repo, from, to }] for the pins and [{ key, from, to }]
 * for Android.
 */
export function updatePins(root, { latest, majors = {}, android, self, selfPins }) {
  const newer = (p) => {
    if (p.kind === 'major') return Number(majors[p.repo]?.slice(1)) > Number(p.version.slice(1)) ? majors[p.repo] : null;
    return latest[p.repo] && compareVersions(latest[p.repo], p.version) > 0 ? latest[p.repo] : null;
  };
  const pins = new Map();
  const androidChanges = new Map();
  for (const { rel, text } of textsOf(root)) {
    const stale = findPins(text)
      .filter((p) => !p.beta && (selfPins || p.repo !== self))
      .map((p) => ({ ...p, latest: newer(p) }))
      .filter((p) => p.latest);
    const versions = android ? androidPins(text, android) : [];
    if (!stale.length && !versions.length) continue;
    writeFileSync(join(root, rel), applyFixes(text, [...stale, ...versions]));
    for (const p of stale) pins.set(`${p.repo} ${p.version}`, { repo: p.repo, from: p.version, to: p.latest });
    for (const p of versions) androidChanges.set(`${p.key} ${p.version}`, { key: p.key, from: p.version, to: p.latest });
  }
  return { pins: [...pins.values()], android: [...androidChanges.values()] };
}

/**
 * Replaces the hooks that are copies of works' hooks (`{ 'pre-push': text, … }`) and differ from them in more than the
 * pinned version (that alone is a pin like any other). Returns the files changed.
 */
export function syncHooks(root, hooks) {
  const changed = [];
  const unpinned = (text) => text.replace(/works#v\d+\.\d+\.\d+/g, 'works#');
  for (const [name, text] of Object.entries(hooks)) {
    const rel = `.githooks/${name}`;
    const have = read(root, rel);
    if (have === null || !text || !have.includes(`works の hooks/${name} の`) || unpinned(have) === unpinned(text)) continue;
    writeFileSync(join(root, rel), text);
    changed.push(rel);
  }
  return changed;
}

/**
 * Brings the logos and the --hue to apps.json: an app's icon.svg and --hue (`app` is its entry), and the line art
 * in ui-kit-web's brandIcons.ts. Returns the files changed.
 */
export function updateLogos(root, { app, apps }) {
  const changed = [];
  const write = (rel, text) => {
    if (text === null || text === read(root, rel)) return;
    writeFileSync(join(root, rel), text);
    changed.push(rel);
  };
  if (app) {
    const icon = read(root, 'icon.svg');
    if (icon !== null && canonicalIcon(icon) !== app.icon) write('icon.svg', fixIcon(icon, app.icon));
    const front = appDir(root, lsFiles(root));
    if (front) {
      const hue = Number(front.icons.match(/--hue\s+(\d+)/)?.[1]);
      if (hue !== app.hue) {
        for (const rel of [join(front.dir, 'package.json'), join(front.dir, 'src/app.css')]) {
          const text = read(root, rel);
          if (text !== null) write(rel, fixHue(text, app.hue));
        }
      }
    }
  }
  const brand = read(root, 'src/brandIcons.ts');
  if (brand !== null) write('src/brandIcons.ts', fixBrandIcons(brand, apps));
  return changed;
}

/** The entries `<id>-logo…` of a brandIcons.ts: what an app's own icon scripts may draw. */
export function brandLogos(source, id) {
  return [...(source ?? '').matchAll(new RegExp(`'${id}-logo[\\w-]*':\\s*\\{\\s*body:\\s*'[^']*'`, 'g'))].map((m) => m[0]).join('\n');
}

/**
 * The frontend directory of the app whose icons differ from what make-app-icons (`icons`, the module of the works
 * version it will use) makes of icon.svg, or null. Only tracked files are compared.
 */
export function outdatedIcons(root, { app, icons }) {
  const tracked = new Set(lsFiles(root));
  const front = appDir(root, [...tracked]);
  const source = read(root, 'icon.svg');
  if (!front || source === null) return null;
  const inner = icons.innerOf(source);
  const expected = Object.entries(icons.build(inner, app.hue).files).map(([name, body]) => [`src-tauri/icons/${name}.svg`, body]);
  expected.push(['public/icon.svg', icons.faviconSvg(inner, app.hue)]);
  const notification = front.icons.match(/--notification\s+(\S+)/)?.[1];
  if (notification && icons.notificationXml) expected.push([notification, icons.notificationXml(inner)]);
  const differs = expected.some(([path, body]) => {
    const rel = join(front.dir, path);
    return tracked.has(rel) && read(root, rel) !== body;
  });
  return differs ? front.dir : null;
}

/** The app's frontend directory, or null. */
export function frontendDir(root) {
  return appDir(root, lsFiles(root))?.dir ?? null;
}

/** Writes `version` (without `v`) to package.json and package-lock.json. */
export function setVersion(root, version) {
  for (const rel of ['package.json', 'package-lock.json']) {
    const text = read(root, rel);
    if (text !== null) writeFileSync(join(root, rel), writeVersion(rel, text, version));
  }
}

/** Whether `path` is in a package.json `files` list (entries are files, directories or globs; `!` takes out). */
function listed(path, files) {
  let yes = false;
  for (const entry of files) {
    const not = entry.startsWith('!');
    const glob = (not ? entry.slice(1) : entry).replace(/^\.?\//, '').replace(/\/$/, '');
    const source = glob
      .split(/(\*\*\/|\*\*|\*)/)
      .map((part) => ({ '**/': '(.*/)?', '**': '.*', '*': '[^/]*' })[part] ?? part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('');
    if (new RegExp(`^${source}(/|$)`).test(path)) yes = !not;
  }
  return yes;
}

/**
 * Whether the change of a file reaches whoever uses the shared part. `before` and `after` are the texts of
 * package.json (needed for that path only), `files` its `files` list.
 */
export function isShipped(path, { before = null, after = null, files } = {}) {
  if (path === 'package.json') {
    const consumer = (text) => {
      if (text === null) return null;
      const pkg = JSON.parse(text);
      return JSON.stringify(CONSUMER_FIELDS.map((k) => pkg[k] ?? null));
    };
    return consumer(before) !== consumer(after);
  }
  if (NOT_SHIPPED.test(path)) return false;
  return !files || /^(\.github\/actions|hooks)\//.test(path) || listed(path, files);
}

/** Puts the pinned versions of the 3pino git dependencies into the package-lock.json files. */
export async function refreshNpmLocks(root, run) {
  const changed = [];
  for (const rel of lsFiles(root).filter((f) => /(^|\/)package\.json$/.test(f))) {
    const lockRel = join(dirname(rel), 'package-lock.json');
    const lock = read(root, lockRel);
    if (lock === null) continue;
    const text = read(root, rel);
    const stale = staleLocks(text, lock);
    if (!stale.length) continue;
    for (const args of npmInstallArgs(text, stale.map((s) => `${s.name}@${s.spec}`))) {
      // only the lock file: no node_modules and no install scripts
      await run('npm', [...args, '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: join(root, dirname(rel)) });
    }
    const left = staleLocks(read(root, rel), read(root, lockRel));
    if (left.length) throw new Error(`${lockRel} still holds another version of ${left.map((s) => s.name).join(', ')}`);
    changed.push(lockRel);
  }
  return changed;
}

/** Refreshes the Cargo.lock files that still hold one of the `updated` pins ([{ repo, from }]). */
export async function refreshCargoLocks(root, updated, run) {
  const changed = [];
  for (const rel of lsFiles(root).filter((f) => /(^|\/)Cargo\.lock$/.test(f))) {
    const text = read(root, rel);
    if (!updated.some((p) => [`${p.repo}?tag=${p.from}`, `${p.repo}.git?tag=${p.from}`].some((s) => text.includes(`github.com/${s}#`)))) continue;
    // resolves the changed tags and keeps the other versions; nothing is compiled
    await run('cargo', ['update', '--workspace'], { cwd: join(root, dirname(rel)) });
    if (read(root, rel) !== text) changed.push(rel);
  }
  return changed;
}

let iconQueue = Promise.resolve();

/**
 * Makes the app's icons again with its own `icons` script. One app at a time, and node_modules is removed after it:
 * several at once can use up the inodes of a tmpfs.
 */
export function runIcons(root, dir, run) {
  const done = iconQueue.then(async () => {
    try {
      await makeIcons(root, dir, run);
    } finally {
      rmSync(join(root, dir, 'node_modules'), { recursive: true, force: true });
    }
  });
  iconQueue = done.catch(() => {});
  return done;
}

async function makeIcons(root, dir, run) {
  const cwd = join(root, dir);
  const untracked = () => new Set(lsFiles(root, '--others', '--exclude-standard'));
  const before = untracked();
  // install scripts are not needed: the Tauri CLI comes as a prebuilt package
  await run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd });
  // with an Android project, `tauri icon` writes into it, and what is left in icons/android is an old copy
  if (existsSync(join(cwd, 'src-tauri/gen/android/app/src/main/res'))) rmSync(join(cwd, 'src-tauri/icons/android'), { recursive: true, force: true });
  await run('npm', ['run', 'icons'], { cwd });
  // `tauri icon` also writes macOS and iOS icons; keep only those the repository already has
  for (const rel of untracked()) {
    if (!before.has(rel) && /(^|\/)src-tauri\/icons\/(ios\/|icon\.icns$)/.test(rel)) rmSync(join(root, rel));
  }
}
