#!/usr/bin/env node
// Finds pins to 3pino repositories and GitHub Actions that are not the latest version (no dependencies).
//
//   check-pins          list the pins that are behind: a warning, except where a version is being published (see below)
//   check-pins --strict exit code 1 if any pin is behind (the release action, the tag push hook, pins.yml)
//   check-pins --fix    rewrite them to the latest version in the files, and print the commands that refresh the lock files
//                       (`npm install "<name>@<spec>"`: a plain `npm install` keeps the locked commit of a git dependency)
//
// Searched in every tracked text file, except lock files and tests:
//   npm       github:3pino/<repo>#vX.Y.Z  /  git+https://github.com/3pino/<repo>.git#vX.Y.Z
//   Cargo     git = "https://github.com/3pino/<repo>", tag = "vX.Y.Z"
//   works     github:3pino/works#vX.Y.Z (npx)  /  raw.githubusercontent.com/3pino/works/vX.Y.Z/...  /  3pino/works/.github/actions/<name>@vX.Y.Z
//   Actions   actions/<name>@vN  and  <owner>/<repo>[/<path>]@vN  (the latest major version; `@stable`, a commit SHA and `@vN.M` are not checked)
//   reusable  3pino/works/.github/workflows/<name>.yml@vX.Y.Z
// The latest version is the highest tag of the repository (git ls-remote). Every app uses the latest versions (docs/conventions.md).
// Except the repositories in RELEASE_REPOS: there it is the published release (github.com/<repo>/releases/latest, read with curl),
// and a pin newer than that fails and is left as it is.
// Android: the versions in android.json (next to this script's directory) are compared too: the Android Gradle plugin,
// Gradle (gradle-wrapper.properties), compileSdk / targetSdk, the NDK, and Java (`java-version:` in workflows,
// java-N-openjdk in docs). minSdk is each app's (check-app).
// A line containing `check-pins:ignore` is skipped.
// Also checked: a package-lock.json next to a package.json must hold the version that package.json pins for each
// 3pino git dependency (a plain `npm install` keeps the commit that is already locked, so the build would use an older version).
//
// A pin that is only behind fails when a version is being published, because a release of another repository must not
// break the CI of an unchanged one. That is: --strict, a tag build (GITHUB_REF), a declared version with no tag yet
// (the version bump commit; scripts/version-files.txt, else package.json / Cargo.toml), or a HEAD that carries a
// version tag. A repository without a declared version only warns about its pins to itself (they follow the tag).
//
// While the declared version is being published, a pin that is behind only 3pino tags made after the version bump is a
// warning: the release began with the latest parts. The bump is the commit that brought the declared version onto the
// branch (first parents; a shallow checkout is deepened). The time of a tag is its tagger date (of a lightweight tag the
// commit date, which can only make the check stricter). It fails as before when a time cannot be told, without a
// declared version, and on a commit that is already tagged outside its tag build (pins.yml).
// While a stable version vX.Y.Z is being published (the commit tagged vX.Y.Z counts too), every pin that is behind is a
// warning if the pins to other 3pino repositories and actions are those of the last vX.Y.Z-beta.N tag: the stable
// version is built from what was checked in the beta. The beta is fetched from GitHub, so a checkout without tags or
// history gives the same result.
// These always fail: a version that does not exist or is not published yet, different versions of one repository
// within the checkout, a lock that does not hold the pinned version, and an Android version that differs.
// Exit code: 1 for the failures above (without --fix), 2 if the tags or the latest release could not be read, 0 otherwise.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIST_PATH, parseFileList, readVersion, VERSION } from './release-version.mjs';

const IGNORE_MARKER = 'check-pins:ignore';
// Lock files hold resolved versions; tests may hold old versions on purpose
const SKIPPED_FILE = /(^|\/)(package-lock\.json|Cargo\.lock|pnpm-lock\.yaml|yarn\.lock)$|\.(test|spec)\.[^/]+$/;
const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
// Repositories whose release files are downloaded (by CI and so on): a tag alone is not usable yet.
// Listed by hand: the shared packages only tag, and some still hold an old release (ui-kit-web).
export const RELEASE_REPOS = new Set(['3pino/pino-works-server']);

/**
 * Each pattern captures the repository in `repo` (owner/name) and the pinned version in `version`.
 * `kind` tells how the latest version is chosen: a full version (vX.Y.Z) or only the major (vN).
 */
export const PATTERNS = [
  { kind: 'full', re: /github:(?<repo>3pino\/[\w.-]+?)#(?<version>v\d+\.\d+\.\d+)/g },
  { kind: 'full', re: /github\.com\/(?<repo>3pino\/[\w-]+?)(?:\.git)?#(?<version>v\d+\.\d+\.\d+)/g },
  { kind: 'full', re: /github\.com\/(?<repo>3pino\/[\w-]+?)(?:\.git)?"[^\n]*?tag\s*=\s*"(?<version>v\d+\.\d+\.\d+)"/g },
  { kind: 'full', re: /raw\.githubusercontent\.com\/(?<repo>3pino\/[\w-]+)\/(?<version>v\d+\.\d+\.\d+)\//g },
  { kind: 'full', re: /uses:\s*(?<repo>3pino\/[\w-]+)\/\.github\/actions\/[\w-]+@(?<version>v\d+\.\d+\.\d+)/g },
  { kind: 'full', re: /uses:\s*(?<repo>3pino\/[\w-]+)\/\.github\/workflows\/[\w.-]+@(?<version>v\d+\.\d+\.\d+)/g },
  { kind: 'major', re: /uses:\s*(?<repo>actions\/[\w-]+)@(?<version>v\d+)\b/g },
  // Other people's actions (gradle/actions/setup-gradle@v6 -> repo gradle/actions). Not `@v0.3` (the lookahead)
  { kind: 'major', re: /uses:\s*(?<repo>(?!(?:actions|3pino)\/)[\w-]+\/[\w.-]+)(?:\/[\w./-]+)?@(?<version>v\d+)(?![.\w])/g },
];

/** Pins in a file's text: [{ line, repo, version, kind, index (offset of the version in the text) }]. */
export function findPins(text) {
  const pins = [];
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const lines = text.split('\n');
  for (const { kind, re } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const line = lineOf(m.index);
      if (lines[line].includes(IGNORE_MARKER)) continue;
      const offset = m.index + m[0].lastIndexOf(m.groups.version);
      // `vX.Y.Z-beta.N` is read as vX.Y.Z; `suffix` keeps the rest of the tag
      const after = offset + m.groups.version.length;
      const beta = text[after] === '-';
      const suffix = beta ? (/^-beta\.\d+/.exec(text.slice(after, after + 20))?.[0] ?? '') : '';
      pins.push({ line: line + 1, repo: m.groups.repo, version: m.groups.version, kind, index: offset, beta, suffix });
    }
  }
  return pins.sort((a, b) => a.index - b.index);
}

export const ANDROID_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'android.json');

/** Each captures the value in `version`; `key` names it in android.json. */
export const ANDROID_PATTERNS = [
  { key: 'agp', re: /com\.android\.tools\.build:gradle:(?<version>\d+\.\d+\.\d+)/g },
  { key: 'agp', re: /id\("com\.android\.(?:application|library)"\)\s+version\s+"(?<version>\d+\.\d+\.\d+)"/g },
  { key: 'gradle', re: /distributions\/gradle-(?<version>\d+\.\d+(?:\.\d+)?)-(?:bin|all)\.zip/g },
  { key: 'compileSdk', re: /\bcompileSdk\s*=\s*(?<version>\d+)\b/g },
  { key: 'targetSdk', re: /\btargetSdk\s*=\s*(?<version>\d+)\b/g },
  { key: 'ndk', re: /(?:ndk[;/]|NDK_VERSION:\s*|ndk-version:\s*|ndkVersion\s*=\s*")(?<version>\d+\.\d+\.\d+)/g },
  { key: 'java', re: /java-version:\s*['"]?(?<version>\d+)\b/g },
  { key: 'java', re: /java-(?<version>\d+)-openjdk/g },
];

/** Android versions in a file's text that differ from `table`: [{ line, key, version, latest, index }]. */
export function androidPins(text, table) {
  const out = [];
  const lines = text.split('\n');
  for (const { key, re } of ANDROID_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const line = text.slice(0, m.index).split('\n').length;
      if (lines[line - 1].includes(IGNORE_MARKER)) continue;
      const want = String(table[key]);
      if (m.groups.version === want) continue;
      const index = m.index + m[0].lastIndexOf(m.groups.version);
      out.push({ line, key, version: m.groups.version, latest: want, index });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** The repository (`3pino/<name>`) and stable version (`vX.Y.Z`) declared by this checkout, or null. */
export function selfTarget(remoteUrl, packageJsonText, cargoTomlText = '') {
  const repoMatch = /github\.com[:/](3pino\/[\w.-]+?)(?:\.git)?\/?$/.exec((remoteUrl ?? '').trim());
  if (!repoMatch) return null;
  let ver = null;
  if (packageJsonText) {
    try {
      const v = JSON.parse(packageJsonText).version;
      if (typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v)) ver = `v${v}`;
    } catch {
      // ignore invalid JSON
    }
  }
  if (!ver && cargoTomlText) {
    const m = /^\s*version\s*=\s*"(\d+\.\d+\.\d+)"/m.exec(cargoTomlText);
    if (m) ver = `v${m[1]}`;
  }
  return ver ? { repo: repoMatch[1], version: ver } : null;
}

/** `3pino/<name>` of an origin URL, or null. */
export function repoOf(remoteUrl) {
  return /github\.com[:/](3pino\/[\w.-]+?)(?:\.git)?\/?$/.exec((remoteUrl ?? '').trim())?.[1] ?? null;
}

/** The version the checkout declares, as a tag (`vX.Y.Z[-beta.N]`), or null. `read(path)` returns the text or null. */
export function declaredVersion(read) {
  const list = read(LIST_PATH);
  const files = list === null ? ['package.json', 'Cargo.toml'] : parseFileList(list).slice(0, 1);
  for (const file of files) {
    const text = read(file);
    if (text === null) continue;
    try {
      const version = readVersion(file, text);
      if (version && VERSION.test(version)) return `v${version}`;
    } catch {
      // an unreadable version file is release-version check's to report
    }
  }
  return null;
}

/** The output of `git ls-remote --tags` as tag -> commit (of an annotated tag, the commit it points to). */
export function parseTagRefs(out) {
  const tags = new Map();
  for (const line of out.split('\n')) {
    const m = /^([0-9a-f]+)\s+refs\/tags\/(.+?)(\^\{\})?$/.exec(line.trim());
    if (m && (m[3] || !tags.has(m[2]))) tags.set(m[2], m[1]);
  }
  return tags;
}

/**
 * Why this checkout is publishing a version (so that pins that are behind fail), or null.
 * `tags` are the repository's own (tag -> commit), `head` is the commit checked out.
 */
export function releaseReason({ strict, ref, declared, tags, head }) {
  if (strict) return '--strict';
  if (ref?.startsWith('refs/tags/')) return `building the tag ${ref.slice('refs/tags/'.length)}`;
  if (!tags) return null;
  if (declared && !tags.has(declared)) return `${declared} is not tagged yet`;
  const tagged = [...tags].find(([name, sha]) => sha === head && name.startsWith('v') && VERSION.test(name.slice(1)));
  return tagged ? `HEAD is tagged ${tagged[0]}` : null;
}

/** How far apart the clocks of the machines that commit and tag may be. */
export const CLOCK_MARGIN_MS = 60_000;

/**
 * Whether all of the tags (their times in ms) were made after the version bump. A time that is missing, or later than
 * now (a wrong clock), does not count.
 */
export function taggedAfter(times, bumped, now = Date.now()) {
  return times.length > 0 && times.every((t) => t > bumped + CLOCK_MARGIN_MS && t <= now + CLOCK_MARGIN_MS);
}

/**
 * When `declared` was bumped (ms): the committer date of the commit that brought it onto this branch, or of that
 * commit's first parent if it is later (a rebase that kept the date). Null if it cannot be told.
 */
export function bumpTime(root, declared) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const read = (commit) => (path) => {
    try {
      return git('show', `${commit}:${path}`);
    } catch {
      return null;
    }
  };
  try {
    // a bump that is not committed has no time
    if (declaredVersion(read('HEAD')) !== declared) return null;
    const head = git('rev-parse', 'HEAD');
    const list = read('HEAD')(LIST_PATH);
    const files = [LIST_PATH, 'package.json', 'Cargo.toml', ...(list === null ? [] : parseFileList(list).slice(0, 1))];
    for (const deepen of [0, 20, 200, 2000]) {
      // actions/checkout fetches one commit
      if (deepen > 0) git('fetch', '-q', '--no-tags', `--deepen=${deepen}`, 'origin', head);
      let bump = null;
      let older = false;
      for (const commit of git('log', '--first-parent', '--format=%H', head, '--', ...files).split('\n')) {
        older = declaredVersion(read(commit)) !== declared;
        if (older) break;
        bump = commit;
      }
      // every commit has it: the first commit of the repository, unless the history is cut off
      if (!older && git('rev-parse', '--is-shallow-repository') === 'true') continue;
      if (!bump) return null;
      const [own, parent = own] = git('rev-list', '--first-parent', '--max-count=2', '--timestamp', bump)
        .split('\n')
        .map((line) => Number(line.split(' ')[0]));
      return Math.max(own, parent) * 1000;
    }
  } catch {
    // no history to read
  }
  return null;
}

/**
 * Repositories pinned at more than one version: [{ repo, pins }] (`pins` hold `rel` too).
 */
export function mixedPins(pins) {
  const groups = new Map();
  for (const pin of pins) {
    const key = `${pin.repo.toLowerCase()}\t${pin.kind}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pin);
  }
  return [...groups.values()]
    .filter((list) => new Set(list.map((p) => p.version + p.suffix)).size > 1)
    .map((list) => ({ repo: list[0].repo, pins: list }));
}

/** The latest version among tags: the highest vX.Y.Z (kind `full`) or the highest major vN (kind `major`). Null if none. */
export function latestVersion(tags, kind) {
  if (kind === 'major') {
    const majors = tags.map((t) => /^v(\d+)$/.exec(t)).filter(Boolean).map((m) => Number(m[1]));
    return majors.length > 0 ? `v${Math.max(...majors)}` : null;
  }
  const versions = tags.map((t) => SEMVER.exec(t)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  if (versions.length === 0) return null;
  versions.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return `v${versions.at(-1).join('.')}`;
}

/**
 * Whether the pin is compared with the published release instead of the tags. Not for a repository's pins to itself
 * (they are bumped before the release), nor for a beta pin (releases/latest never shows a beta).
 */
export function usesRelease(pin, selfRepo) {
  return RELEASE_REPOS.has(pin.repo) && pin.repo !== selfRepo && !pin.beta;
}

/** The version that releases/latest redirects to, from the response headers. Throws for any other response. */
export function releaseVersion(headers) {
  const m = /^location:\s*\S+\/releases\/tag\/(v\d+\.\d+\.\d+)\s*$/im.exec(headers);
  if (!m) throw new Error('releases/latest did not redirect to a version');
  return m[1];
}

/** Whether a pin that differs from the published version is ahead of it (not published yet). */
export function isUnpublished(version, published) {
  return version !== published && latestVersion([version, published], 'full') === version;
}

/** The last beta tag of the stable version `declared` (`vX.Y.Z`) among the tag names, or null. */
export function latestBeta(declared, names) {
  if (!declared || !SEMVER.test(declared)) return null;
  const prefix = `${declared}-beta.`;
  const numbers = names.filter((n) => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length))).map((n) => Number(n.slice(prefix.length)));
  return numbers.length > 0 ? `${prefix}${Math.max(...numbers)}` : null;
}

/**
 * The repositories whose pinned versions differ between two lists of pins: [{ repo, there, here }] (`there` and `here`
 * are the versions joined with `/`, empty where the repository is not pinned). Pins to `selfRepo` are left out: they
 * follow the version that is being published.
 */
export function pinDifference(there, here, selfRepo) {
  const versions = (pins) => {
    const byRepo = new Map();
    for (const pin of pins) {
      if (pin.repo === selfRepo) continue;
      if (!byRepo.has(pin.repo)) byRepo.set(pin.repo, new Set());
      byRepo.get(pin.repo).add(pin.version + pin.suffix);
    }
    return new Map([...byRepo].map(([repo, set]) => [repo, [...set].sort().join('/')]));
  };
  const a = versions(there);
  const b = versions(here);
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((repo) => a.get(repo) !== b.get(repo))
    .sort()
    .map((repo) => ({ repo, there: a.get(repo) ?? '', here: b.get(repo) ?? '' }));
}

/** Pins that are behind: [{ ...pin, latest }]. `latestOf(repo, kind, pin)` returns the latest version (or null). */
export function stalePins(pins, latestOf) {
  const stale = [];
  for (const pin of pins) {
    const latest = latestOf(pin.repo, pin.kind, pin);
    if (latest && latest !== pin.version) stale.push({ ...pin, latest });
  }
  return stale;
}

/**
 * The npm dependencies whose spec changed between two texts of a package.json, as `name@spec`.
 * A plain `npm install` keeps the commit of a git dependency that is already in package-lock.json,
 * so these have to be installed by name.
 */
export function changedNpmSpecs(before, after) {
  let a;
  let b;
  try {
    a = JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    return [];
  }
  const specs = [];
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, spec] of Object.entries(b[field] ?? {})) {
      if (a[field]?.[name] !== spec) specs.push(`${name}@${spec}`);
    }
  }
  return specs;
}

/**
 * The 3pino git dependencies of a package.json pinned to a tag (`#vX.Y.Z`) whose package-lock.json holds another
 * version: [{ name, spec, field, pinned, locked }] (`locked` is null when the lock has no such package).
 * The tag of a 3pino package is its version (`release-version` and the npm packages bump them together).
 */
export function staleLocks(packageJson, packageLock) {
  let pkg;
  let lock;
  try {
    pkg = JSON.parse(packageJson);
    lock = JSON.parse(packageLock);
  } catch {
    return [];
  }
  const stale = [];
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
      const m = /3pino\/[\w.-]+?(?:\.git)?#v(\d+\.\d+\.\d+)$/.exec(spec);
      if (!m) continue;
      const locked = lock.packages?.[`node_modules/${name}`]?.version ?? null;
      if (locked !== m[1]) stale.push({ name, spec, field, pinned: m[1], locked });
    }
  }
  return stale;
}

/**
 * The arguments of `npm` that install the given `name@spec` in a package.json's directory. Dev dependencies get `-D`:
 * npm fails ("Invalid comparator") on a plain install of a git spec that is also a peer dependency.
 */
export function npmInstallArgs(packageJson, specs) {
  let pkg = {};
  try {
    pkg = JSON.parse(packageJson);
  } catch {
    // keep the plain command
  }
  const nameOf = (s) => s.slice(0, s.indexOf('@', 1));
  const dev = specs.filter((s) => pkg.devDependencies?.[nameOf(s)] !== undefined);
  const other = specs.filter((s) => !dev.includes(s));
  const commands = [];
  if (other.length > 0) commands.push(['install', ...other]);
  if (dev.length > 0) commands.push(['install', '-D', ...dev]);
  return commands;
}

/** `npmInstallArgs` as command lines to run by hand. */
export function npmInstallCommands(packageJson, specs) {
  return npmInstallArgs(packageJson, specs).map((args) => `npm ${args.map((a) => (a.includes('@') ? `"${a}"` : a)).join(' ')}`);
}

/** The files whose pins are checked: tracked, in the checkout, and neither a lock file nor a test. */
export function checkedFiles(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((rel) => rel && !SKIPPED_FILE.test(rel) && existsSync(join(root, rel)));
}

/** The text with the given stale pins rewritten (from the end, so offsets stay valid). */
export function applyFixes(text, stale) {
  let out = text;
  for (const pin of [...stale].sort((a, b) => b.index - a.index)) {
    out = out.slice(0, pin.index) + pin.latest + out.slice(pin.index + pin.version.length);
  }
  return out;
}

/** Whether a failed read from GitHub is worth another try (a server or network error, not a wrong name). */
export function isTransient(message) {
  return /(returned error|HTTP)[^\n]{0,10}\b(429|5\d\d)\b|Could not resolve host|Couldn't connect|Failed to connect|timed out|Connection reset|RPC failed|early EOF|unexpected disconnect/i.test(
    message,
  );
}

/** Runs a command that reads from GitHub, waiting and trying again after a transient failure. */
function readRemote(command, args, env = process.env) {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync(command, args, {
        encoding: 'utf8',
        env: { ...env, GIT_TERMINAL_PROMPT: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      if (attempt >= 4 || !isTransient(`${e.message}\n${e.stderr ?? ''}`)) throw e;
      console.error(`Could not reach GitHub; trying again in ${attempt * 10}s`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 10_000);
    }
  }
}

function remoteTags(repo) {
  return parseTagRefs(readRemote('git', ['ls-remote', '--tags', `https://github.com/${repo}.git`]));
}

/**
 * Fetches the tags of `repo` with their commits (depth 1) into a new bare repository, and returns `read(git)`.
 * `git(args, options)` runs git there.
 */
function withFetchedTags(repo, names, fetchOptions, read) {
  const dir = mkdtempSync(join(tmpdir(), 'check-pins-tags-'));
  // a git hook's variables must not point these commands at the checkout
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_INDEX_FILE']) delete env[k];
  const git = (args, options) =>
    execFileSync('git', [`--git-dir=${dir}`, ...args], { env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options });
  try {
    git(['init', '-q', '--bare']);
    const refs = names.map((n) => `refs/tags/${n}:refs/tags/${n}`);
    readRemote('git', [`--git-dir=${dir}`, 'fetch', '-q', '--depth=1', ...fetchOptions, `https://github.com/${repo}.git`, ...refs], env);
    return read(git);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** tag -> when it was made (ms). Fetches only the tags and their commits. */
function remoteTagTimes(repo, names) {
  return withFetchedTags(repo, names, ['--filter=tree:0'], (git) => {
    const out = git(['for-each-ref', '--format=%(refname:strip=2) %(creatordate:unix)', 'refs/tags']);
    return new Map(
      out
        .split('\n')
        .filter(Boolean)
        .map((line) => [line.split(' ')[0], Number(line.split(' ')[1]) * 1000]),
    );
  });
}

/** The pins in the checked files of a tag of `repo`, read from GitHub. */
function remoteTagPins(repo, tag) {
  return withFetchedTags(repo, [tag], [], (git) => {
    // `<mode> <type> <object>\t<path>`
    const blobs = git(['ls-tree', '-r', '-z', '--full-tree', `refs/tags/${tag}^{commit}`], { maxBuffer: 1 << 28 })
      .split('\0')
      .filter(Boolean)
      .map((entry) => ({ meta: entry.slice(0, entry.indexOf('\t')).split(' '), path: entry.slice(entry.indexOf('\t') + 1) }))
      .filter(({ meta, path }) => meta[1] === 'blob' && !SKIPPED_FILE.test(path));
    // `<object> blob <size>\n<content>\n` for each
    const out = git(['cat-file', '--batch'], { input: blobs.map((b) => b.meta[2]).join('\n'), encoding: null, maxBuffer: 1 << 30 });
    const pins = [];
    for (let at = 0; at < out.length; ) {
      const start = out.indexOf('\n', at) + 1;
      const end = start + Number(out.toString('utf8', at, start).split(' ')[2]);
      const content = out.subarray(start, end);
      if (!content.includes(0)) pins.push(...findPins(content.toString('utf8')));
      at = end + 1;
    }
    return pins;
  });
}

function publishedVersion(repo) {
  // curl, not the API: no rate limit and no login
  return releaseVersion(
    readRemote('curl', ['-sS', '--fail', '--head', '--max-time', '30', `https://github.com/${repo}/releases/latest`]),
  );
}

function main() {
  const fix = process.argv.includes('--fix');
  const strict = process.argv.includes('--strict');
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const files = checkedFiles(root);

  let originUrl = '';
  try {
    originUrl = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    // a checkout without an origin remote still checks against remote tags
  }
  const rootPkg = existsSync(join(root, 'package.json')) ? readFileSync(join(root, 'package.json'), 'utf8') : '';
  const rootCargo = existsSync(join(root, 'Cargo.toml')) ? readFileSync(join(root, 'Cargo.toml'), 'utf8') : '';
  const self = selfTarget(originUrl, rootPkg, rootCargo);

  const selfRepo = repoOf(originUrl);
  const declared = declaredVersion((path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null));

  let failed = false;
  const cached = (read, what) => {
    const cache = new Map();
    return (repo) => {
      if (!cache.has(repo)) {
        let value = null;
        try {
          value = read(repo);
        } catch (e) {
          console.error(`Could not read the ${what} of ${repo}: ${String(e.message).split('\n')[0]}`);
          failed = true;
        }
        cache.set(repo, value);
      }
      return cache.get(repo);
    };
  };
  const tagsOf = cached(remoteTags, 'tags');
  const publishedOf = cached(publishedVersion, 'latest release');
  const latestOf = (repo, kind, pin) => {
    if (usesRelease(pin, selfRepo)) return publishedOf(repo);
    const tags = tagsOf(repo);
    if (!tags) return null;
    const names = [...tags.keys()];
    if (self && repo === self.repo) names.push(self.version);
    return latestVersion(names, kind);
  };
  // A full version has to be a tag (or the one this checkout is about to publish)
  const exists = (pin) => {
    const tags = tagsOf(pin.repo);
    if (!tags) return true;
    const version = pin.version + pin.suffix;
    if (tags.has(version) || (pin.repo === selfRepo && version === declared)) return true;
    return pin.kind === 'major' && latestVersion([...tags.keys()], 'major') === null;
  };

  let head = null;
  try {
    head = execFileSync('git', ['rev-parse', '-q', '--verify', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    // no commit yet
  }
  const ownTags = selfRepo ? tagsOf(selfRepo) : null;
  const reason = releaseReason({ strict, ref: process.env.GITHUB_REF, declared, tags: ownTags, head });
  // the declared version is being published now (not a commit whose release is over)
  const publishing = Boolean(declared && ownTags && (process.env.GITHUB_REF === `refs/tags/${declared}` || !ownTags.has(declared)));
  /** The text of a checked file, or null for a binary one. */
  const textOf = (rel) => {
    const buf = readFileSync(join(root, rel));
    return buf.includes(0) ? null : buf.toString('utf8');
  };
  // The beta this stable version comes from. The tagged commit counts too: CI of its branch may run after the tag push
  const beta = publishing || ownTags?.get(declared) === head ? latestBeta(declared, [...(ownTags?.keys() ?? [])]) : null;
  let fromBeta; // pinDifference from the beta; read when a pin is behind, null if the beta cannot be read
  /** Whether this is a stable version with the pins of its beta. */
  const samePinsAsBeta = () => {
    if (!beta) return false;
    if (fromBeta === undefined) {
      try {
        const here = files.flatMap((rel) => findPins(textOf(rel) ?? ''));
        fromBeta = pinDifference(remoteTagPins(selfRepo, beta), here, selfRepo);
      } catch (e) {
        console.error(`Could not read ${beta} of ${selfRepo}: ${String(e.message).split('\n')[0]}`);
        failed = true;
        fromBeta = null;
      }
    }
    return fromBeta?.length === 0;
  };
  let bumped;
  /** Whether every version newer than the pin was tagged after this version was bumped. */
  const newerThanBump = (pin) => {
    if (!publishing || pin.kind !== 'full' || pin.repo === selfRepo) return false;
    const newer = [...(tagsOf(pin.repo)?.keys() ?? [])].filter(
      (name) => SEMVER.test(name) && name !== pin.version && latestVersion([pin.version, name], 'full') === name && latestVersion([name, pin.latest], 'full') === pin.latest,
    );
    if (newer.length === 0) return false;
    if (bumped === undefined) bumped = bumpTime(root, declared);
    if (bumped === null) return false;
    try {
      const times = remoteTagTimes(pin.repo, newer);
      return taggedAfter(
        newer.map((name) => times.get(name)),
        bumped,
      );
    } catch (e) {
      console.error(`Could not read the tag times of ${pin.repo}: ${String(e.message).split('\n')[0]}`);
      return false;
    }
  };

  // A line in the log, and an annotation on the run so that a passing run still shows it
  const warn = (rel, line, message) => {
    console.log(`${rel}:${line}: ${message}`);
    if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning file=${rel},line=${line}::${message}`);
  };

  const android = JSON.parse(readFileSync(ANDROID_FILE, 'utf8'));
  let behind = 0;
  let unpublished = 0;
  let warned = 0;
  let later = 0;
  let asInBeta = 0;
  let wrong = 0;
  const allPins = [];
  // dir -> Set of name@spec to install there
  const npmInstalls = new Map();
  const addInstalls = (dir, specs) => {
    if (!npmInstalls.has(dir)) npmInstalls.set(dir, new Set());
    for (const s of specs) npmInstalls.get(dir).add(s);
  };
  for (const rel of files) {
    const text = textOf(rel);
    if (text === null) continue;
    const pins = findPins(text);
    allPins.push(...pins.map((p) => ({ ...p, rel })));
    const differing = stalePins(pins, latestOf);
    const ahead = differing.filter((p) => usesRelease(p, selfRepo) && isUnpublished(p.version, p.latest));
    const missing = pins.filter((p) => !ahead.some((a) => a.index === p.index) && !exists(p));
    const stale = differing.filter((p) => !ahead.includes(p));
    const androidStale = androidPins(text, android);
    for (const p of ahead) console.log(`${rel}:${p.line}: ${p.repo} ${p.version} is not published yet; wait for it`);
    unpublished += ahead.length;
    if (!fix) {
      for (const p of missing) console.log(`${rel}:${p.line}: ${p.repo} ${p.version}${p.suffix} does not exist`);
      wrong += missing.length;
    }
    if (stale.length === 0 && androidStale.length === 0) continue;
    for (const p of stale) {
      if (missing.some((m) => m.index === p.index) && !fix) continue;
      const message = `${p.repo} ${p.version} -> ${p.latest}`;
      // without a declared version, a repository's pins to itself can only be updated after the tag
      if (!fix && (!reason || (p.repo === selfRepo && !declared))) {
        warn(rel, p.line, message);
        warned++;
      } else if (!fix && p.repo !== selfRepo && samePinsAsBeta()) {
        warn(rel, p.line, `${message} (same pins as ${beta})`);
        asInBeta++;
      } else if (!fix && newerThanBump(p)) {
        warn(rel, p.line, `${message} (tagged after the version bump)`);
        later++;
      } else {
        console.log(`${rel}:${p.line}: ${message}`);
        behind++;
      }
    }
    for (const p of androidStale) console.log(`${rel}:${p.line}: Android ${p.key} ${p.version} -> ${p.latest} (android.json)`);
    behind += androidStale.length;
    if (fix) {
      const fixed = applyFixes(text, [...stale, ...androidStale]);
      writeFileSync(join(root, rel), fixed);
      if (/(^|\/)package\.json$/.test(rel)) addInstalls(dirname(rel), changedNpmSpecs(text, fixed));
    }
  }

  // --fix brings every pin to the latest version, so they cannot differ afterwards
  if (!fix) {
    for (const { repo, pins } of mixedPins(allPins)) {
      console.log(`${repo} is pinned at different versions:`);
      for (const p of pins) console.log(`  ${p.rel}:${p.line}: ${p.version}${p.suffix}`);
      wrong++;
    }
  }

  // Lock files that do not hold the pinned versions (read after --fix, so a pin just rewritten is not reported twice)
  let lockBehind = 0;
  for (const rel of files.filter((f) => /(^|\/)package\.json$/.test(f))) {
    const lockRel = join(dirname(rel), 'package-lock.json');
    if (!existsSync(join(root, lockRel))) continue;
    const pkgText = readFileSync(join(root, rel), 'utf8');
    const stale = staleLocks(pkgText, readFileSync(join(root, lockRel), 'utf8'));
    // After --fix, the rewritten pins are behind in the lock by definition; they are installed anyway
    const reported = fix ? stale.filter((s) => !npmInstalls.get(dirname(rel))?.has(`${s.name}@${s.spec}`)) : stale;
    for (const s of reported) {
      console.log(`${lockRel}: ${s.name} is ${s.locked ?? 'missing'}, but ${rel} pins v${s.pinned}`);
    }
    lockBehind += reported.length;
    if (fix) addInstalls(dirname(rel), stale.map((s) => `${s.name}@${s.spec}`));
  }

  if (unpublished > 0 || wrong > 0) process.exitCode = 1;
  if (failed) process.exitCode = 2;
  else if (behind === 0 && lockBehind === 0) {
    if (warned > 0) {
      console.log(`${warned} pin(s) are behind the latest version. A warning for now; it fails when a version is published.`);
    }
    if (later > 0) console.log(`${later} pin(s) are behind tags made after the version bump. A warning only.`);
    if (asInBeta > 0) console.log(`${asInBeta} pin(s) are behind, but the pins are those of ${beta}. A warning only.`);
    if (warned === 0 && later === 0 && asInBeta === 0 && unpublished === 0 && wrong === 0) console.log('All pins are the latest.');
  } else if (fix) {
    if (behind > 0) console.log(`Updated ${behind} pin(s).`);
    console.log('Refresh the lock files:');
    // npm keeps the locked commit of a git dependency on a plain `npm install`; name them
    for (const [dir, specs] of npmInstalls) {
      if (specs.size === 0) continue;
      const cd = dir === '.' ? '' : `cd ${dir} && `;
      const pkgText = readFileSync(join(root, dir, 'package.json'), 'utf8');
      for (const command of npmInstallCommands(pkgText, [...specs])) console.log(`  ${cd}${command}`);
    }
    console.log('  Cargo.toml: cargo update -p <crate> (or any cargo build)');
  } else {
    if (reason && behind > 0) console.log(`Pins that are behind fail here: ${reason}.`);
    if (fromBeta?.length) {
      const list = fromBeta.map((d) => `${d.repo} ${d.there || 'none'} there, ${d.here || 'none'} here`).join('; ');
      console.log(`The pins are not those of ${beta}: ${list}.`);
    }
    process.exitCode = 1;
  }
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
