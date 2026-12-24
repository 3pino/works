#!/usr/bin/env node
// Finds pins to 3pino repositories and GitHub Actions that are not the latest version (no dependencies).
//
//   check-pins          list the pins that are behind (exit code 1 if there are any)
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
// Exit code: 1 if a pin or a lock is behind (without --fix) or a pin is not published yet, 2 if the latest version
// could not be read, 0 otherwise.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const IGNORE_MARKER = 'check-pins:ignore';
// Lock files hold resolved versions; tests may hold old versions on purpose
const SKIPPED_FILE = /(^|\/)(package-lock\.json|Cargo\.lock|pnpm-lock\.yaml|yarn\.lock)$|\.(test|spec)\.[^/]+$/;
const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
// Repositories whose release files are downloaded (by CI and so on): a tag alone is not usable yet.
// Listed by hand: the shared packages only tag, and some still hold an old release (ui-kit-web).
const RELEASE_REPOS = new Set(['3pino/pino-works-server']);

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
      // `vX.Y.Z-beta.N` is read as vX.Y.Z
      const beta = text[offset + m.groups.version.length] === '-';
      pins.push({ line: line + 1, repo: m.groups.repo, version: m.groups.version, kind, index: offset, beta });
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
 * The commands that install the given `name@spec` in a package.json's directory. Dev dependencies get `-D`:
 * npm fails ("Invalid comparator") on a plain install of a git spec that is also a peer dependency.
 */
export function npmInstallCommands(packageJson, specs) {
  let pkg = {};
  try {
    pkg = JSON.parse(packageJson);
  } catch {
    // keep the plain command
  }
  const nameOf = (s) => s.slice(0, s.indexOf('@', 1));
  const dev = specs.filter((s) => pkg.devDependencies?.[nameOf(s)] !== undefined);
  const other = specs.filter((s) => !dev.includes(s));
  const quote = (list) => list.map((s) => `"${s}"`).join(' ');
  const commands = [];
  if (other.length > 0) commands.push(`npm install ${quote(other)}`);
  if (dev.length > 0) commands.push(`npm install -D ${quote(dev)}`);
  return commands;
}

/** The text with the given stale pins rewritten (from the end, so offsets stay valid). */
export function applyFixes(text, stale) {
  let out = text;
  for (const pin of [...stale].sort((a, b) => b.index - a.index)) {
    out = out.slice(0, pin.index) + pin.latest + out.slice(pin.index + pin.version.length);
  }
  return out;
}

function remoteTags(repo) {
  const out = execFileSync('git', ['ls-remote', '--tags', '--refs', `https://github.com/${repo}.git`], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return out
    .split('\n')
    .map((l) => l.split('refs/tags/')[1])
    .filter(Boolean);
}

function publishedVersion(repo) {
  // curl, not the API: no rate limit and no login
  return releaseVersion(
    execFileSync('curl', ['-sS', '--fail', '--head', '--max-time', '30', `https://github.com/${repo}/releases/latest`], {
      encoding: 'utf8',
    }),
  );
}

function main() {
  const fix = process.argv.includes('--fix');
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((rel) => rel && !SKIPPED_FILE.test(rel) && existsSync(join(root, rel)));

  let originUrl = '';
  try {
    originUrl = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    // a checkout without an origin remote still checks against remote tags
  }
  const rootPkg = existsSync(join(root, 'package.json')) ? readFileSync(join(root, 'package.json'), 'utf8') : '';
  const rootCargo = existsSync(join(root, 'Cargo.toml')) ? readFileSync(join(root, 'Cargo.toml'), 'utf8') : '';
  const self = selfTarget(originUrl, rootPkg, rootCargo);

  const cache = new Map();
  let failed = false;
  const latestOf = (repo, kind, pin) => {
    const released = usesRelease(pin, self?.repo);
    const key = `${repo}\t${kind}\t${released}`;
    if (!cache.has(key)) {
      let latest = null;
      try {
        if (released) latest = publishedVersion(repo);
        else {
          const tags = remoteTags(repo);
          if (self && repo === self.repo) tags.push(self.version);
          latest = latestVersion(tags, kind);
        }
      } catch (e) {
        const what = released ? 'latest release' : 'tags';
        console.error(`Could not read the ${what} of ${repo}: ${String(e.message).split('\n')[0]}`);
        failed = true;
      }
      cache.set(key, latest);
    }
    return cache.get(key);
  };

  const android = JSON.parse(readFileSync(ANDROID_FILE, 'utf8'));
  let behind = 0;
  let unpublished = 0;
  // dir -> Set of name@spec to install there
  const npmInstalls = new Map();
  const addInstalls = (dir, specs) => {
    if (!npmInstalls.has(dir)) npmInstalls.set(dir, new Set());
    for (const s of specs) npmInstalls.get(dir).add(s);
  };
  for (const rel of files) {
    const buf = readFileSync(join(root, rel));
    if (buf.includes(0)) continue;
    const text = buf.toString('utf8');
    const differing = stalePins(findPins(text), latestOf);
    const ahead = differing.filter((p) => usesRelease(p, self?.repo) && isUnpublished(p.version, p.latest));
    const stale = differing.filter((p) => !ahead.includes(p));
    const androidStale = androidPins(text, android);
    for (const p of ahead) console.log(`${rel}:${p.line}: ${p.repo} ${p.version} はまだ公開されていません。公開を待ってください`);
    unpublished += ahead.length;
    if (stale.length === 0 && androidStale.length === 0) continue;
    for (const p of stale) console.log(`${rel}:${p.line}: ${p.repo} ${p.version} -> ${p.latest}`);
    for (const p of androidStale) console.log(`${rel}:${p.line}: Android ${p.key} ${p.version} -> ${p.latest} (android.json)`);
    behind += androidStale.length;
    behind += stale.length;
    if (fix) {
      const fixed = applyFixes(text, [...stale, ...androidStale]);
      writeFileSync(join(root, rel), fixed);
      if (/(^|\/)package\.json$/.test(rel)) addInstalls(dirname(rel), changedNpmSpecs(text, fixed));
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

  if (unpublished > 0) process.exitCode = 1;
  if (failed) process.exitCode = 2;
  else if (behind === 0 && lockBehind === 0) {
    if (unpublished === 0) console.log('All pins are the latest.');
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
  } else process.exitCode = 1;
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
