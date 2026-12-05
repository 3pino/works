#!/usr/bin/env node
// Builds app icons from a line-art icon.svg (Lucide, 24x24) and a hue.
//
//   make-app-icons --hue 144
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

/** Returns the first icon.svg found from dir upwards. */
function findIcon(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    const path = join(d, 'icon.svg');
    if (existsSync(path)) return path;
    if (dirname(d) === d) throw new Error('icon.svg not found');
  }
}

function main() {
  const { values } = parseArgs({ options: { hue: { type: 'string' } } });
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
  const { bg, fg } = colors(hue);
  console.log(`hue ${hue}: background ${bg}, stroke ${fg}`);
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
