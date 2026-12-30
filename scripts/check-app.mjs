#!/usr/bin/env node
// The register of the 3pino Works apps (apps.json at the root of this package), and its checks.
//
//   check-app <id>                     in an app's repository: icon.svg, --hue, identifier, updater key, minSdk, platforms,
//                                      and the .desktop file that gives the Linux window its icon
//   check-app --brand-icons <file>     in ui-kit-web: the `<id>-logo` line art of every app
//
// Other code reads apps.json from this package, pinned by tag (github:3pino/works#<tag>).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APPS_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps.json');
export const PLATFORMS = ['android', 'linux', 'windows'];
/** --hue of @3pino/design-system when an app sets none. */
export const DEFAULT_HUE = 248;

export function loadApps(file = APPS_FILE) {
  return JSON.parse(readFileSync(file, 'utf8')).apps;
}

/**
 * The line art of an icon in one form: the elements inside `<svg>`, each as `<tag a="v"/>`
 * with its attributes in their order, no space before a minus sign in the path data.
 */
export function canonicalIcon(source) {
  const inner = source.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  const out = [];
  for (const m of inner.matchAll(/<([a-z]+)((?:\s+[a-zA-Z-]+="[^"]*")*)\s*\/>/g)) {
    const attrs = [...m[2].matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].map(([, k, v]) => {
      const value = k === 'd' ? v.replace(/\s+-/g, '-').replace(/\s+/g, ' ').trim() : v;
      return ` ${k}="${value}"`;
    });
    out.push(`<${m[1]}${attrs.join('')}/>`);
  }
  return out.join('');
}

/** The icon.svg with its line art replaced by `icon` (the form of canonicalIcon), one element per line. */
export function fixIcon(source, icon) {
  const elements = icon.replace(/\/></g, '/>\n  <');
  return source.replace(/(<svg[^>]*>)[\s\S]*(<\/svg>)/, (_, open, close) => `${open}\n  ${elements}\n${close}`);
}

/** The text of a package.json or app.css with the app's --hue set to `hue`. */
export function fixHue(text, hue) {
  return text.replace(/(make-app-icons[^"&]*?--hue\s+)\d+/, `$1${hue}`).replace(/(--hue:\s*)\d+/, `$1${hue}`);
}

/** Problems of the register itself (empty when it is fine). */
export function validate(apps) {
  const errors = [];
  const ids = new Set();
  for (const a of apps) {
    const at = `apps.json ${a.id ?? '?'}`;
    if (!/^[a-z][a-z0-9-]*$/.test(a.id ?? '')) errors.push(`${at}: id must be lower-case letters, digits and -`);
    if (ids.has(a.id)) errors.push(`${at}: the id appears twice`);
    ids.add(a.id);
    for (const k of ['name', 'description', 'repo', 'icon', 'identifier']) {
      if (typeof a[k] !== 'string' || !a[k]) errors.push(`${at}: ${k} is missing`);
    }
    if (a.name && !/^[A-Z]/.test(a.name)) errors.push(`${at}: name is the official name, first letter upper-case (docs/conventions.md)`);
    if (a.repo && !/^[\w.-]+\/[\w.-]+$/.test(a.repo)) errors.push(`${at}: repo must be owner/name`);
    if (!Number.isInteger(a.hue) || a.hue < 0 || a.hue > 359) errors.push(`${at}: hue must be 0 to 359`);
    if (a.icon && canonicalIcon(`<svg>${a.icon}</svg>`) !== a.icon) errors.push(`${at}: icon is not in the form of canonicalIcon`);
    if (a.beta !== undefined && typeof a.beta !== 'boolean') errors.push(`${at}: beta must be true or false`);
    if (!Array.isArray(a.platforms) || !a.platforms.length || a.platforms.some((p) => !PLATFORMS.includes(p))) {
      errors.push(`${at}: platforms must be some of ${PLATFORMS.join(', ')}`);
    }
    const android = a.platforms?.includes('android');
    if (android !== /^[0-9a-f]{64}$/.test(a.androidCertSha256 ?? '')) {
      errors.push(`${at}: androidCertSha256 (64 lower-case hex) goes with the android platform, and only with it`);
    }
    if (android !== (Number.isInteger(a.androidMinSdk) && a.androidMinSdk >= 21)) {
      errors.push(`${at}: androidMinSdk (the lowest API level the app needs, 21 or more) goes with the android platform, and only with it`);
    }
    if (a.updaterPubkey !== undefined && !/^[A-Za-z0-9+/]+=*$/.test(a.updaterPubkey)) errors.push(`${at}: updaterPubkey must be base64`);
  }
  return errors;
}

/** The rows of the app table in README.md. */
export function readmeRows(apps) {
  return apps.map((a) => `| [${a.name}](https://github.com/${a.repo}) | ${a.beta ? '（ベータ版）' : ''}${a.description} |`);
}

function gitFiles(root) {
  return execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
}

/** The directory of the app's frontend: the package.json whose `icons` script runs make-app-icons. */
export function appDir(root, files) {
  for (const f of files.filter((f) => f === 'package.json' || f.endsWith('/package.json'))) {
    const pkg = JSON.parse(readFileSync(join(root, f), 'utf8'));
    if (pkg.scripts?.icons?.includes('make-app-icons')) return { dir: dirname(f), icons: pkg.scripts.icons };
  }
  return null;
}

/** JSON merge patch, as tauri applies tauri.<os>.conf.json over tauri.conf.json. */
function merge(base, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out = { ...(base !== null && typeof base === 'object' && !Array.isArray(base) ? base : {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = merge(out[k], v);
  }
  return out;
}

/** The name of the binary tauri runs: mainBinaryName, else the bin of src/main.rs, default-run or the package. */
function binaryName(tauri, cargo) {
  const section = (name) => cargo.split(/^(?=\[)/m).filter((s) => s.startsWith(`${name}\n`));
  const value = (text, key) => text?.match(new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, 'm'))?.[1];
  const main = section('[[bin]]').find((s) => value(s, 'path') === 'src/main.rs');
  const pkg = section('[package]')[0];
  return tauri.mainBinaryName ?? value(main, 'name') ?? value(pkg, 'default-run') ?? value(pkg, 'name');
}

/**
 * On Wayland a window's icon comes from the .desktop file named like its app_id (the binary's name; the identifier with
 * app.enableGTKAppId). tauri names the one it makes after productName, so where they differ the .deb must add another.
 */
function checkLinuxIcon(src, read) {
  const conf = join(src, 'tauri.conf.json');
  const linux = read(join(src, 'tauri.linux.conf.json'));
  const tauri = merge(JSON.parse(read(conf)), linux === null ? {} : JSON.parse(linux));
  const appId = tauri.app?.enableGTKAppId ? tauri.identifier : binaryName(tauri, read(join(src, 'Cargo.toml')) ?? '');
  if (!appId) return [`${join(src, 'Cargo.toml')}: no package name`];
  const names = [`${tauri.productName}.desktop`];
  for (const [to, from] of Object.entries(tauri.bundle?.linux?.deb?.files ?? {})) {
    const name = to.match(/^\/?usr\/share\/applications\/([^/]+)$/)?.[1];
    if (name && read(join(src, from)) !== null) names.push(name);
  }
  if (names.includes(`${appId}.desktop`)) return [];
  return [
    `${conf}: the Linux window's app_id is ${appId}, but the .deb installs no ${appId}.desktop, so Wayland shows a default icon ` +
      `(add one with NoDisplay=true to bundle.linux.deb.files as /usr/share/applications/${appId}.desktop)`,
  ];
}

/** Problems of an app's repository against its entry (empty when they match). */
export function checkApp(app, root = '.') {
  const errors = [];
  const files = gitFiles(root);
  const read = (f) => readFileSync(join(root, f), 'utf8');

  if (!existsSync(join(root, 'icon.svg'))) errors.push('icon.svg: not found at the root');
  else if (canonicalIcon(read('icon.svg')) !== app.icon) errors.push(`icon.svg: the line art differs from apps.json (${app.icon})`);

  const front = appDir(root, files);
  if (!front) {
    errors.push('package.json: no icons script runs make-app-icons');
  } else {
    const hue = Number(front.icons.match(/--hue\s+(\d+)/)?.[1]);
    if (hue !== app.hue) errors.push(`${join(front.dir, 'package.json')}: icons --hue is ${hue}, apps.json says ${app.hue}`);
    const css = join(front.dir, 'src/app.css');
    if (existsSync(join(root, css))) {
      const m = read(css).match(/--hue:\s*(\d+)/);
      const cssHue = m ? Number(m[1]) : DEFAULT_HUE;
      if (cssHue !== app.hue) errors.push(`${css}: --hue is ${cssHue}${m ? '' : ' (the design-system default)'}, apps.json says ${app.hue}`);
    }
    const conf = join(front.dir, 'src-tauri/tauri.conf.json');
    if (existsSync(join(root, conf))) {
      const tauri = JSON.parse(read(conf));
      if (tauri.identifier !== app.identifier) errors.push(`${conf}: identifier is ${tauri.identifier}, apps.json says ${app.identifier}`);
      const pubkey = tauri.plugins?.updater?.pubkey;
      if (pubkey !== app.updaterPubkey) errors.push(`${conf}: the updater pubkey differs from apps.json updaterPubkey`);
      if (app.platforms.includes('linux')) {
        const text = (f) => (existsSync(join(root, f)) ? read(f) : null);
        errors.push(...checkLinuxIcon(dirname(conf), text));
      }
    }
    const gradle = join(front.dir, 'src-tauri/gen/android/app/build.gradle.kts');
    if (app.androidMinSdk && existsSync(join(root, gradle))) {
      const minSdk = Number(read(gradle).match(/\bminSdk\s*=\s*(\d+)/)?.[1]);
      if (minSdk !== app.androidMinSdk) errors.push(`${gradle}: minSdk is ${minSdk}, apps.json androidMinSdk says ${app.androidMinSdk}`);
    }
  }

  const workflows = files.filter((f) => /^\.github\/workflows\/.*\.ya?ml$/.test(f)).map(read).join('\n');
  const builds = {
    android: /android-apk|job:\s*android-release/.test(workflows),
    windows: workflows.includes('windows-latest'),
  };
  for (const [platform, built] of Object.entries(builds)) {
    if (built !== app.platforms.includes(platform)) {
      errors.push(`.github/workflows: ${built ? 'builds' : 'does not build'} ${platform}, apps.json platforms says ${app.platforms.join(', ')}`);
    }
  }
  return errors;
}

/** ui-kit-web's brandIcons.ts with the line art of every app's `<id>-logo`, adding the missing ones. */
export function fixBrandIcons(source, apps) {
  let out = source;
  for (const a of apps) {
    const entry = new RegExp(`('${a.id}-logo':\\s*\\{\\s*body:\\s*')([^']*)(')`);
    const m = out.match(entry);
    if (!m) {
      out = out.replace(/(BRAND_ICONS[^=]*=\s*\{\n)/, (head) => `${head}  /** ${a.id} のロゴ */\n  '${a.id}-logo': {\n    body: '${a.icon}',\n    attrs: {},\n  },\n`);
    } else if (canonicalIcon(`<svg>${m[2]}</svg>`) !== a.icon) {
      out = out.replace(entry, (_, head, _body, tail) => `${head}${a.icon}${tail}`);
    }
  }
  return out;
}

/** Problems of ui-kit-web's brandIcons.ts: every app's `<id>-logo` has its line art. */
export function checkBrandIcons(source, apps) {
  const errors = [];
  for (const a of apps) {
    const m = source.match(new RegExp(`'${a.id}-logo':\\s*\\{\\s*body:\\s*'([^']*)'`));
    if (!m) errors.push(`${a.id}-logo: missing`);
    else if (canonicalIcon(`<svg>${m[1]}</svg>`) !== a.icon) errors.push(`${a.id}-logo: the line art differs from apps.json (${a.icon})`);
  }
  return errors;
}

function main(args) {
  const apps = loadApps();
  let errors = validate(apps);
  if (args[0] === '--brand-icons' && args[1]) {
    errors = errors.concat(checkBrandIcons(readFileSync(args[1], 'utf8'), apps));
  } else if (args.length === 1 && !args[0].startsWith('-')) {
    const app = apps.find((a) => a.id === args[0]);
    if (!app) errors.push(`apps.json has no app ${args[0]}`);
    else errors = errors.concat(checkApp(app));
  } else {
    console.error('usage: check-app <id> | check-app --brand-icons <file>');
    process.exit(2);
  }
  for (const e of errors) console.error(e);
  if (errors.length) process.exit(1);
  console.log('apps.json: ok');
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
