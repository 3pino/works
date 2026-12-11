#!/usr/bin/env node
// Finds known typos and wording-rule violations in a git repository (no dependencies).
//
//   check-typos
//
// The words to look for are in two lists (tab separated: kind<TAB>bad<TAB>good; lines starting with # are comments):
// the shared one next to this script, and scripts/typos.tsv of the repository (optional, for the app's own words).
//   typo: searched in every tracked text file except the repository's list.
//   word: searched in code files (WORD_EXTENSIONS), skipping tests, generated code and comment lines,
//         and in user-facing docs (see DOC_FILE).
//         Code is written in English, so Japanese text left in code is user-facing wording.
//         Design / proposal / development / release notes are for developers, so they are not checked.
// The word may be a regular expression: write `re:` first (e.g. `re:サーバ(?!ー)` finds サーバ but not サーバー).
// A line containing `check-typos:ignore` is skipped (e.g. an exact quote of a message from another product;
// in markdown, add it as an HTML comment: <!-- check-typos:ignore -->).
// Exit code: 1 if anything is found, 2 if a list is invalid, 0 otherwise.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIST_PATH = 'scripts/typos.tsv';
export const WORD_EXTENSIONS = ['.svelte', '.ts', '.kt', '.rs'];
/** test directories / files and generated code (gen/) */
const SKIPPED_FOR_WORDS = /(^|\/)(tests?|__tests__|gen)\/|\.(test|spec)\.[^/]+$/;
const IGNORE_MARKER = 'check-typos:ignore';
/** `re:<pattern>` in the word column is a regular expression (e.g. `re:サーバ(?!ー)` finds サーバ but not サーバー). */
const REGEX_PREFIX = 're:';
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;
/** The root README.md and docs/, except design / proposals / development / release. */
const DOC_FILE = /^(README\.md|docs\/(?!(design|proposals|development|release)\b).*\.md)$/;

/** Parses typos.tsv into [{ kind, bad, good }]. Throws on an unknown kind. */
export function parseList(text) {
  const entries = [];
  text.split('\n').forEach((line, i) => {
    if (line.trim() === '' || line.startsWith('#')) return;
    const [kind, bad, good = ''] = line.split('\t');
    if (kind !== 'typo' && kind !== 'word') throw new Error(`${LIST_PATH}:${i + 1}: unknown kind: ${kind}`);
    if (!bad) throw new Error(`${LIST_PATH}:${i + 1}: missing the word to look for`);
    if (bad.startsWith(REGEX_PREFIX)) {
      try {
        new RegExp(bad.slice(REGEX_PREFIX.length), 'u');
      } catch (e) {
        throw new Error(`${LIST_PATH}:${i + 1}: invalid pattern: ${e.message}`);
      }
    }
    entries.push({ kind, bad, good });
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
    for (const entry of list) {
      const isCode = isWordFile(file);
      if (entry.kind === 'word' && !isCode && !isUserDoc(file)) continue;
      lines.forEach((line, i) => {
        if (!matchers.get(entry)(line) || line.includes(IGNORE_MARKER)) return;
        // In markdown a leading `*` is a list bullet, not a comment
        if (entry.kind === 'word' && isCode && COMMENT_LINE.test(line)) return;
        found.get(entry).push({ file, line: i + 1, text: line.trim().slice(0, 200) });
      });
    }
  }
  return [...found].filter(([, hits]) => hits.length > 0).map(([entry, hits]) => ({ entry, hits }));
}

export function formatReport(results) {
  if (results.length === 0) return 'No typos or wording violations.';
  const lines = [];
  for (const { entry, hits } of results) {
    lines.push(`"${entry.bad}" -> "${entry.good}" (${entry.kind})`);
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
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((rel) => rel && existsSync(join(root, rel)));
  const readFile = (rel) => {
    const buf = readFileSync(join(root, rel));
    return buf.includes(0) ? null : buf.toString('utf8');
  };
  const results = findTypos({ files, readFile, list });
  console.log(formatReport(results));
  process.exitCode = results.length > 0 ? 1 : 0;
}

// npx / npm bins are symlinks, so compare real paths
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
