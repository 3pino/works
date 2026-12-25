#!/usr/bin/env node
// Finds known typos and wording-rule violations in a git repository (no dependencies).
//
//   check-typos            every tracked file
//   check-typos --staged   the staged files, as staged (for a pre-commit hook: works' hooks/pre-commit)
//
// The words to look for are in two lists (tab separated: kind<TAB>bad<TAB>good; lines starting with # are comments):
// the shared one next to this script, and scripts/typos.tsv of the repository (optional, for the app's own words).
//   typo: searched in every tracked text file except the repository's list.
//   word: searched in code files (WORD_EXTENSIONS), skipping tests and generated code (comments are searched too),
//         and in user-facing docs (see DOC_FILE).
//         Design / proposal / development / release notes are for developers, so they are not checked.
//   ui:   the words of the screens. Searched in code files only (as `word`), but not in their comments: the strings and
//         the markup, what a user can read. Docs are not searched. For words that are fine in a note for developers.
// The word may be a regular expression: write `re:` first (e.g. `re:サーバ(?!ー)` finds サーバ but not サーバー).
// Write `noun:` first for a verb stem used as a noun (`noun:直し`). It is found before a particle or a noun suffix
// (直しを入れる・直し漏れ) and at the end of a phrase, a label or a heading (レビューの直し。・## 直し), but not in the verb
// forms (直して・直した・直し、). Lookbehinds may come before the word to leave compounds out (`noun:(?<!お)選び` leaves
// お選びください out).
// Write `alone:` first for a noun found only on its own (`alone:待ち`: 待ちを入れる・3 秒の待ち), not at the end of a
// compound (確認待ち) and not as a verb (完了を待ち、).
// A line containing `check-typos:ignore` is skipped (e.g. an exact quote of a message from another product;
// in markdown, add it as an HTML comment: <!-- check-typos:ignore -->).
// Exit code: 1 if anything is found, 2 if a list is invalid, 0 otherwise.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIST_PATH = 'scripts/typos.tsv';
export const WORD_EXTENSIONS = ['.svelte', '.ts', '.kt', '.rs', '.xml'];
export const KINDS = ['typo', 'word', 'ui'];
/** test directories / files and generated code (gen/) */
const SKIPPED_FOR_WORDS = /(^|\/)(tests?|__tests__|gen)\/|\.(test|spec)\.[^/]+$|(^|\/)tests?(_\w+)?\.rs$/;
const IGNORE_MARKER = 'check-typos:ignore';
/** `re:<pattern>` in the word column is a regular expression (e.g. `re:サーバ(?!ー)` finds サーバ but not サーバー). */
const REGEX_PREFIX = 're:';
/** `noun:<lookbehinds><word>`: a verb stem used as a noun. parseList turns it into a `re:` entry (see nounPattern). */
const NOUN_PREFIX = 'noun:';
/** `alone:<word>`: a noun on its own. parseList turns it into a `re:` entry (see alonePattern). */
const ALONE_PREFIX = 'alone:';
/** Particles and the copula: what follows a noun and not a verb. Verb forms such as 直しにくい・直しがち・直しとく are left out. */
const PARTICLES = [
  'を', 'が(?!ち|た[いくかけ]|てら|い[がのもは])', 'は(?!じ[まめ]|し[なま])', 'の', 'に(?!く|き|い|行|来|か[かけ](?!わ))',
  'も(?!し[なまてた])', 'や(?!す)', 'と(?![るりれろらっ]|く|き(?!は)|こ[うっ]|い[たてなと]|け)', 'で', 'へ', 'から', 'より', 'まで',
  'だ(?![しすせそさ])', 'なら(?!い)', 'など', 'なの', 'ばかり', 'すら', 'さえ(?!れ)',
];
/** What follows a verb stem used as a noun: a particle, する or a noun suffix */
const AFTER_NOUN = [
  ...PARTICLES,
  // する
  'し(?:か(?![けねぶ])|ま|て|た|な[いか]|よう)', 'する', 'すれ',
  // noun suffixes
  '案', '版', '漏れ(?![るてた])', '忘れ(?![るてたなずま])', '残し(?![てたま])', '先(?!に)', '済', '中(?![身央])', '前', '後', '待ち', '分(?!け)',
  '点', '作業', '内容', '箇所', '量', '方針', '番', '役', '時(?!々)', 'ごと(?!き)', 'どおり', '通り',
  '不要', '必要', '可能', '不可', 'なし', '無し', 'あり', 'コミット', ' ?PR',
  // a label, an item of a list
  '[：:・]',
].join('|');
/** What a noun that ends a phrase can follow (レビューの直し。・小さい直し 3 件) */
const BEFORE_NOUN = 'の|な|る|(?<!ま)た|・|同じ|(?:小さ|大き|細か|軽|重|短|長|古|多|少な|良|よ)い';
const PHRASE_END = '[。、，．！？!?）)」』】\\]（(・/／｜|\'"`\\s0-9０-９]|$|-->|\\*\\*';
/** The start of a line, after a list, heading, comment or table mark */
const LINE_START = '^\\s*(?:(?:[-*+>]|#{1,6}|\\d+\\.|//[/!]?|/\\*{1,2}|<!--)\\s*)?(?:\\*\\*)?|\\|\\s*(?:\\*\\*)?';
const LABEL_END = '\\s*(?:$|[：:（(|｜]|\\*\\*|-->)';
/** The root README.md and docs/, except design / proposals / development / release. */
const DOC_FILE = /^(README\.md|docs\/(?!(design|proposals|development|release)\b).*\.md)$/;

/** The regular expression of a `noun:` entry. The word is the literal text after the lookbehinds. */
function nounPattern(source) {
  const word = /[^()[\]{}|?*+.\\^$<>=!]*$/.exec(source)[0];
  if (!word) throw new Error('noun: needs a word after its lookbehinds');
  return [
    `${source}(?=${AFTER_NOUN})`,
    `(?<=${BEFORE_NOUN})${word}(?=${PHRASE_END})`,
    `(?<=[ァ-ヶーA-Za-z])${word}(?=${PHRASE_END})`,
    // a compound noun (文言直し。); before 、 or （ a kanji is often an adverb of the verb (今回直し、)
    `(?<=[一-龠])${source}(?=[。）)」』】|｜'"\`]|\\s*$)`,
    `(?<=${LINE_START})${word}(?=${LABEL_END})`,
    // the end of a heading (with a parenthesis after it)
    `(?<=^#{1,6}\\s.*)${source}(?=\\s*(?:$|[（(]))`,
    // after と, a verb (持つ写し) or ない, ending the phrase (追加と直し（…）・見え方と決まり。); not before 、 (ちゃんと直し、)
    `(?<=と|[うくぐすつぬぶむ]|ない)${word}(?=\\s*(?:[（(。）)」』】|｜'"\`]|\\*/|-->|$))`,
    // alone in parentheses （入れ直し） or a link text [決まり](…); a sentence that is a label 。決まり（…）
    `(?<=[（(])${word}(?=[）)])`,
    `(?<=\\[)${word}(?=\\])`,
    `(?<=。)${word}(?=\\s*[（(：:])`,
  ].join('|');
}

/**
 * The regular expression of an `alone:` entry: the word as a noun of its own. After kanji, katakana, latin letters or a
 * verb stem it ends a compound (確認待ち・ロック待ち・書込み待ち), and it can be the verb (完了を待ち、・少し待ちます), so what
 * comes before decides what is needed after it.
 */
function alonePattern(word) {
  // a start, a mark, の or a verb / adjective that modifies it: a noun before a particle or at the end of a phrase
  const clear = [
    '^', '[。、，．！？!?（(「『【\\[<:：・/／|｜#=→\'"`]', '(?<=^|[\\s（「『、。・])\\*\\*',
    // a space, but not the one in GPU 待ち
    '(?<![A-Za-z0-9ァ-ヶー一-龠`）)」』】\\]])\\s',
    'の', '[るうくぐすつぬぶむただな]', 'ない', 'しい', '[長短古速遅早軽重大小多少]い', '細かい',
  ].join('|');
  const particles = PARTICLES.join('|');
  const end = '\\s*(?:$|[。，．！？!?）)」』】\\]（(・/／|｜\'"`*]|//|\\*/|-->)';
  // 「待ち」 (a mention of the word) and 待ちに待った are left out
  return `(?!(?<=「)${word}」|${word}に待)(?:${[
    `(?<=${clear})${word}(?=${particles}|不要|なし|無し|あり|${end})`,
    // after another particle it may be the verb (ここで待ち（…）), so only before a particle
    `(?<=は|が|に|で|と|も|へ|や|か|から|まで|より)${word}(?=${particles})`,
    // after を it is the verb, but for 要求を待ちにする
    `(?<=を)${word}(?=に(?!く|き|い|行|来|待|か))`,
    // before 、 it is the verb (完了を待ち、), but for a list and の待ち、
    `(?<=の|[（(「『|｜・:：])${word}(?=、)`,
  ].join('|')})`;
}

/**
 * Parses typos.tsv into [{ kind, bad, good }]. A `noun:` or `alone:` entry comes back as a `re:` one, with `label` (as
 * written). Throws on an unknown kind or an invalid pattern.
 */
export function parseList(text) {
  const entries = [];
  text.split('\n').forEach((line, i) => {
    if (line.trim() === '' || line.startsWith('#')) return;
    const [kind, bad, good = ''] = line.split('\t');
    if (!KINDS.includes(kind)) throw new Error(`${LIST_PATH}:${i + 1}: unknown kind: ${kind}`);
    if (!bad) throw new Error(`${LIST_PATH}:${i + 1}: missing the word to look for`);
    let pattern = bad;
    try {
      if (bad.startsWith(NOUN_PREFIX)) pattern = REGEX_PREFIX + nounPattern(bad.slice(NOUN_PREFIX.length));
      if (bad.startsWith(ALONE_PREFIX)) pattern = REGEX_PREFIX + alonePattern(bad.slice(ALONE_PREFIX.length));
      if (pattern.startsWith(REGEX_PREFIX)) new RegExp(pattern.slice(REGEX_PREFIX.length), 'u');
    } catch (e) {
      throw new Error(`${LIST_PATH}:${i + 1}: invalid pattern: ${e.message}`);
    }
    entries.push(pattern === bad ? { kind, bad, good } : { kind, bad: pattern, good, label: bad });
  });
  return entries;
}

/** Joins lists, dropping an entry whose kind and word already appeared. */
export function mergeLists(...lists) {
  const seen = new Set();
  return lists.flat().filter((e) => {
    const key = `${e.kind}\t${e.bad}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function isWordFile(path) {
  return WORD_EXTENSIONS.some((ext) => path.endsWith(ext)) && !SKIPPED_FOR_WORDS.test(path);
}

export function isUserDoc(path) {
  return DOC_FILE.test(path);
}

/** Regular files only (skips missing paths, git submodules / directories, and broken symlinks). */
export function isRegularFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const blank = (s) => s.replace(/[^\n]/g, ' ');

/**
 * Code with its comments replaced by spaces (line breaks kept, so line numbers stay). Strings are kept, so a `//` in a
 * string (a URL) is not a comment. `lang`: 'c' (TypeScript, JavaScript, Kotlin, Rust: // and /* *\/; Rust and Kotlin
 * char literals and Rust lifetimes are told apart), 'css' (/* *\/ only) or 'markup' (<!-- --> only).
 */
export function stripComments(text, lang, onlyStrings = false) {
  if (lang === 'markup') return text.replace(/<!--[\s\S]*?(-->|$)/g, blank);
  let out = '';
  const code = onlyStrings ? blank : (s) => s;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out += blank(text.slice(i, stop));
      i = stop;
    } else if (lang === 'c' && c === '/' && next === '/') {
      let stop = text.indexOf('\n', i);
      if (stop === -1) stop = n;
      out += blank(text.slice(i, stop));
      i = stop;
    } else if (lang === 'c' && c === 'r' && /^r#*"/.test(text.slice(i, i + 20)) && !/[\w]/.test(text[i - 1] ?? '')) {
      // Rust raw string r"..." / r#"..."#
      const hashes = /^r(#*)"/.exec(text.slice(i))[1];
      const close = `"${hashes}`;
      const end = text.indexOf(close, i + 2 + hashes.length);
      const stop = end === -1 ? n : end + close.length;
      out += text.slice(i, stop);
      i = stop;
    } else if (lang === 'c' && c === '"' && text.startsWith('"""', i)) {
      // Kotlin raw string
      const end = text.indexOf('"""', i + 3);
      const stop = end === -1 ? n : end + 3;
      out += text.slice(i, stop);
      i = stop;
    } else if (c === '"' || c === '`' || (c === "'" && lang === 'css')) {
      const stop = endOfString(text, i, c);
      out += text.slice(i, stop);
      i = stop;
    } else if (c === "'") {
      // A char literal ('a', '\n') in Rust / Kotlin, a string in TypeScript; a Rust lifetime ('a) has no closing quote
      const m = /^'(\\.[^'\n]*|[^'\\\n])'/.exec(text.slice(i, i + 12));
      const stop = m ? i + m[0].length : endOfString(text, i, c);
      out += text.slice(i, stop);
      i = stop;
    } else {
      out += code(c);
      i++;
    }
  }
  return out;
}

/** The end (exclusive) of a string that starts at `start` with `quote`. A line ends a '' or "" string that is not closed. */
function endOfString(text, start, quote) {
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') i += 2;
    else if (c === quote) return i + 1;
    else if (c === '\n' && quote !== '`') return i;
    else i++;
  }
  return text.length;
}

/**
 * Only the string literals of code (everything else, comments and identifiers included, replaced by spaces; line breaks
 * kept). Template literals are kept whole.
 */
export function stringsOnly(text) {
  const kept = stripComments(text, 'c', true);
  return kept;
}

/**
 * The text of a file that a `ui` entry searches (what a user can read; the rest replaced by spaces, line breaks kept):
 * the string literals of code; the markup of a .svelte file (without its comments) and the strings of its script;
 * an .xml file without its comments.
 */
export function uiText(path, text) {
  if (path.endsWith('.svelte')) {
    let out = '';
    let last = 0;
    for (const m of text.matchAll(/(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2>)/g)) {
      out += stripComments(text.slice(last, m.index), 'markup');
      out += blank(m[1]) + (m[2] === 'style' ? blank(m[3]) : stringsOnly(m[3])) + blank(m[4]);
      last = m.index + m[0].length;
    }
    return out + stripComments(text.slice(last), 'markup');
  }
  if (path.endsWith('.xml')) return stripComments(text, 'markup');
  return stringsOnly(text);
}

/**
 * Searches `files` (relative paths). readFile(rel) returns the text, or null for a binary file.
 * Returns [{ entry, hits: [{ file, line, text }] }] for entries that were found.
 */
export function findTypos({ files, readFile, list }) {
  const found = new Map(list.map((entry) => [entry, []]));
  const matchers = new Map(
    list.map((entry) => {
      if (!entry.bad.startsWith(REGEX_PREFIX)) return [entry, (line) => line.includes(entry.bad)];
      const re = new RegExp(entry.bad.slice(REGEX_PREFIX.length), 'u');
      return [entry, (line) => re.test(line)];
    }),
  );
  for (const file of files) {
    if (file === LIST_PATH) continue;
    const text = readFile(file);
    if (text === null) continue;
    const lines = text.split('\n');
    const isCode = isWordFile(file);
    const isDoc = isUserDoc(file);
    let uiLines = null;
    for (const entry of list) {
      if (entry.kind === 'word' && !isCode && !isDoc) continue;
      if (entry.kind === 'ui' && !isCode) continue;
      if (entry.kind === 'ui' && uiLines === null) uiLines = uiText(file, text).split('\n');
      const searched = entry.kind === 'ui' ? uiLines : lines;
      searched.forEach((line, i) => {
        if (!matchers.get(entry)(line) || lines[i].includes(IGNORE_MARKER)) return;
        found.get(entry).push({ file, line: i + 1, text: lines[i].trim().slice(0, 200) });
      });
    }
  }
  return [...found].filter(([, hits]) => hits.length > 0).map(([entry, hits]) => ({ entry, hits }));
}

export function formatReport(results) {
  if (results.length === 0) return 'No typos or wording violations.';
  const lines = [];
  for (const { entry, hits } of results) {
    lines.push(`"${entry.label ?? entry.bad}" -> "${entry.good}" (${entry.kind})`);
    for (const h of hits) lines.push(`  ${h.file}:${h.line}: ${h.text}`);
  }
  return lines.join('\n');
}

function main() {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const repoList = join(root, LIST_PATH);
  let list;
  try {
    list = mergeLists(
      parseList(readFileSync(fileURLToPath(new URL('./typos.tsv', import.meta.url)), 'utf8')),
      existsSync(repoList) ? parseList(readFileSync(repoList, 'utf8')) : [],
    );
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  const staged = process.argv.includes('--staged');
  const files = staged
    ? execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], { cwd: root, encoding: 'utf8' })
        .split('\0')
        .filter(Boolean)
    : execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
        .split('\0')
        .filter((rel) => rel && isRegularFile(join(root, rel)));
  const readFile = (rel) => {
    let buf;
    try {
      buf = staged
        ? execFileSync('git', ['show', `:${rel}`], { cwd: root, maxBuffer: 256 * 1024 * 1024 })
        : readFileSync(join(root, rel));
    } catch {
      return null; // a submodule, or a path that is not a file
    }
    return buf.includes(0) ? null : buf.toString('utf8');
  };
  const results = findTypos({ files, readFile, list });
  console.log(formatReport(results));
  process.exitCode = results.length > 0 ? 1 : 0;
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
