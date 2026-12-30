#!/usr/bin/env node
// Builds app icons from a line-art icon.svg (Lucide, 24x24) and a hue.
//
//   make-app-icons --hue 144
//   make-app-icons --hue 144 --notification <file.xml>   also the Android notification icon (the line art in white)
//
// Input:  the first icon.svg found from the current directory upwards
// Output: src-tauri/icons/ (app-icon, -fg, -bg, -monochrome as .svg and .png, plus icon-manifest.json)
//         and public/icon.svg (favicon)
// Colors are the dark surface and accent of @3pino/design-system, computed from the hue.
// Requires: inkscape (renders SVG to PNG)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** Converts oklch(L C h) to #rrggbb, clamped to the sRGB gamut. */
export function oklchToHex(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const gamma = (x) => {
    const c = Math.max(0, Math.min(1, x));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  };
  return '#' + lin.map((v) => Math.round(gamma(v) * 255).toString(16).padStart(2, '0')).join('');
}

/** Dark tokens of design-system's tokens.css: --surface = oklch(0.21 0.015 hue), --accent = oklch(0.74 0.13 hue) */
export function colors(hue) {
  return {
    bg: oklchToHex(0.21, 0.015, hue),
    fg: oklchToHex(0.74, 0.13, hue),
    // Mid lightness, visible on both light and dark backgrounds
    favicon: oklchToHex(0.6, 0.13, hue),
  };
}

/** The elements inside the <svg> of icon.svg. */
export function innerOf(source) {
  return source.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').trim();
}

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">\n${body}\n</svg>\n`;

/** Places the 24-unit line art on the 1024 canvas with the given offset and scale. */
function art(inner, offset, scale, color) {
  return `  <g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n    ${inner.replace(/\n\s*/g, '\n    ')}\n  </g>`;
}

/** The SVGs to write (name -> content) and icon-manifest.json. */
export function build(inner, hue) {
  const { bg, fg } = colors(hue);
  const files = {
    // Rounded square (regular desktop / iOS-style icon)
    'app-icon': svg(`  <rect width="1024" height="1024" rx="224" fill="${bg}"/>\n${art(inner, 192, 640 / 24, fg)}`),
    // Android adaptive icon (the foreground stays within the central 66%)
    'app-icon-fg': svg(art(inner, 248, 528 / 24, fg)),
    'app-icon-bg': svg(`  <rect width="1024" height="1024" fill="${bg}"/>`),
    'app-icon-monochrome': svg(art(inner, 248, 528 / 24, '#ffffff')),
  };
  const manifest = {
    default: 'app-icon.png',
    bg_color: bg,
    android_bg: 'app-icon-bg.png',
    android_fg: 'app-icon-fg.png',
    android_fg_scale: 100,
    android_monochrome: 'app-icon-monochrome.png',
  };
  return { files, manifest };
}

export function faviconSvg(inner, hue) {
  const { favicon } = colors(hue);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${favicon}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  ${inner.replace(/\n\s*/g, '\n  ')}\n</svg>\n`;
}

const COMMAND_ARGS = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/**
 * Path data with every number set apart. Android reads `0 01-2 2` as other numbers than SVG does: the two flags of
 * an arc may be written without a separator.
 */
export function spacedPath(d) {
  const number = /[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/y;
  const skip = /[\s,]*/y;
  let out = '';
  let command = null;
  let count = 0;
  for (let i = 0; ; ) {
    skip.lastIndex = i;
    i += skip.exec(d)[0].length;
    if (i >= d.length) return out;
    if (d[i].toLowerCase() in COMMAND_ARGS) {
      command = d[i].toLowerCase();
      out += d[i++];
      count = 0;
      continue;
    }
    const flag = command === 'a' && (count % 7 === 3 || count % 7 === 4);
    number.lastIndex = i;
    const value = flag ? /^[01]/.exec(d[i])?.[0] : number.exec(d)?.[0];
    if (value === undefined || !command || !COMMAND_ARGS[command]) throw new Error(`cannot read the path data: ${d}`);
    out += count ? ` ${value}` : value;
    i += value.length;
    count++;
  }
}

/** The path data of one element of the line art. */
function elementPath(tag, attrs) {
  const value = (name, fallback = 0) => (attrs[name] === undefined ? fallback : Number(attrs[name]));
  const n = (x) => String(Number(x.toFixed(4)));
  if (tag === 'path') return spacedPath(attrs.d);
  if (tag === 'line') return `M${n(value('x1'))} ${n(value('y1'))}L${n(value('x2'))} ${n(value('y2'))}`;
  if (tag === 'polyline' || tag === 'polygon') return `M${attrs.points.trim().split(/[\s,]+/).join(' ')}${tag === 'polygon' ? 'z' : ''}`;
  if (tag === 'circle' || tag === 'ellipse') {
    const rx = value(tag === 'circle' ? 'r' : 'rx');
    const ry = value(tag === 'circle' ? 'r' : 'ry');
    const half = (dx) => `a${n(rx)} ${n(ry)} 0 1 0 ${n(dx)} 0`;
    return `M${n(value('cx') - rx)} ${n(value('cy'))}${half(2 * rx)}${half(-2 * rx)}z`;
  }
  if (tag === 'rect') {
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((name) => value(name));
    const rx = Math.min(value('rx', value('ry')), w / 2);
    const ry = Math.min(value('ry', value('rx')), h / 2);
    if (!rx || !ry) return `M${n(x)} ${n(y)}h${n(w)}v${n(h)}h${n(-w)}z`;
    const corner = (dx, dy) => `a${n(rx)} ${n(ry)} 0 0 1 ${n(dx)} ${n(dy)}`;
    return (
      `M${n(x + rx)} ${n(y)}h${n(w - 2 * rx)}${corner(rx, ry)}v${n(h - 2 * ry)}${corner(-rx, ry)}` +
      `h${n(2 * rx - w)}${corner(-rx, -ry)}v${n(2 * ry - h)}${corner(rx, -ry)}z`
    );
  }
  throw new Error(`<${tag}> cannot be put in a notification icon`);
}

/**
 * The line art as path data of an Android VectorDrawable, one for each element: a leading `m` of an element is
 * absolute, and would not be after the data of another.
 */
export function pathData(inner) {
  return [...inner.matchAll(/<([a-z]+)\b([^>]*?)\/?>/g)].map(([, tag, attrs]) =>
    elementPath(tag, Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]))),
  );
}

/** The Android notification icon: the line art in white. */
export function notificationXml(inner) {
  const paths = pathData(inner).map(
    (data) => `    <path
        android:pathData="${data}"
        android:strokeColor="#FFFFFFFF"
        android:strokeWidth="2"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- The notification icon: the line art of icon.svg in white. Written by make-app-icons; do not edit. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
${paths.join('\n')}
</vector>
`;
}

/** Returns the first icon.svg found from dir upwards. */
function findIcon(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    const path = join(d, 'icon.svg');
    if (existsSync(path)) return path;
    if (dirname(d) === d) throw new Error('icon.svg not found');
  }
}

function main() {
  const { values } = parseArgs({ options: { hue: { type: 'string' }, notification: { type: 'string' } } });
  const hue = Number(values.hue);
  if (values.hue === undefined || !Number.isFinite(hue) || hue < 0 || hue >= 360) {
    console.error('Error: hue must be a finite number between 0 and 360 (excluding 360).');
    process.exit(1);
  }
  const inner = innerOf(readFileSync(findIcon('.'), 'utf8'));
  const out = resolve('src-tauri/icons');
  mkdirSync(out, { recursive: true });

  const { files, manifest } = build(inner, hue);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(out, `${name}.svg`), body);
    execFileSync('inkscape', [join(out, `${name}.svg`), '-o', join(out, `${name}.png`), '-w', '1024', '-h', '1024'], { stdio: 'ignore' });
  }
  writeFileSync(join(out, 'icon-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  mkdirSync('public', { recursive: true });
  writeFileSync('public/icon.svg', faviconSvg(inner, hue));
  if (values.notification) writeFileSync(values.notification, notificationXml(inner));
  const { bg, fg } = colors(hue);
  console.log(`hue ${hue}: background ${bg}, stroke ${fg}`);
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
