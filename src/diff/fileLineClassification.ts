import { changedFileKind, type ChangedFileKind } from './changedFileKind';

export type LineCounts = { additions: number; deletions: number };
export type KindLineCounts = Partial<Record<ChangedFileKind, LineCounts>>;
export type FileLineClassification = { pathKind: ChangedFileKind; byKind: KindLineCounts };

const hasLines = ({ additions, deletions }: LineCounts) => additions !== 0 || deletions !== 0;

export function classifyFileLines(
  file: LineCounts & { path: string; patch: string | null }
): FileLineClassification {
  const { path, additions, deletions, patch } = file;
  const pathKind = changedFileKind(path);
  if (pathKind !== 'code' || !/\.rs$/i.test(path) || patch === null || !hasLines(file)) {
    return { pathKind, byKind: { [pathKind]: { additions, deletions } } };
  }
  const { code, test } = splitRustTestLines(patch, additions, deletions);
  const byKind: KindLineCounts = {};
  if (hasLines(code)) byKind.code = code;
  if (hasLines(test)) byKind.test = test;
  return { pathKind, byKind };
}

// A null quoteEnd means outside a string, and '' is a normal escaped string.
type Lexer = { comments: number; quoteEnd: string | null };
const lexer = (): Lexer => ({ comments: 0, quoteEnd: null });
const RAW_STRING = /(?:[bc])?r(#*)"/y;
const CHAR = /b?'(?:\\(?:['"\\nrt0]|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]{1,6}\})|[^'\\\r\n])'/uy;
const TOKEN = /r#[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9_]+|#!?\[|\s+|./y;

// Elide literal contents and replace comments with whitespace, including inside attributes.
function* rustTokens(line: string, state: Lexer): Generator<string> {
  let i = 0;
  while (i < line.length) {
    if (state.quoteEnd === null) {
      const opensComment = line.startsWith('/*', i);
      if (opensComment || state.comments) {
        if (opensComment) {
          if (state.comments++ === 0) yield ' ';
          i += 2;
        } else if (line.startsWith('*/', i)) {
          state.comments--;
          i += 2;
        } else i++;
        continue;
      }
      if (line.startsWith('//', i)) return;
      const c = line[i];
      const boundary = i === 0 || !/[A-Za-z0-9_']/.test(line[i - 1]);
      RAW_STRING.lastIndex = CHAR.lastIndex = i;
      const raw = boundary && /[rbc]/.test(c) ? RAW_STRING.exec(line) : null;
      const char = c === "'" || (c === 'b' && boundary) ? CHAR.exec(line) : null;
      if (raw || c === '"') {
        state.quoteEnd = raw ? `"${raw[1]}` : '';
        i += raw?.[0].length ?? 1;
      } else {
        TOKEN.lastIndex = i;
        const text = char?.[0] ?? TOKEN.exec(line)![0];
        i += text.length;
        yield char ? '""' : text;
        continue;
      }
    }
    if (state.quoteEnd) {
      const end = line.indexOf(state.quoteEnd, i);
      i = end < 0 ? line.length : end + state.quoteEnd.length;
      if (end >= 0) state.quoteEnd = null;
    } else {
      while (i < line.length && state.quoteEnd === '') {
        const c = line[i++];
        if (c === '\\') i++;
        else if (c === '"') state.quoteEnd = null;
      }
    }
    yield '""';
  }
}

function isTestCfgExpr(expr: string): boolean {
  expr = expr.trim();
  if (expr === 'test') return true;
  const args = /^all\s*\(([\s\S]*)\)$/.exec(expr)?.[1];
  if (args === undefined) return false;
  let depth = 0;
  let start = 0;
  for (const { 0: token, index } of args.matchAll(/[(),]/g)) {
    if (token !== ',') depth += token === '(' ? 1 : -1;
    else if (!depth) {
      if (isTestCfgExpr(args.slice(start, index))) return true;
      start = index + 1;
    }
  }
  return isTestCfgExpr(args.slice(start));
}

const CFG = /^cfg\s*\(([\s\S]*)\)$/;
const TEST_FN = /^(?:[A-Za-z_][A-Za-z0-9_]*::)*test(?:\s*\([\s\S]*\))?$/;
const MOD_TEST_HEADER = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+(?:tests|[A-Za-z0-9_]+_tests)\b/;
const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(?: (.*))?$/;
const leadingIndent = (line: string) => line.length - line.trimStart().length;

function testModContext(line: string): string | null {
  if (!/^(?:pub\b|mod\b|\/\*)/.test(line.trimStart())) return null;
  const context = [...rustTokens(line, lexer())].join('').trim();
  return MOD_TEST_HEADER.test(context) && !context.endsWith(';') ? context : null;
}

type Pending = {
  baseDepth: number;
  kind: 'unknown' | 'braced-item' | 'semicolon-item' | 'entry';
  modifier?: 'const' | 'pub';
};
type Attr = { inner: boolean; depth: number; indent: number; buf: string; changedLines: number };
const side = (testLines: number, atFileStart: boolean) => ({
  testLines,
  atFileStart,
  lex: lexer(),
  stack: [] as ('{' | '(' | '[')[],
  testBlockDepth: null as number | null,
  bodyIndent: null as number | null,
  pending: null as Pending | null,
  attr: null as Attr | null,
});

function resolvePending(pending: Pending, text: string) {
  if (pending.modifier === 'const') {
    pending.kind = /^(fn|unsafe|extern)$/.test(text) ? 'braced-item' : 'semicolon-item';
  } else if (text === 'pub' || text === 'const') pending.modifier = text;
  else if (text === '(' && pending.modifier === 'pub') pending.modifier = undefined;
  else if (!/^(unsafe|async|default|auto)$/.test(text)) {
    pending.kind = /^(use|type|static)$/.test(text)
      ? 'semicolon-item'
      : /^(mod|fn|struct|enum|union|trait|impl|extern|macro_rules)$/.test(text)
        ? 'braced-item'
        : 'entry';
  }
}

function scanLine(s: ReturnType<typeof side>, line: string, counted: boolean) {
  const { lex, stack } = s;
  const indent = leadingIndent(line);
  const trimmed = line.slice(indent);
  const inCode = lex.quoteEnd === null && lex.comments === 0;
  let test = s.testBlockDepth !== null || s.bodyIndent !== null;
  // A heading can outlive its module, but literal and comment lines don't delimit its scope.
  if (inCode && s.bodyIndent !== null && trimmed && indent < s.bodyIndent) {
    s.bodyIndent = null;
    test = s.testBlockDepth !== null || trimmed.startsWith('}');
  }
  const atRoot = inCode && !stack.length && !s.pending && !s.attr;
  if (indent === 0 && !test && atRoot && testModContext(line)) {
    s.pending = { baseDepth: 0, kind: 'braced-item' };
  }
  for (const text of rustTokens(line, lex)) {
    const depth = stack.length;
    if (s.attr) {
      const attr = s.attr;
      if (s.pending && text.trim()) test = true;
      if (text.endsWith('[')) attr.depth++;
      if (text !== ']' || --attr.depth !== 0) {
        attr.buf += text;
        continue;
      }
      s.attr = null;
      const buf = attr.buf.trim();
      const cfg = CFG.exec(buf);
      if ((cfg && isTestCfgExpr(cfg[1])) || (!attr.inner && TEST_FN.test(buf))) {
        test = true;
        s.testLines += attr.changedLines;
        if (attr.inner) {
          if (depth) s.testBlockDepth ??= depth - 1;
          else if (attr.indent > 0) s.bodyIndent ??= attr.indent;
          else if (s.atFileStart) return true; // File-wide inner cfg.
        } else if (s.testBlockDepth === null && s.bodyIndent === null) {
          s.pending = { baseDepth: depth, kind: 'unknown' };
        }
      }
    } else if (text === '#[' || text === '#![') {
      s.attr = { inner: text === '#![', depth: 1, indent, buf: '', changedLines: 0 };
      test ||= s.pending !== null;
    } else if (text === '}' || text === ')' || text === ']') {
      // An unmatched brace closes the hinted module; this line is already attributed.
      if (text === '}' && depth === 0) s.bodyIndent = null;
      stack.pop();
      if (s.testBlockDepth === stack.length) s.testBlockDepth = null;
      if (s.pending && stack.length < s.pending.baseDepth) s.pending = null;
    } else if (text.trim()) {
      const pending = s.pending;
      test ||= pending !== null;
      if (pending && depth === pending.baseDepth) {
        if (pending.kind === 'unknown') resolvePending(pending, text);
        const enclosing = stack.at(-1);
        const commaEndsEntry = pending.kind === 'entry' || enclosing === '(' || enclosing === '[';
        if (text === '{' && pending.kind !== 'semicolon-item') {
          s.testBlockDepth = depth;
          s.pending = null;
        } else if (text === ';' || (text === ',' && commaEndsEntry)) s.pending = null;
      }
      if (text === '{' || text === '(' || text === '[') stack.push(text);
    }
  }
  if (s.attr) s.attr.buf += '\n';
  if (counted && test) s.testLines++;
  else if (counted && s.attr) s.attr.changedLines++;
}

function startsWithBrace(lines: string[], start: number, prefix: string): boolean {
  const state = lexer();
  for (let i = start; i < lines.length && !lines[i].startsWith('@@ '); i++) {
    if (lines[i][0] !== ' ' && lines[i][0] !== prefix) continue;
    for (const token of rustTokens(lines[i].slice(1), state)) {
      if (token.trim()) return token === '{';
    }
  }
  return false;
}

function countTests(lines: string[], prefix: '+' | '-', total: number): number {
  let s: ReturnType<typeof side> | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hunk = line[0] === '@' && HUNK_HEADER.exec(line);
    if (hunk) {
      const atFileStart = Number(hunk[prefix === '-' ? 1 : 2]) <= 1;
      s = side(s?.testLines ?? 0, atFileStart);
      const context = testModContext(hunk[3] ?? '');
      if (context && !context.includes('{') && startsWithBrace(lines, i + 1, prefix)) {
        s.pending = { baseDepth: 0, kind: 'braced-item' };
      } else if (context) s.bodyIndent = 1; // A column-zero module body is indented.
    } else if (s && (line[0] === ' ' || line[0] === prefix)) {
      if (scanLine(s, line.slice(1), line[0] === prefix)) return total;
    }
  }
  return Math.min(s?.testLines ?? 0, total);
}

/** GitHub's patch supplies positive evidence of test scope; unobserved changes stay code. */
export function splitRustTestLines(
  patch: string,
  additions: number,
  deletions: number
): { code: LineCounts; test: LineCounts } {
  const lines = patch.split(/\r?\n/);
  const testAdditions = countTests(lines, '+', additions);
  const testDeletions = countTests(lines, '-', deletions);
  return {
    code: { additions: additions - testAdditions, deletions: deletions - testDeletions },
    test: { additions: testAdditions, deletions: testDeletions },
  };
}
