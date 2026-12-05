// node --test scripts/make-app-icons.test.mjs (no inkscape needed; stops at generating the SVGs and manifest)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build, colors, faviconSvg, innerOf, oklchToHex } from './make-app-icons.mjs';

const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor">
  <path d="M1 1h2" />
</svg>`;

test('colors derive from the hue (offsave background at hue 144)', () => {
  assert.equal(colors(144).bg, '#141a14');
  assert.match(oklchToHex(0.74, 0.13, 30), /^#[0-9a-f]{6}$/);
});

test('extracts only the contents of icon.svg', () => {
  assert.equal(innerOf(icon), '<path d="M1 1h2" />');
});

test('builds four SVGs and the manifest', () => {
  const { files, manifest } = build(innerOf(icon), 144);
  assert.deepEqual(Object.keys(files), ['app-icon', 'app-icon-fg', 'app-icon-bg', 'app-icon-monochrome']);
  assert.ok(files['app-icon'].includes('rx="224"'));
  assert.ok(files['app-icon-fg'].includes(colors(144).fg));
  assert.ok(files['app-icon-monochrome'].includes('#ffffff'));
  assert.ok(!files['app-icon-bg'].includes('<path'));
  assert.equal(manifest.bg_color, colors(144).bg);
  assert.equal(manifest.default, 'app-icon.png');
});

test('favicon has no background and is 24x24', () => {
  const s = faviconSvg(innerOf(icon), 144);
  assert.ok(s.includes('viewBox="0 0 24 24"'));
  assert.ok(!s.includes('<rect'));
});
