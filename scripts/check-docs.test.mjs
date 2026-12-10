// node --test scripts/check-docs.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDocs, exitCode, formatReport, headings, htmlAnchors, links, selectFiles, slugify } from './check-docs.mjs';

/** Checks an in-memory repository ({ relative path: content }). */
function repo(files) {
  const dirs = new Set();
  for (const p of Object.keys(files)) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  return checkDocs({
    files: Object.keys(files).filter((p) => p.endsWith('.md')),
    readFile: (rel) => files[rel],
    exists: (rel) => rel in files || dirs.has(rel),
    isDir: (rel) => dirs.has(rel),
  });
}

test('slug: matches the anchors GitHub generates', () => {
  assert.equal(slugify('5分で動かす'), '5分で動かす');
  assert.equal(slugify('main.js の書き方'), 'mainjs-の書き方');
  assert.equal(slugify('配布・更新・削除と、デバイスごとのオンオフ'), '配布更新削除とデバイスごとのオンオフ');
  assert.equal(slugify('通話の拡張 API（disnans.call、v8）'), '通話の拡張-apidisnanscallv8');
  assert.equal(slugify('ホスト API'), 'ホスト-api');
  assert.equal(slugify('TypeScript で書く'), 'typescript-で書く');
});

test('slug: each space becomes one `-`, underscores stay', () => {
  assert.equal(slugify('a - b'), 'a---b');
  assert.equal(slugify('foo_bar'), 'foo_bar');
  assert.equal(slugify('1. 開発用フォルダを決める'), '1-開発用フォルダを決める');
});

test('slug: a space left after removing a symbol stays (emoji headings start with -)', () => {
  // Circled digits are letters and stay; symbols are removed
  assert.equal(slugify('④ 段階的な計画'), '④-段階的な計画');
  assert.equal(slugify('🚀 はじめに'), '-はじめに');
});

test('headings: duplicate slugs get -1, -2; code blocks are skipped', () => {
  const text = ['# 注意点', '```', '# 注意点', '```', '## 注意点', '### `code` と [リンク](x.md)'].join('\n');
  const hs = headings(text);
  assert.deepEqual(
    hs.map((h) => h.slug),
    ['注意点', '注意点-1', 'code-と-リンク'],
  );
  assert.equal(hs[2].text, 'code と リンク');
});

test('links: ignores pseudo-links in code, picks up image links', () => {
  const text = ['[a](one.md)', '`[b](two.md)`', '```', '[c](three.md)', '```', '![img](pic.png)', '[d](four.md#x)'].join('\n');
  assert.deepEqual(
    links(text).map((l) => [l.line, l.target]),
    [
      [1, 'one.md'],
      [6, 'pic.png'],
      [7, 'four.md#x'],
    ],
  );
});

test('check: a link to a missing file is an error, with its line', () => {
  const r = repo({ 'docs/a.md': 'x\n[t](missing.md)\n' });
  assert.deepEqual(r.errors, [{ file: 'docs/a.md', line: 2, message: 'link target does not exist: missing.md' }]);
  assert.equal(exitCode(r), 1);
});

test('check: a missing anchor is an error; existing ones pass (relative, same file, Japanese)', () => {
  const r = repo({
    'docs/a.md': '# 開始\n[ok](b.md#配布-と-更新)\n[self](#開始)\n[bad](b.md#なし)\n[self-bad](#無い)\n',
    'docs/b.md': '## 配布 と 更新\n',
  });
  assert.deepEqual(
    r.errors.map((e) => [e.line, e.message]),
    [
      [4, 'link target has no such heading: #なし (docs/b.md)'],
      [5, 'link target has no such heading: #無い (docs/a.md)'],
    ],
  );
});

test('htmlAnchors: id and name of HTML tags, not in code', () => {
  const text = ['<a id="forget_last"></a>`forget_last`: ...', "<span name='x'>y</span>", '`<a id="inline">`', '```', '<a id="fenced"></a>', '```'].join('\n');
  assert.deepEqual(
    htmlAnchors(text).map((a) => [a.line, a.id]),
    [
      [1, 'forget_last'],
      [2, 'x'],
    ],
  );
});

test('check: an HTML anchor counts as a link target', () => {
  const r = repo({
    'docs/a.md': '[x](b.md#forget_last)\n[y](b.md#nothing)\n',
    'docs/b.md': '## 操作\n<a id="forget_last"></a>`forget_last`: ...\n',
  });
  assert.deepEqual(
    r.errors.map((e) => e.line),
    [2],
  );
});

test('check: the -1 slug of a duplicate heading counts as a heading', () => {
  const r = repo({
    'docs/a.md': '[x](b.md#注意点-1)\n',
    'docs/b.md': '## 注意点\n## 注意点\n',
  });
  assert.equal(r.errors.length, 0);
});

test('check: a link to a directory passes; a link outside the repository is an error', () => {
  const r = repo({
    'docs/a.md': '[dir](sub/)\n[out](../../x.md)\n',
    'docs/sub/readme.md': '# hi\n',
  });
  assert.deepEqual(
    r.errors.map((e) => e.message),
    ['link points outside the repository: ../../x.md'],
  );
});

test('check: external links are not checked', () => {
  const r = repo({ 'docs/a.md': '[w](https://example.com/x#y) [m](mailto:a@b) [p](//host/x)\n' });
  assert.equal(r.errors.length, 0);
});

test('check: docs/ files missing from docs/README.md are warnings, not errors', () => {
  const r = repo({
    'docs/README.md': '- [A](a.md)\n',
    'docs/a.md': '# a\n',
    'docs/b.md': '# b\n',
    'docs/sub/c.md': '# c\n',
    'README.md': '# root\n',
  });
  assert.deepEqual(
    r.warnings.map((w) => w.file),
    ['docs/b.md', 'docs/sub/c.md'],
  );
  assert.equal(r.errors.length, 0);
  assert.equal(exitCode(r), 0);
});

test('check: without docs/README.md the index check is skipped', () => {
  const r = repo({ 'docs/a.md': '# a\n', 'docs/b.md': '# b\n' });
  assert.equal(r.warnings.filter((w) => w.message.includes('not listed')).length, 0);
});

test('exit code: 1 with errors, 0 with only warnings; report is "file:line:"', () => {
  const r = repo({
    'docs/a.md': '[t](nope.md)\n',
    'docs/b.md': '# b\n',
    'docs/README.md': '- [A](a.md)\n',
  });
  assert.equal(exitCode(r), 1);
  const text = formatReport(r);
  assert.match(text, /^docs\/a\.md:1: link target does not exist: nope\.md$/m);
  assert.match(text, /^docs\/b\.md:1: warning: not listed in docs\/README\.md$/m);
  assert.match(text, /1 errors, 1 warnings/);
});

test('selection: generated reference.md and node_modules are skipped', () => {
  assert.deepEqual(
    selectFiles([
      'docs/a.md',
      'app/src-tauri/plugins/x/autogenerated/reference.md',
      'app/node_modules/pkg/README.md',
      'src/main.rs',
      'notes/autogenerated/other.md',
    ]),
    ['docs/a.md', 'notes/autogenerated/other.md'],
  );
});
