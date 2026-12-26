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

test('noun: a verb stem used as a noun, expanded to a re: entry', () => {
  const [entry] = parseList('word\tnoun:(?<!お)選び\t選択\n');
  assert.equal(entry.label, 'noun:(?<!お)選び');
  assert.match(entry.bad, /^re:\(\?<!お\)選び\(\?=/);
  assert.match(formatReport(search({ 'a.ts': '// 選びを外す\n' }, 'word\tnoun:選び\t選択\n')), /^"noun:選び" -> "選択" \(word\)$/m);
  assert.throws(() => parseList('word\tnoun:(?<!お)\tx\n'), /typos\.tsv:1: invalid pattern: noun: needs a word/);
  assert.throws(() => parseList('word\tnoun:(選び\tx\n'), /invalid pattern/);
});

/** The literal word of an entry: 直し for noun:(?<!…)直し, 送り元 for re:(?<!…)送り元, 待ち for alone:待ち */
const wordOf = (e) => (e.label ?? e.bad).replace(/\(\?<?[!=](?:[^()]|\([^()]*\))*\)/g, '').replace(/^(noun|alone|re):/, '');

/** Whether the shared `word` rules for `words` (a word or a list of them) find the line `text` of a document */
function sharedFinds(words, text) {
  const all = parseList(readFileSync(new URL('./typos.tsv', import.meta.url), 'utf8')).filter((e) => e.kind === 'word');
  const list = [words].flat().flatMap((w) => {
    const entries = all.filter((e) => wordOf(e) === w);
    assert.ok(entries.length > 0, w);
    return entries;
  });
  return findTypos({ files: ['README.md'], readFile: () => text, list }).length > 0;
}

function assertFinds(words, { yes, no }) {
  for (const s of yes) assert.ok(sharedFinds(words, s), `${words}: not found in ${s}`);
  for (const s of no) assert.ok(!sharedFinds(words, s), `${words}: found in ${s}`);
}

test('the shared list: 直し as a noun is found; the verb forms and the compounds are not', () => {
  assertFinds(['直し', '手直し'], {
    yes: [
      '追加と直し。', '（直し）', '[直し](x.md)', '直しなので', '直しごとに', '直し時に', '小さい直し\'',
      '直しを入れる', '直しを入れました', '直しが要る', '直しがいる', '直しの差分', '手直し', '手直しする', 'この直し',
      'レビューの直し。', 'レビューの直し', '小さい直し 3 件', '大きな直し。', '残る直し、', '同じ直しを当てる',
      '直しは別の PR で', '直しも含めた', '直しに時間がかかる', '直しになります', '直しと試験を足した', '直しで壊れた',
      '直し漏れ', '直し忘れ', '直し残し', '直し案', '直し済み', '直し中です', '直し前の画面', '直し後の確認', '直し待ち', '直し不要',
      '直し: パス', '## 直し', '- 直し', '| 直し |', '**直し**: x', '// 直し（task_1）', ' * 直し', '# 検査の追加と直し',
      '追加と直し（task_1）', '直し・試験', 'バグ直し', 'テスト直し。', '少し直しが必要', 'かなり直しが要る', 'それぞれ直しを入れる',
      '今回の直しで入った', '直しします', 'PR の直し 1〜3', '画面の文言直し', '誤字直し。', '## 文言直し（task_1）',
    ],
    no: [
      // verb forms, 直し、 after an object included
      '直して', '直した', '直しました', '直します', '直しません', '直してください', '直したら', '直したい', 'パスを直し、', '値を直し。',
      'A を B に直し、送る', '前回直し、次回確認', 'ちゃんと直し、試験を足す', '直しにくい', '直しやすい', '直しがちな', '直しがたい',
      '直しとく', '直しといて', '直しときます', '直しに行く', '直しに来た', '直しにかかる', '直しながら', '直しつつ', '直しすぎ', '直しそう',
      '直し始める', '直しはじめた', '直し終えた', '直し切れない', '直し合う', '直し忘れても', '直し残した', '直しだした', '直しもしない',
      // compounds
      'やり直しを入れる', '見直しの結果', '書き直しは', '作り直しを', '読み直しが', '起動し直しの', 'つなぎ直しは', '入れ直しに', '開き直しを',
      '選び直しは', '送り直しを', '立て直しを', '出直しに', '言い直しを', '使い直しは', '考え直しが', '組み直しの', '呼び直しを', '持ち直しは',
      '付け直しを', '決め直しの', '混ぜ直しを', '閉じ直しの',
      '## 見直し', '## 見直し（task_1）', '設計の見直し', '内容を出直し。', '今回直し、次は確認', '全部直し（3f91e4f）、push した', '値を直し中身を確認',
      // 直し方, a mention of the word, other words with 直
      '直し方', '直し方の案', '直し方: x', '「直し」という語', '素直に', '正直しんどい', '垂直しか', '仲直り', '直接', '直後', '直書き',
    ],
  });
});

test('the shared list: 選び and 撮り as nouns are found; the verbs, お選び and compounds are not', () => {
  assertFinds('選び', {
    yes: ['選びを外す', '選びに足す', '選びの操作', '選びは保つ', '選びが変わる', '項目の選び。', '選び中', 'この選び', '選び・切り取り', 'アプリ選びの画面'],
    no: ['選ぶ', 'から選び、', 'を選びます', '選びました', 'お選びください', 'お選びになる', '選び方', '選び直し', '選び出し', '選び取る', '選びとる', '選びながら', '選びやすい', '選びに行く', '「選び」は'],
  });
  assertFinds('撮り', {
    yes: ['撮りの要求', '撮りを止めない', '撮りが始まる', '撮り中', '画面の撮り。', '撮りのスレッド'],
    no: ['撮ります', '撮り直し', '撮り直す', '撮り始める', '撮り方の設定', '撮りながら', '自撮りの画像', '隠し撮りは', '1 枚のみ撮り、', '撮っています', '撮影'],
  });
});

test('the shared list: 見張り・使い回し・落とし先・決め打ち', () => {
  assertFinds('見張り', {
    yes: ['見張りを止める', '出力の見張り。', '1 回分の見張り', '見張り役', '見張りが気づく', '受信の見張り（idle）'],
    no: ['見張ります', '見張り続ける', '見張りながら', '見張っている', '状態を見張り、', '監視'],
  });
  assertFinds('使い回し', {
    yes: ['接続の使い回し）', '（認証・使い回し）。', '使い回しを避ける', 'パスワードの使い回し'],
    no: ['使い回して', '接続を使い回し、', '使い回します', '使い回す', '再利用'],
  });
  assertFinds('落とし先', { yes: ['落とし先の近く'], no: ['落とす前に', '落としどころ', 'ドロップ先'] });
  assertFinds('決め打ち', { yes: ['US 配列決め打ち', '決め打ちしない'], no: ['決める', '決め手'] });
});

test('the shared list: the 〜直し compounds are found as nouns; their verb forms are not', () => {
  assertFinds('読み直し', {
    yes: ['読み直しが必要', '設定の読み直し。', '読み直しの間引き', 'ファイルの読み直しなし', '読み直し中', '（読み直し）', '保存と読み直し。'],
    no: ['読み直して', '読み直した', '読み直します', '一覧を読み直し、反映する', '読み直しても', '読み直したら', '登録も読み直しもしない', '再読み込み'],
  });
  assertFinds('作り直し', {
    yes: ['作り直しになる', '作り直し中', '強制の作り直し）', '画面の作り直し'],
    no: ['作り直して', '作り直します', '超えたら作り直し、削除する', '作り直した', '作り直すとき', '作り直してはいけない'],
  });
  assertFinds('送り直し', { yes: ['送り直しを防ぐ', '方針の送り直しの依頼'], no: ['送り直していない', 'あとで送り直す', '送り直します'] });
  assertFinds(['つなぎ直し', '繋ぎ直し'], {
    yes: ['つなぎ直しのたびに', 'つなぎ直し・回線の切り替え', '繋ぎ直しが必要'],
    no: ['つなぎ直して', 'つなぎ直したら', '切れたらつなぎ直し、やり直す', 'つなぎ直します'],
  });
  assertFinds('選び直し', {
    yes: ['画面の選び直しは', '選び直しではない'],
    no: ['選び直して', '選び直したあと', '選び直していれば', 'お選び直しください', '選び直す'],
  });
  assertFinds('撮り直し', { yes: ['撮り直しと、', '撮り直しを求める'], no: ['撮り直したりはしない', '撮り直して', '撮り直す'] });
  assertFinds('入れ直し', {
    yes: ['入れ直しは不要', '入れ直しになる', '自動更新できない（入れ直し）', '手動の入れ直し'],
    no: ['入れ直してください', '入れ直してもらう', '入れ直したもの', 'dpkg -i で入れ直します'],
  });
  assertFinds('直し方', {
    yes: ['直し方の案', '原因と直し方を出す', '直し方: x', '## 直し方', 'はみ出すときの直し方）'],
    no: ['書き直し方', '見直し方', 'やり直し方', '直し方針', '直して'],
  });
});

test('the shared list: 開き直す is found in every form, the verb ones included', () => {
  assertFinds(['開き直', '開きなお'], {
    yes: [
      '開き直す', '開き直して', '開き直した', '開き直します', '削除して開き直し、その後', '開き直さない', '開き直せる', '開き直そう', '開き直れば',
      '開き直る', '開き直った', '開き直しを待ちません', 'タブの開き直し。', '開きなおす', '開きなおして', '開きなおしのたび',
    ],
    no: ['ファイルを開き直接編集する', '開き直後に閉じる', '開き直ちに実行', '開き、なおかつ保存', 'もう一度開く', '再起動', '再表示', '開いて直す'],
  });
});

test('the shared list: sending, matching and 写し are found as nouns; other words with them are not', () => {
  assertFinds('送り元', { yes: ['送り元の IP', '送り元を確認する'], no: ['見送り元', '送信元', '送り、元に戻す'] });
  assertFinds('送り先', { yes: ['送り先を指定', '進捗の送り先。'], no: ['見送り先', '早送り先', '申し送り先', '送信先'] });
  assertFinds('送り主', { yes: ['送り主のアイコン'], no: ['送信者'] });
  assertFinds('送り手', { yes: ['送り手ごとに', '中継（送り手）'], no: ['送り手順', '早送り手段', '送信側', '見送り手当'] });
  assertFinds('突き合わせ', {
    yes: [
      '添付の突き合わせ。', '突き合わせに失敗した', '突き合わせ待ち', '突き合わせキュー', '突き合わせ用のキュー', '突き合わせ処理',
      '## 突き合わせ',
    ],
    no: [
      '実装と突き合わせる', '突き合わせて', '突き合わせない', '突き合わせます', '二つを突き合わせ、差分を出す', '突き合わせた結果', '突き合わせれば',
    ],
  });
  assertFinds('写し', {
    yes: [
      '写しを捨てる', '設定の写し（起動を速くする）', '写しが古い', 'WebView が持つ写し（以前の版）', '画面に出さない写し（resize）', '前の行の写し。',
      '写し先を選ぶ', 'works の hooks の写し）。',
    ],
    no: [
      '写して', '写してから', '写し出す', '写し出した画面', '写し終えてから', '写し取る', '写真を撮る', '書き写し', '生き写しだ', '丸写しを避ける', '描写しか', '複写し。',
      '写し方', '写しながら', '写します',
    ],
  });
});

test('the shared list: 待ち only on its own; 答え and 決まり as nouns', () => {
  assertFinds('待ち', {
    yes: [
      '3 秒の待ちで判定する', '待ちを入れる', '（待ちが残らない）', '要求を待ちにする', '待ち・予約・撮り中', '閉じる待ちの上限', '使う待ちの単位', 'メニューの待ちが動く',
      '確保も待ちも起こさない', '固定の待ちなし', '## 待ち', '| 待ち |', '**待ち**: x', '// 待ちを捨てる',
    ],
    no: [
      // compounds
      '順番待ち', '送信待ち', '確認待ち', 'ロック待ち', '書込み待ち', 'GPU待ち', 'GPU 待ち', '5 秒待ち', '突き合わせ待ち', '**確認**待ち',
      '待ち時間', '待機時間', '待ち受け', '待ち行列',
      // the verb 待つ
      '完了を待ち、', '完了を待ちます', '少し待ちます', 'お待ちください', '待ち続ける', '待ちすぎたら', 'ブロッキング待ちして', '応答を待ちながら', 'ここで待ち、',
      '完了を待ちに行く', '待ちに待った',
      // a mention of the word
      '「待ち」という語',
    ],
  });
  assertFinds('答え', {
    yes: ['答えを返す', '答えが無い', '利用者の答え。', '「直す」の答えを決める', '答えのうち', '| 答え |', 'サーバーの答え（x）'],
    no: ['答える', '答えて', '答えない', '答えた', '要求に答え、', 'お答えします', '口答えする', '受け答えの', '答え合わせ', '答え方', '答え続ける', '答えきれない', 'すぐ答え、'],
  });
  assertFinds('決まり', {
    yes: [
      '名前の決まり', '決まりに合わない', '## 決まり', '決まりごと', '手順と決まり', '見え方と決まり。', '入れる・外す決まり。', 'Android の決まりなので', '`put` の決まりどおり',
      '[決まり](docs/a.md)', '決まり: 元の場所', '欄の場所。決まり（保存）',
    ],
    no: [
      '値が決まり、', '自動で決まります', '決まりました', '決まらない', '決まって', '決まった言い回し', '値の決まり方', '決まり文句', 'お決まりの', '本決まりになる',
      '順に決まり、設定の一覧', '一つに決まりません',
    ],
  });
});

test('alone: a word on its own, expanded to a re: entry', () => {
  const [entry] = parseList('word\talone:待ち\t待機\n');
  assert.equal(entry.label, 'alone:待ち');
  assert.match(entry.bad, /^re:/);
  assert.match(formatReport(search({ 'a.ts': '// 待ちを入れる\n' }, 'word\talone:待ち\t待機\n')), /^"alone:待ち" -> "待機" \(word\)$/m);
});

test('the shared list: nouns in docs, comments and strings; the ui rules still check the screen text', () => {
  const list = parseList(readFileSync(new URL('./typos.tsv', import.meta.url), 'utf8'));
  const files = {
    'src/a.ts': "// レビューの直し\nconst a = '直しの差分';\nconst b = '直せません'; // 直した\n",
    'README.md': '直しが要る\n',
    'src/a.test.ts': "const a = '直しの差分';\n",
  };
  const hits = findTypos({ files: Object.keys(files), readFile: (f) => files[f], list })
    .map((r) => [r.entry.kind, r.hits.map((h) => `${h.file}:${h.line}`)]);
  assert.deepEqual(hits, [
    ['word', ['src/a.ts:1', 'src/a.ts:2', 'README.md:1']],
    ['ui', ['src/a.ts:2', 'src/a.ts:3']],
  ]);
});
