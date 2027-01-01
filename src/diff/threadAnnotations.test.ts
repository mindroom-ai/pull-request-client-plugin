import { parsePatchFiles, type FileDiffMetadata } from '@pierre/diffs';
import { describe, expect, it } from 'vitest';
import type { ReviewComment } from '../github';
import type { ReviewThread } from '../reviewThreads';
import type { DiffNoteView } from './diffNotes';
import { annotationsKey, isLineInFileDiff, placeAnnotations } from './threadAnnotations';
import { resolveFileDiffPath } from './diffRendering';

const byPath = (...files: FileDiffMetadata[]) =>
  new Map(files.map((file) => [resolveFileDiffPath(file), file]));

function fileWithHunks(
  hunks: ReadonlyArray<{
    deletionStart: number;
    deletionCount: number;
    additionStart: number;
    additionCount: number;
  }>,
  name = 'src/app.ts'
): FileDiffMetadata {
  return { name, hunks } as unknown as FileDiffMetadata;
}

describe('isLineInFileDiff', () => {
  const file = fileWithHunks([
    { deletionStart: 10, deletionCount: 3, additionStart: 10, additionCount: 5 },
    { deletionStart: 40, deletionCount: 0, additionStart: 42, additionCount: 2 },
  ]);

  it('includes the first line of a hunk and excludes the one past its last', () => {
    expect(isLineInFileDiff(file, 'RIGHT', 10)).toBe(true);
    expect(isLineInFileDiff(file, 'RIGHT', 14)).toBe(true);
    expect(isLineInFileDiff(file, 'RIGHT', 15)).toBe(false);
    expect(isLineInFileDiff(file, 'LEFT', 9)).toBe(false);
    expect(isLineInFileDiff(file, 'LEFT', 12)).toBe(true);
    expect(isLineInFileDiff(file, 'LEFT', 13)).toBe(false);
  });

  it('keeps the two sides apart, since one line number means two lines', () => {
    expect(isLineInFileDiff(file, 'RIGHT', 43)).toBe(true);
    expect(isLineInFileDiff(file, 'LEFT', 40)).toBe(false);
  });
});

const comment = (id: number, over: Partial<ReviewComment> = {}): ReviewComment => ({
  id,
  author: { login: 'ann', name: null, avatarUrl: null, url: null, isBot: false },
  body: `Comment ${id}`,
  images: { byUrl: {}, byAttachment: {} },
  createdAt: `2026-11-01T00:0${id}:00Z`,
  url: `https://github.com/c/${id}`,
  reactions: [],
  path: 'src/app.ts',
  line: 11,
  originalLine: 11,
  side: 'RIGHT',
  inReplyToId: null,
  reviewId: null,
  outdated: false,
  commitId: 'head',
  ...over,
});

const thread = (id: number, over: Partial<ReviewThread> = {}): ReviewThread => ({
  id,
  path: 'src/app.ts',
  line: 11,
  side: 'RIGHT',
  outdated: false,
  comments: [comment(id)],
  ...over,
});

const prView: DiffNoteView = {
  commitSha: 'e'.repeat(40),
  viewKind: 'pull-request',
  diffStyle: 'unified',
};

describe('placeAnnotations', () => {
  const app = fileWithHunks([
    { deletionStart: 10, deletionCount: 3, additionStart: 10, additionCount: 5 },
  ]);
  const readme = fileWithHunks(
    [{ deletionStart: 1, deletionCount: 2, additionStart: 1, additionCount: 2 }],
    'README.md'
  );

  it('keeps a commit note off a different commit even when the code matches', () => {
    const patch =
      'diff --git a/fern.ts b/fern.ts\n--- a/fern.ts\n+++ b/fern.ts\n@@ -4 +4 @@\n-old\n+green\n';
    const file = parsePatchFiles(patch)[0]!.files[0]!;
    const note = {
      id: 'fern-note',
      path: 'fern.ts',
      body: 'Keep it green.',
      codeExcerpt: 'green',
      side: 'RIGHT' as const,
      startLine: 4,
      endLine: 4,
      commitSha: 'a'.repeat(40),
      viewKind: 'commit' as const,
    };
    const place = (commitSha: string) =>
      placeAnnotations(byPath(file), [], [note], { ...prView, viewKind: 'commit', commitSha });
    expect(place(prView.commitSha).offDiffNotes).toEqual([note]);
    expect(place(note.commitSha).annotations.get(note.path)?.[0]?.metadata.notes).toEqual([note]);
  });

  it('puts a thread on a rendered line of its file, on its side', () => {
    const right = thread(1, { line: 11, side: 'RIGHT' });
    const left = thread(2, { line: 12, side: 'LEFT' });
    const placed = placeAnnotations(byPath(app, readme), [right, left], [], prView);
    expect(placed.annotations.get('src/app.ts')).toEqual([
      { side: 'additions', lineNumber: 11, metadata: { notes: [], threads: [right] } },
      { side: 'deletions', lineNumber: 12, metadata: { notes: [], threads: [left] } },
    ]);
    expect(placed.annotations.has('README.md')).toBe(false);
    expect(placed.offDiff).toEqual([]);
  });

  it('groups the threads of one side and line into one annotation, in their order', () => {
    const first = thread(1);
    const second = thread(2);
    const otherSide = thread(3, { side: 'LEFT' });
    const placed = placeAnnotations(byPath(app), [first, second, otherSide], [], prView);
    expect(placed.annotations.get('src/app.ts')).toEqual([
      { side: 'additions', lineNumber: 11, metadata: { notes: [], threads: [first, second] } },
      { side: 'deletions', lineNumber: 11, metadata: { notes: [], threads: [otherSide] } },
    ]);
  });

  it('lists a thread whose line is in no hunk off the diff', () => {
    const outside = thread(1, { line: 30 });
    expect(placeAnnotations(byPath(app), [outside], [], prView)).toEqual({
      annotations: new Map(),
      offDiffNotes: [],
      offDiff: [outside],
    });
  });

  it('lists an outdated thread off the diff, with or without a line', () => {
    // An outdated thread's line is the one it had on its own commit, not a line of this diff.
    const outdated = thread(1, { outdated: true, line: 11 });
    const lineless = thread(2, { line: null });
    expect(placeAnnotations(byPath(app), [outdated, lineless], [], prView).offDiff).toEqual([
      outdated,
      lineless,
    ]);
  });

  it('lists a thread on a file the view does not show off the diff', () => {
    const elsewhere = thread(1, { path: 'logo.png', line: 1 });
    expect(placeAnnotations(byPath(app, readme), [elsewhere], [], prView).offDiff).toEqual([
      elsewhere,
    ]);
  });

  it("lists every thread off the diff on a commit's view", () => {
    const threads = [thread(1), thread(2, { path: 'README.md', line: 1 })];
    expect(
      placeAnnotations(byPath(app, readme), threads, [], { ...prView, viewKind: 'commit' })
    ).toEqual({
      annotations: new Map(),
      offDiffNotes: [],
      offDiff: threads,
    });
  });
});

describe('annotationsKey', () => {
  const app = fileWithHunks([
    { deletionStart: 10, deletionCount: 3, additionStart: 10, additionCount: 5 },
  ]);
  const keyOf = (threads: ReviewThread[]) =>
    annotationsKey(
      placeAnnotations(byPath(app), threads, [], prView).annotations.get('src/app.ts') ?? []
    );

  it('changes with what the annotations show', () => {
    const base = keyOf([thread(1)]);
    expect(keyOf([thread(1)])).toBe(base);
    expect(keyOf([])).not.toBe(base);
    expect(keyOf([thread(1, { line: 12 })])).not.toBe(base);
    expect(keyOf([thread(1, { comments: [comment(1, { body: 'Edited' })] })])).not.toBe(base);
    expect(keyOf([thread(1, { comments: [comment(1), comment(2)] })])).not.toBe(base);
    expect(
      keyOf([
        thread(1, { comments: [comment(1, { reactions: [{ content: 'heart', count: 1 }] })] }),
      ])
    ).not.toBe(base);
  });
});

it('keeps a note with its review thread across heads when the code matches, and changes the row version on edit', () => {
  const file = {
    ...fileWithHunks([{ deletionStart: 8, deletionCount: 0, additionStart: 10, additionCount: 2 }]),
    additionLines: ['plant();\n', 'water();\n'],
  };
  Object.assign(file.hunks[0]!, { additionLineIndex: 0 });
  const threads = [thread(1)];
  const note = {
    ...prView,
    id: 'note',
    path: 'src/app.ts',
    side: 'RIGHT',
    startLine: 10,
    endLine: 11,
    codeExcerpt: 'plant();\nwater();',
    body: 'Document frequency.',
  } as const;
  const place = (files = [file], current = prView, body = note.body as string) =>
    placeAnnotations(byPath(...files), threads, [{ ...note, body }], current);
  const original = place();
  expect(original.annotations.get(note.path)).toEqual([
    { side: 'additions', lineNumber: 11, metadata: { threads, notes: [note] } },
  ]);
  expect(original.offDiffNotes).toEqual([]);
  const key = (placed: typeof original) => annotationsKey(placed.annotations.get(note.path)!);
  expect(key(place([file], prView, 'Edited.'))).not.toBe(key(original));
  expect(place([], prView).offDiffNotes).toEqual([note]);
  expect(place([file], { ...prView, commitSha: 'f'.repeat(40) })).toEqual(original);
  expect(place([{ ...file, additionLines: ['plant();\n', 'prune();\n'] }]).offDiffNotes).toEqual([
    note,
  ]);
  expect(place([file], { ...prView, viewKind: 'commit' }).offDiffNotes).toEqual([note]);
});
