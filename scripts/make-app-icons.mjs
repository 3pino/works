#!/usr/bin/env node
// アプリのアイコン一式を、Lucide の 24x24 の線画（icon.svg）と色相（hue）から作る。
//
//   node make-app-icons.mjs --hue 144 [--icon icon.svg] [--out src-tauri/icons] [--favicon public/icon.svg | --no-favicon]
//
// 色は、画面と同じ @3pino/design-system の色（ダークの surface と accent）を、色相 hue で出したもの。
// 出力（--out）: app-icon・app-icon-fg・app-icon-bg・app-icon-monochrome の .svg と .png、icon-manifest.json
//   このあと `npx tauri icon <out>/icon-manifest.json` で、各 OS 向けのアイコンにする。
// ファビコン（背景なしの小さな線画。ブラウザのタブ・ウィンドウ用）も、既定で public/icon.svg に書く。置き場は --favicon、要らないときは --no-favicon。
// 必要なもの: inkscape（SVG を PNG にする）
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** oklch(L C h) を #rrggbb にする（sRGB の範囲に収める） */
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

/** design-system の tokens.css のダーク: --surface = oklch(0.21 0.015 hue)、--accent = oklch(0.74 0.13 hue) */
export function colors(hue) {
  return {
    bg: oklchToHex(0.21, 0.015, hue),
    fg: oklchToHex(0.74, 0.13, hue),
    // 明るい・暗いどちらの地でも見える中間の明るさ
    favicon: oklchToHex(0.6, 0.13, hue),
  };
}

/** icon.svg の線画の中身（<svg> の中の要素） */
export function innerOf(source) {
  return source.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').trim();
}

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">\n${body}\n</svg>\n`;

/** 1024 の画面に、24 の線画を offset・scale で置く */
function art(inner, offset, scale, color) {
  return `  <g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n    ${inner.replace(/\n\s*/g, '\n    ')}\n  </g>`;
}

/** 作る SVG（名前 → 中身）と、icon-manifest.json */
export function build(inner, hue) {
  const { bg, fg } = colors(hue);
  const files = {
    // 角丸の正方形（デスクトップ・iOS 風の通常のアイコン）
    'app-icon': svg(`  <rect width="1024" height="1024" rx="224" fill="${bg}"/>\n${art(inner, 192, 640 / 24, fg)}`),
    // Android の適応型アイコン（前景は中央の 66% に収める）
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

function main() {
  const { values } = parseArgs({
    options: {
      hue: { type: 'string' },
      icon: { type: 'string', default: 'icon.svg' },
      out: { type: 'string', default: 'src-tauri/icons' },
      favicon: { type: 'string', default: 'public/icon.svg' },
      'no-favicon': { type: 'boolean', default: false },
    },
  });
  const hue = Number(values.hue);
  if (values.hue === undefined || !Number.isFinite(hue) || hue < 0 || hue >= 360) {
    console.error('--hue 0〜359 を指定してください（画面の --hue と同じ値）');
    process.exit(1);
  }
  const inner = innerOf(readFileSync(resolve(values.icon), 'utf8'));
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });

  const { files, manifest } = build(inner, hue);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(out, `${name}.svg`), body);
    execFileSync('inkscape', [join(out, `${name}.svg`), '-o', join(out, `${name}.png`), '-w', '1024', '-h', '1024'], { stdio: 'ignore' });
  }
  writeFileSync(join(out, 'icon-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  if (!values['no-favicon']) {
    const path = resolve(values.favicon);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, faviconSvg(inner, hue));
  }
  const { bg, fg } = colors(hue);
  console.log(`hue ${hue}: 背景 ${bg}、線 ${fg} → ${out}\n次: npx tauri icon ${join(values.out, 'icon-manifest.json')}`);
}

// npx・npm の bin はシンボリックリンクなので、実体のパスで比べる
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
