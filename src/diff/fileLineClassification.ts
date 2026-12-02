import { changedFileKind, type ChangedFileKind } from './changedFileKind';

export type LineCounts = { additions: number; deletions: number };
export type KindLineCounts = Partial<Record<ChangedFileKind, LineCounts>>;
export type FileLineClassification = { pathKind: ChangedFileKind; byKind: KindLineCounts };

export function classifyFileLines(
  file: LineCounts & { path: string; patch: string | null }
): FileLineClassification {
  const { path, additions, deletions, patch } = file;
  const pathKind = changedFileKind(path);
  const isRustCode = pathKind === 'code' && /\.rs$/i.test(path);
  if (!isRustCode || patch === null || (additions === 0 && deletions === 0)) {
    return { pathKind, byKind: { [pathKind]: { additions, deletions } } };
  }
  const { code, test } = splitRustTestLines(patch, additions, deletions);
  if (!test.additions && !test.deletions) return { pathKind, byKind: { code } };
  if (!code.additions && !code.deletions) return { pathKind, byKind: { test } };
  return { pathKind, byKind: { code, test } };
}

type Lexer = { comments: number; quoteEnd: string | null; raw: boolean };
type Token = { text: string; literal?: boolean };
const lexer = (): Lexer => ({ comments: 0, quoteEnd: null, raw: false });
const RAW_STRING = /^(?:[bc])?r(#*)"/;
const CHAR = /^(?:b)?'(?:\\(?:['"\\nrt0]|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]{1,6}\})|[^'\\\r\n])'/u;
const TOKEN = /(?:r#[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9_]+|#!?\[|\s+|.)/y;

// Keep literals opaque, but retain their text for attribute matching. Comments are whitespace.
function* rustTokens(line: string, state: Lexer): Generator<Token> {
  for (let i = 0; i < line.length; ) {
    if (state.quoteEnd !== null) {
      const start = i;
      if (state.raw) {
        const end = line.indexOf(state.quoteEnd, i);
        i = end < 0 ? line.length : end + state.quoteEnd.length;
        if (end >= 0) state.quoteEnd = null;
      } else {
        while (i < line.length) {
          const c = line[i++];
          if (c === '\\') i++;
          else if (c === '"') {
            state.quoteEnd = null;
            break;
          }
        }
      }
      yield { text: line.slice(start, i), literal: true };
    } else if (line.startsWith('/*', i)) {
      if (state.comments++ === 0) yield { text: ' ' };
      i += 2;
    } else if (state.comments) {
      if (line.startsWith('*/', i)) {
        state.comments--;
        i += 2;
      } else i++;
    } else {
      if (line.startsWith('//', i)) return;
      const c = line[i];
      const boundary = i === 0 || !/[A-Za-z0-9_']/.test(line[i - 1]);
      const raw = boundary && /[rbc]/.test(c) ? RAW_STRING.exec(line.slice(i)) : null;
      const char = c === "'" || (c === 'b' && boundary) ? CHAR.exec(line.slice(i)) : null;
      if (raw || c === '"') {
        state.raw = !!raw;
        state.quoteEnd = raw ? `"${raw[1]}` : '"';
        const opener = raw?.[0] ?? c;
        i += opener.length;
        yield { text: opener, literal: true };
      } else if (char) {
        i += char[0].length;
        yield { text: char[0], literal: true };
      } else {
        TOKEN.lastIndex = i;
        const text = TOKEN.exec(line)![0];
        i += text.length;
        yield { text };
      }
    }
  }
}

function isTestCfgExpr(expr: string): boolean {
  expr = expr.trim();
  if (expr === 'test') return true;
  const all = /^all\s*\(([\s\S]*)\)$/.exec(expr);
  if (!all) return false;
  let arg = '';
  let depth = 0;
  for (const { text, literal } of rustTokens(all[1], lexer())) {
    if (!literal && text === ',' && depth === 0) {
      if (isTestCfgExpr(arg)) return true;
      arg = '';
    } else {
      if (!literal && text === '(') depth++;
      if (!literal && text === ')') depth--;
      arg += text;
    }
  }
  return isTestCfgExpr(arg);
}

const CFG = /^cfg\s*\(([\s\S]*)\)$/;
const TEST_FN = /^(?:[A-Za-z_][A-Za-z0-9_]*::)*test(?:\s*\([\s\S]*\))?$/;
const TEST_MOD = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+(?:tests?|[A-Za-z0-9_]+_tests?)\b/;
type Pending = {
  baseDepth: number;
  kind: 'unknown' | 'braced-item' | 'semicolon-item' | 'entry';
  sawConst?: boolean;
  sawPub?: boolean;
};
const side = (wholeFileTest = false, testLines = 0) => ({
  wholeFileTest,
  testLines,
  lex: lexer(),
  stack: [] as ('{' | '(' | '[')[],
  testBlockDepth: null as number | null,
  pending: null as Pending | null,
  attr: null as { inner: boolean; depth: number; buf: string; changedLines: number } | null,
});
type Side = ReturnType<typeof side>;

function resolvePending(pending: Pending, text: string) {
  if (pending.sawConst) {
    pending.kind = /^(fn|unsafe|extern)$/.test(text) ? 'braced-item' : 'semicolon-item';
  } else if (text === 'pub') pending.sawPub = true;
  else if (text === '(' && pending.sawPub) pending.sawPub = false;
  else if (text === 'const') pending.sawConst = true;
  else if (!/^(unsafe|async|default|auto)$/.test(text)) {
    pending.kind = /^(use|type|static)$/.test(text)
      ? 'semicolon-item'
      : /^(mod|fn|struct|enum|union|trait|impl|extern|macro_rules)$/.test(text)
        ? 'braced-item'
        : 'entry';
  }
}

function scan(s: Side, tokens: Iterable<Token>, counted: boolean, header = false) {
  let test = s.testBlockDepth !== null;
  for (const { text, literal } of tokens) {
    const depth = s.stack.length;
    if (s.attr) {
      const attr = s.attr;
      if (s.pending && (literal || text.trim())) test = true;
      if (!literal && text.endsWith('[')) attr.depth++;
      if (!literal && text === ']' && --attr.depth === 0) {
        s.attr = null;
        const buf = attr.buf.trim();
        const cfg = CFG.exec(buf);
        const testCfg = !!cfg && isTestCfgExpr(cfg[1]);
        if (header && attr.inner) continue;
        if (testCfg || (!header && !attr.inner && TEST_FN.test(buf))) {
          test = true;
          s.testLines += attr.changedLines;
          if (attr.inner) {
            if (depth === 0) s.wholeFileTest = true;
            else s.testBlockDepth ??= depth - 1;
          } else if (!s.wholeFileTest && s.testBlockDepth === null) {
            s.pending = { baseDepth: depth, kind: 'unknown' };
          }
        }
      } else attr.buf += text;
    } else if (!literal && (text === '#[' || text === '#![')) {
      s.attr = { inner: text === '#![', depth: 1, buf: '', changedLines: 0 };
      if (s.pending) test = true;
    } else if (!header && (literal || text.trim())) {
      if (!literal && (text === '}' || text === ')' || text === ']')) {
        s.stack.pop();
        if (s.testBlockDepth === s.stack.length) s.testBlockDepth = null;
        // An attribute on a comma-less last field must not claim the enclosing `}`.
        if (s.pending && s.stack.length < s.pending.baseDepth) s.pending = null;
        continue;
      }
      const pending = s.pending;
      if (pending) test = true;
      if (pending && depth === pending.baseDepth) {
        if (pending.kind === 'unknown') resolvePending(pending, literal ? '' : text);
        if (!literal && text === '{' && pending.kind !== 'semicolon-item') {
          s.testBlockDepth = depth;
          s.pending = null;
        } else if (!literal && text === ';') s.pending = null;
        else if (!literal && text === ',') {
          const enclosing = s.stack.at(-1);
          if (pending.kind === 'entry' || enclosing === '(' || enclosing === '[') s.pending = null;
        }
      }
      if (!literal && (text === '{' || text === '(' || text === '[')) s.stack.push(text);
    }
  }
  if (s.attr) s.attr.buf += '\n';
  if (!counted) return;
  if (s.wholeFileTest || test) s.testLines++;
  else if (s.attr) s.attr.changedLines++;
}

function startsWithBrace(lines: string[], start: number, prefix: string): boolean {
  const state = lexer();
  for (let i = start; i < lines.length && !lines[i].startsWith('@@ '); i++) {
    if (lines[i][0] !== ' ' && lines[i][0] !== prefix) continue;
    for (const { text, literal } of rustTokens(lines[i].slice(1), state)) {
      if (literal || text.trim()) return !literal && text === '{';
    }
  }
  return false;
}

/** GitHub's patch supplies positive evidence of test scope; unobserved changes stay code. */
export function splitRustTestLines(
  patch: string,
  additions: number,
  deletions: number
): { code: LineCounts; test: LineCounts } {
  const lines = patch.split(/\r?\n/);
  let oldSide = side();
  let newSide = side();
  let inHunk = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('@@ ')) {
      inHunk = true;
      oldSide = side(oldSide.wholeFileTest, oldSide.testLines);
      newSide = side(newSide.wholeFileTest, newSide.testLines);
      const end = line.indexOf(' @@', 3);
      if (end < 0 || end + 3 === line.length) continue;
      const tokens = [...rustTokens(line.slice(end + 3), lexer())];
      const context = tokens
        .map(({ text }) => text)
        .join('')
        .trim();
      for (const [s, prefix] of [
        [oldSide, '-'],
        [newSide, '+'],
      ] as const) {
        if (TEST_MOD.test(context) && !context.endsWith(';')) {
          if (context.includes('{') || !startsWithBrace(lines, i + 1, prefix)) {
            s.stack.push('{');
            s.testBlockDepth = 0;
          } else s.pending = { baseDepth: 0, kind: 'braced-item' };
        } else {
          scan(s, tokens, false, true);
          s.attr = null; // A hunk header is a hint, not a source line.
        }
      }
    } else if (inHunk) {
      const prefix = line[0];
      const text = line.slice(1);
      if (prefix === ' ' || prefix === '-')
        scan(oldSide, rustTokens(text, oldSide.lex), prefix === '-');
      if (prefix === ' ' || prefix === '+')
        scan(newSide, rustTokens(text, newSide.lex), prefix === '+');
    }
  }
  const testAdditions = newSide.wholeFileTest ? additions : Math.min(newSide.testLines, additions);
  const testDeletions = oldSide.wholeFileTest ? deletions : Math.min(oldSide.testLines, deletions);
  return {
    code: { additions: additions - testAdditions, deletions: deletions - testDeletions },
    test: { additions: testAdditions, deletions: testDeletions },
  };
}
