// node --test scripts/check-typos.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findTypos, formatReport, isRegularFile, isUserDoc, isWordFile, mergeLists, parseList } from './check-typos.mjs';

// Build the sample typo dynamically so running check-typos on this repository does not flag this test file.
const SAMPLE_TYPO = '猛' + '予';

const search = (files, listText) =>
  findTypos({ files: Object.keys(files), readFile: (rel) => files[rel], list: parseList(listText) });

test('parseList: skips comments and blank lines; rejects an unknown kind', () => {
  assert.deepEqual(parseList('# c\n\ntypo\ta\tb\nword\tc\td\n'), [
    { kind: 'typo', bad: 'a', good: 'b' },
    { kind: 'word', bad: 'c', good: 'd' },
  ]);
  assert.throws(() => parseList('oops\ta\tb\n'), /unknown kind: oops/);
  assert.throws(() => parseList('typo\n'), /missing the word/);
});

test('mergeLists: the same kind and word appears once', () => {
  const merged = mergeLists(parseList('typo\ta\tb\nword\tc\td\n'), parseList('typo\ta\tx\nword\ta\ty\n'));
  assert.deepEqual(merged.map((e) => `${e.kind}:${e.bad}`), ['typo:a', 'word:c', 'word:a']);
});

test('the shared list parses', () => {
  const list = parseList(readFileSync(new URL('./typos.tsv', import.meta.url), 'utf8'));
  assert.ok(list.length > 0);
});

test('isWordFile: code files only, not tests or generated code', () => {
  assert.ok(isWordFile('app/src/App.svelte'));
  assert.ok(isWordFile('crates/server/src/main.rs'));
  assert.ok(isWordFile('plugins/x/android/src/main/java/A.kt'));
  assert.ok(!isWordFile('docs/a.md'));
  assert.ok(!isWordFile('app/src/lib/a.test.ts'));
  assert.ok(!isWordFile('crates/server/tests/api.rs'));
  assert.ok(!isWordFile('plugins/x/android/src/test/java/ATest.kt'));
  assert.ok(!isWordFile('src-tauri/gen/android/Main.kt'));
});

test('isUserDoc: the root README.md and user docs, not developer notes', () => {
  assert.ok(isUserDoc('README.md'));
  assert.ok(isUserDoc('docs/themes.md'));
  assert.ok(isUserDoc('docs/plugins/basics.md'));
  assert.ok(!isUserDoc('crates/server/README.md'));
  assert.ok(!isUserDoc('docs/design.md'));
  assert.ok(!isUserDoc('docs/design/overview.md'));
  assert.ok(!isUserDoc('docs/proposals/ideas.md'));
  assert.ok(!isUserDoc('docs/development.md'));
  assert.ok(!isUserDoc('docs/release.md'));
  assert.ok(!isUserDoc('AGENTS.md'));
});

test('re: pattern: finds the short spelling but not the long one', () => {
  const list = 'word\tre:サーバ(?!ー)\tサーバー\nword\tフォルダー\tフォルダ\n';
  const r = search({ 'a.ts': 'サーバー\nサーバ\nフォルダ\nフォルダー\n' }, list);
  assert.deepEqual(
    r.map((x) => [x.entry.bad, x.hits.map((h) => h.line)]),
    [
      ['re:サーバ(?!ー)', [2]],
      ['フォルダー', [4]],
    ],
  );
  assert.throws(() => parseList('word\tre:(\tx\n'), /invalid pattern/);
});

test('the shared list: both spellings, each side', () => {
  const list = parseList(readFileSync(new URL('./typos.tsv', import.meta.url), 'utf8'));
  const found = (text) => findTypos({ files: ['a.ts'], readFile: () => text, list }).map((x) => x.entry.good);
  assert.deepEqual(found('サーバー ユーザー ドライバー インストーラー アンインストーラー ユーザビリティ フォルダ ブラウザ'), []);
  assert.deepEqual(
    found('サーバ ユーザ ドライバ インストーラ アンインストーラ'),
    ['サーバー', 'ユーザー', 'ドライバー', 'インストーラー', 'アンインストーラー'],
  );
  assert.deepEqual(found('フォルダー ブラウザー'), ['フォルダ', 'ブラウザ']);
});

test('the shared list: spoken wording (確かめ) and 口 for an interface are found; real words with 口 are not', () => {
  const list = parseList(readFileSync(new URL('./typos.tsv', import.meta.url), 'utf8'));
  const hit = (text) => findTypos({ files: ['a.ts'], readFile: () => text, list }).length;
  assert.equal(hit('確かめる'), 1);
  assert.equal(hit('確認する'), 0);
  // a metaphor: an entrance, a receiving side, a window, a hook
  for (const bad of ['入口', '入り口', '受け口', '窓口', '差し込み口', '同期の口へ', '口が無い', 'この口だけ', 'この口。']) {
    assert.ok(hit(bad) >= 1, bad);
  }
  // real words
  for (const ok of ['人口は増える', '口座を作る', '蛇口', '受話口から', '傷口に', '口調', '口コミ']) {
    assert.equal(hit(ok), 0, ok);
  }
});

test('word: checked in user docs', () => {
  const files = { 'README.md': '* 端末で開く\n', 'docs/design.md': '端末\n', 'docs/guide.md': '端末\n' };
  const r = search(files, 'word\t端末\tデバイス\n');
  assert.deepEqual(
    r[0].hits.map((h) => [h.file, h.line]),
    [
      ['README.md', 1],
      ['docs/guide.md', 1],
    ],
  );
});

test('a line with check-typos:ignore is skipped', () => {
  const files = { 'README.md': '端末 <!-- check-typos:ignore -->\n端末\n' };
  const r = search(files, 'word\t端末\tデバイス\n');
  assert.deepEqual(r[0].hits.map((h) => h.line), [2]);
});

test('typo: found in every text file, with its line', () => {
  const list = `typo\t${SAMPLE_TYPO}\t猶予\n`;
  const r = search({ 'docs/a.md': `ok\n${SAMPLE_TYPO}があります\n`, 'src/a.rs': `${SAMPLE_TYPO}\n` }, list);
  assert.equal(r.length, 1);
  assert.deepEqual(
    r[0].hits.map((h) => [h.file, h.line]),
    [
      ['docs/a.md', 2],
      ['src/a.rs', 1],
    ],
  );
});

test('typo: the list itself is not searched; binary files (null) are skipped', () => {
  const list = `typo\t${SAMPLE_TYPO}\t猶予\n`;
  const files = { 'scripts/typos.tsv': list, 'img.png': null, 'a.md': 'fine\n' };
  assert.deepEqual(search(files, list), []);
});

test('word: in code files, comments included, not in tests', () => {
  const files = {
    'app/src/A.svelte': '<p>端末</p>\n',
    'app/src/b.ts': '// 端末 in a comment\n/* 端末 */\n * 端末\nconst s = "端末";\n',
    'app/src/b.test.ts': 'const s = "端末";\n',
    'AGENTS.md': '端末\n',
  };
  const r = search(files, 'word\t端末\tデバイス\n');
  assert.deepEqual(
    r[0].hits.map((h) => [h.file, h.line]),
    [
      ['app/src/A.svelte', 1],
      ['app/src/b.ts', 1],
      ['app/src/b.ts', 2],
      ['app/src/b.ts', 3],
      ['app/src/b.ts', 4],
    ],
  );
});

test('report: lists each word with file:line, or says nothing was found', () => {
  assert.equal(formatReport([]), 'No typos or wording violations.');
  const text = formatReport(search({ 'a.md': `${SAMPLE_TYPO}\n` }, `typo\t${SAMPLE_TYPO}\t猶予\n`));
  assert.match(text, new RegExp(`^"${SAMPLE_TYPO}" -> "猶予" \\(typo\\)$`, 'm'));
  assert.match(text, new RegExp(`^ {2}a\\.md:1: ${SAMPLE_TYPO}$`, 'm'));
});

test('isRegularFile: skips directories (e.g. git submodules) and missing paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-typos-'));
  try {
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'file.txt'), 'ok');
    assert.equal(isRegularFile(join(dir, 'file.txt')), true);
    assert.equal(isRegularFile(join(dir, 'sub')), false);
    assert.equal(isRegularFile(join(dir, 'missing')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ui: the strings and markup are searched, not comments or identifiers', () => {
  const stop = '止め' + 'る';
  const list = `ui\t${stop}\t停止\n`;
  const files = {
    'src/a.ts': `// ${stop}\nconst a = '${stop}';\n/* ${stop} */\nconst url = "https://x"; // ${stop}\n`,
    'src/b.rs': `fn x_${stop}() { let s = "${stop}"; }\n/// ${stop}\nlet r = r#"// ${stop}"#;\n`,
    'src/C.svelte': `<script lang="ts">\n// ${stop}\nconst t = \`${stop}\`;\n</script>\n<!-- ${stop} -->\n<p>${stop}</p>\n<style>/* ${stop} */</style>\n`,
    'res/values/strings.xml': `<!-- ${stop} -->\n<string name="a">${stop}</string>\n`,
    'README.md': `${stop}\n`,
    'src/a.test.ts': `const a = '${stop}';\n`,
  };
  const r = search(files, list);
  assert.deepEqual(
    r[0].hits.map((h) => `${h.file}:${h.line}`),
    ['src/a.ts:2', 'src/b.rs:1', 'src/b.rs:3', 'src/C.svelte:3', 'src/C.svelte:6', 'res/values/strings.xml:2'],
  );
});

test('word: .xml files are searched too, with their comments', () => {
  const word = '端' + '末';
  const r = search({ 'android/src/main/AndroidManifest.xml': `<!-- ${word} -->\n` }, `word\t${word}\tデバイス\n`);
  assert.equal(r[0].hits.length, 1);
});

test('stripComments: a // in a string is not a comment; a Rust lifetime is not a string', async () => {
  const { stripComments } = await import('./check-typos.mjs');
  assert.equal(stripComments('a("x//y") // c', 'c'), 'a("x//y")     ');
  assert.equal(stripComments("fn f<'a>(x: &'a u8) {} // c", 'c'), "fn f<'a>(x: &'a u8) {}     ");
  assert.equal(stripComments('<!-- c -->t', 'markup'), '          t');
});

test('the shared ui rules find the spoken verbs and leave the compounds', () => {
  const list = parseList(readFileSync(new URL('./typos.tsv', import.meta.url), 'utf8')).filter((e) => e.kind === 'ui');
  const found = (s) => search({ 'a.ts': `x = '${s}';\n` }, list.map((e) => `ui\t${e.bad}\t${e.good}`).join('\n')).length > 0;
  for (const s of ['共有を止める', '名前を入れてください', 'サーバーにつながりません', '許可が要ります', 'ルールに入っています', '動いていません']) {
    assert.ok(found(s), s);
  }
  for (const s of ['受け入れる', '突き止める', '気に入って', '入力してください', '停止']) assert.ok(!found(s), s);
});

test('the shared ui rules: short written words are found in each form; other verbs with the same kanji are not', () => {
  const list = parseList(readFileSync(new URL('./typos.tsv', import.meta.url), 'utf8')).filter((e) => e.kind === 'ui');
  const found = (s) => findTypos({ files: ['a.ts'], readFile: () => `x = '${s}';\n`, list }).length > 0;
  const bad = [
    '記録を消す', '消した', '消せません', '画像を選ぶ', '選んでください', '選べません', 'ファイルの中身', 'メニューを出す', '画面に出します',
    '通知を出せません', 'サーバーに届きません', '届かない', '届いた', '操作をやり直してください', '共有を始める', '始めた', '一覧を取れません',
    '一覧を取ります', '取った', '直せません', '問題を直す', '直した内容', '一覧を読み直す', '読み直して',
  ];
  for (const s of bad) assert.ok(found(s), s);
  const ok = [
    '取り消す', '取り消しました', '問題は解消しました', '消去', '消費', '画面が消える', '抽選', '選択', '取り出す', '思い出します',
    '引き出す', '呼び出し', '書き出し', '読み出せません', '見出し', '提出して', '出力', '届け出', 'お届けします', '行き届き',
    '元に戻す・やり直す', 'redo をやり直す', 'やり直す (Ctrl+Y)', '使い始める', '開始します', 'はじめに', '受け取る', '聞き取れません', '読み取り',
    '切り取り', '取り込み', '取り付ける', '取得します', 'やり取り', '乗っ取り', '取りこぼし', '見直す', '手直し', '起動し直す', 'つなぎ直します', '直接', '直後',
  ];
  for (const s of ok) assert.ok(!found(s), s);
});
