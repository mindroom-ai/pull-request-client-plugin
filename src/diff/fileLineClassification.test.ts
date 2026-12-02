import { describe, expect, it } from 'vitest';
import { classifyFileLines, splitRustTestLines } from './fileLineClassification';

const counts = (additions: number, deletions = 0) => ({ additions, deletions });

function expectAddedSplit(source: string, testLines: number) {
  const lines = source.trim().split('\n');
  const patch = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n');
  expect(splitRustTestLines(patch, lines.length, 0)).toEqual({
    code: counts(lines.length - testLines),
    test: counts(testLines),
  });
}

describe('classifyFileLines', () => {
  const attrPatch = '@@ -0,0 +1,2 @@\n+#[cfg(test)]\n+mod tests {}';

  it.each([
    ['src/lib.RS', attrPatch, 2, 'code', 'test'],
    ['src/lib.rs', null, 2, 'code', 'code'],
    ['src/lib.rs', attrPatch, 0, 'code', 'code'],
    ['src/lib.ts', attrPatch, 2, 'code', 'code'],
    ['src/tests.rs', null, 2, 'test', 'test'],
    ['generated/lib.rs', attrPatch, 2, 'generated', 'generated'],
  ] as const)(
    'classifies %s (%s, +%i) by path and available Rust evidence',
    (path, patch, additions, pathKind, kind) => {
      expect(classifyFileLines({ path, patch, ...counts(additions) })).toEqual({
        pathKind,
        byKind: { [kind]: counts(additions) },
      });
    }
  );

  it('retains the code path kind for mixed files and separates each side independently', () => {
    // The same context `}` closes the added inner block, but closes the test mod on the old side.
    const patch = `@@ -1,5 +1,7 @@
 #[cfg(test)]
 mod checks {
+    fn nested() {
  }
-fn old() {}
+    fn new() {}
+}
 fn stable() {}`;
    expect(classifyFileLines({ path: 'src/lib.rs', patch, ...counts(3, 1) })).toEqual({
      pathKind: 'code',
      byKind: { code: counts(0, 1), test: counts(3) },
    });
  });
});

describe('splitRustTestLines', () => {
  it('credits changed lines in a multiline cfg, strips nested comments, and finds nested all(test)', () => {
    const patch = `@@ -1,4 +1,5 @@
 #[cfg(all(
+    feature = "a), test, b",
-    unix,
+    all(unix, /* #[cfg(not(test))] /* ] */ ( */ test), // )]
 ))]
 mod checks {}`;
    expect(splitRustTestLines(patch, 2, 1)).toEqual({ code: counts(0, 1), test: counts(2) });
  });

  it('does not promote disjunctions, negation, named values, cfg_attr, doctest, or inner test macros', () => {
    expectAddedSplit(
      `
#[cfg(any(test, unix))] fn a() {}
#[cfg(not(test))] fn b() {}
#[cfg(feature = "test")] fn c() {}
#[cfg(all(any(test, windows), doctest))] fn d() {}
#[cfg(all(feature = r#", test, x"#))] fn raw() {}
#[cfg_attr(test, ignore)] fn e() {}
#![test]
fn test_starts_with_a_name() {}
#[doc = "#[cfg(test)]"] fn f() {}
`,
      0
    );
  });

  it('ignores brace and attribute lookalikes in comments and normal/raw/byte/C strings', () => {
    expectAddedSplit(
      String.raw`
/* #[cfg(test)] /* } */
   #[test] */
const PROGRAM: &str = r#"
mod tests {
"#;
fn production_raw() {
    let _ = r"#[cfg(test)] {"; // #[test] fn ignored() {}
}
#[tokio::test(flavor = "multi_thread")]
async fn test_lexer() {
    let _ = b"escaped \" } \\
} not the block end";
    let _ = c"}";
    let _ = br##"not the end "# }
} still raw }"##;
    let _ = cr#"}"#;
    let _ = b'\'';
    let _ = '\\';
    let _ = '\u{7d}';
    let _ = '🦀';
}
fn production() {}
`,
      13
    );
  });

  it('handles lifetimes and labels, and treats raw identifiers as entries rather than keywords', () => {
    expectAddedSplit(
      `
fn plain() {
    'outer: loop { break 'outer; }
}
#[test]
fn smoke(x: &'static str) { assert!(!x.is_empty()); }
struct Fields {
    #[cfg(test)]
    r#mod: bool,
    r#type: bool,
    #[cfg(test)] last: bool
}
fn production() {}
`,
      5
    );
  });

  it('keeps use/type/static/const initializers pending through nested braces until their semicolon', () => {
    expectAddedSplit(
      `
#[cfg(test)] use a::{B, C};
#[cfg(test)] type Test = [u8; 1];
#[cfg(test)] static BUFFER: S = S { a: 0 };
#[cfg(test)] const MOCK: S = S {
    a: 1
};
fn production() {}
`,
      6
    );
  });

  it('skips stacked attributes and modifiers, ignoring commas in braced items but ending entries', () => {
    expectAddedSplit(
      `
#[cfg(test)]
#[allow(dead_code)]
pub(crate) async fn check<T, U>()
where T: A, U: B
{
    assert!(true);
}
#[cfg(test)] const unsafe fn helper() {
    let _ = 1;
}
struct Params(
    #[cfg(test)] u32,
    bool,
);
fn production() {}
`,
      11
    );
  });

  it('limits nested inner cfg to its enclosing block', () => {
    expectAddedSplit(
      `
mod sandbox {
    #![cfg(test)]
    fn helper() {}
}
fn production() {}
`,
      3
    );
  });

  it('limits an indented inner cfg in a mid-file hunk to its module, including sibling items', () => {
    const patch = `@@ -2,10 +2,10 @@ mod support {
     #![cfg(test)]
${' '}
     pub fn helper() -> u8 {
-        1
+        2
     }
 }
${' '}
 pub fn production() -> u8 {
-    10
+    20
 }`;
    expect(splitRustTestLines(patch, 2, 2)).toEqual({ code: counts(1, 1), test: counts(1, 1) });
  });

  it('does not infer a file-wide cfg from a column-zero attribute outside the first hunk lines', () => {
    const patch = '@@ -2,2 +2,2 @@\n #![cfg(test)]\n-fn old() {}\n+fn new() {}';
    expect(splitRustTestLines(patch, 1, 1)).toEqual({ code: counts(1, 1), test: counts(0) });
  });

  it('preserves a top-level inner cfg per side across hunks and credits omitted changes', () => {
    const patch = `@@ -1 +1,2 @@
+#![cfg(test)]
 fn helper() {}
@@ -20 +21 @@
-old();
+new();`;
    expect(splitRustTestLines(patch, 10, 4)).toEqual({ code: counts(0, 4), test: counts(10) });
  });

  it('clears open delimiters, comments, strings, attributes, and pending tests after each hunk', () => {
    const patch = `@@ -1 +1 @@ mod tests {
-    /* unfinished comment
+    let _ = r#"unfinished raw string
@@ -10 +10 @@
-#[cfg(
+#[test]
@@ -20 +20 @@
-fn old() {}
+fn new() {}`;
    expect(splitRustTestLines(patch, 3, 3)).toEqual({ code: counts(1, 2), test: counts(2, 1) });
  });

  it.each(['pub(crate) mod tests { // body', 'mod codec_tests /* body */'])(
    'seeds test scope from a safe hunk hint: %s',
    (hint) => {
      const patch = `@@ -2,2 +2,2 @@ ${hint}
-    old();
+    new();
-}
+}`;
      expect(splitRustTestLines(patch, 2, 2)).toEqual({ code: counts(0), test: counts(2, 2) });
    }
  );

  it('drops a stale heading at a column-zero doc comment before production code', () => {
    const patch = `@@ -7,4 +7,4 @@ mod tests {
 /// Returns the size.
 ///
-pub fn size() -> usize { 3 }
+pub fn size() -> usize { 4 }`;
    expect(splitRustTestLines(patch, 1, 1)).toEqual({ code: counts(1, 1), test: counts(0) });
  });

  it('keeps a hunk hint after an indented closing brace that matches a local opener', () => {
    const patch = `@@ -20,4 +20,5 @@ mod tests {
     for x in xs {
     }
+    assert!(!false);`;
    expect(splitRustTestLines(patch, 1, 0)).toEqual({ code: counts(0), test: counts(1) });
  });

  it.each([
    ['r#"', '"#'],
    ['"', '"'],
  ])('keeps unindented string contents in a test hunk (%s)', (open, close) => {
    const patch = `@@ -3,7 +3,7 @@ mod tests {
     const INPUT: &str = ${open}
 first
 second
-third
+fourth
 ${close};
-    fn has_marker() -> bool { INPUT.contains("third") }
+    fn has_marker() -> bool { INPUT.contains("fourth") }
 }`;
    expect(splitRustTestLines(patch, 2, 2)).toEqual({ code: counts(0), test: counts(2, 2) });
  });

  it('keeps unindented block-comment contents in a test hunk', () => {
    const patch = `@@ -3,5 +3,5 @@ mod tests {
     /*
-old comment
+new comment
 */
-    fn old() {}
+    fn new() {}
 }`;
    expect(splitRustTestLines(patch, 2, 2)).toEqual({ code: counts(0), test: counts(2, 2) });
  });

  it('ends a nested test module at its unmatched indented closing brace', () => {
    const patch = `@@ -15,5 +15,5 @@     mod tests {
         fn check() {}
-    } // old comment
+    } // new comment
     pub fn production() -> u8 {
-        1
+        2
     }`;
    expect(splitRustTestLines(patch, 2, 2)).toEqual({ code: counts(1, 1), test: counts(1, 1) });
  });

  it('ends a hunk hint at a column-zero closing brace', () => {
    const patch = `@@ -30,4 +30,5 @@ mod tests {
+    assert!(true);
 }
+pub fn after() {}`;
    expect(splitRustTestLines(patch, 2, 0)).toEqual({ code: counts(1), test: counts(1) });
  });

  it('does not carry a test field attribute past an indentation-scoped module', () => {
    const patch = `@@ -30,4 +30,5 @@ mod tests {
         #[cfg(test)]
         mock: bool
     }
 }
+pub fn after() {}`;
    expect(splitRustTestLines(patch, 1, 0)).toEqual({ code: counts(1), test: counts(0) });
  });

  it('recognizes a source-context test mod even when its cfg attribute is above the hunk', () => {
    const patch = `@@ -2,5 +2,5 @@
 mod tests {
     use super::*;
${' '}
-    const INPUT: &str = "v1";
+    const INPUT: &str = "v2";
 }`;
    expect(splitRustTestLines(patch, 1, 1)).toEqual({ code: counts(0), test: counts(1, 1) });
  });

  it('peeks through comments for an Allman brace on each side separately', () => {
    const patch = `@@ -2,5 +2,4 @@ mod tests
     /* possible brace on next line */
-{
-    fn old_test() {}
+    fn new_test() {}
  }
-fn old_code() {}
+fn new_code() {}`;
    expect(splitRustTestLines(patch, 2, 3)).toEqual({ code: counts(1, 1), test: counts(1, 2) });
  });

  it.each(['test', 'codec_test'])('treats a public %s module without cfg as code', (name) => {
    const heading = `pub mod ${name} {`;
    const body = `-    pub fn run() -> &'static str { "old" }
+    pub fn run() -> &'static str { "new" }
 }`;
    const expected = { code: counts(1, 1), test: counts(0) };
    expect(splitRustTestLines(`@@ -2,2 +2,2 @@ ${heading}\n${body}`, 1, 1)).toEqual(expected);
    expect(splitRustTestLines(`@@ -1,3 +1,3 @@\n ${heading}\n${body}`, 1, 1)).toEqual(expected);
  });

  it.each([
    'mod tests; // out-of-line module',
    'mod testing {',
    'mod test_utils {',
    'fn test_foo() {',
    'fn a() { // #[cfg(test)]',
  ])('does not assume test scope from %s in a heading or source line', (hint) => {
    const expected = { code: counts(1, 1), test: counts(0) };
    expect(splitRustTestLines(`@@ -1 +1 @@ ${hint}\n-    old();\n+    new();`, 1, 1)).toEqual(
      expected
    );
    expect(splitRustTestLines(`@@ -1,2 +1,2 @@\n ${hint}\n-    old();\n+    new();`, 1, 1)).toEqual(
      expected
    );
  });

  it('ignores preamble and no-newline markers, handles CRLF, and clamps to API totals', () => {
    const patch = [
      '+#![cfg(test)]',
      '@@ -1,4 +1,4 @@',
      ' #[cfg(test)]',
      ' mod tests {',
      '-    old();',
      '+    new();',
      '\\ No newline at end of file',
      ' }',
    ].join('\r\n');
    expect(splitRustTestLines(patch, 0, 4)).toEqual({ code: counts(0, 3), test: counts(0, 1) });
  });
});
