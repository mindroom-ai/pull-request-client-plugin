import { parsePatchFiles } from '@pierre/diffs';
import { describe, expect, it, vi } from 'vitest';
import {
  createDiffNoteStore,
  diffNoteExcerpt,
  diffNotesKey,
  formatDiffNotes,
  parseDiffNotes,
  type DiffNote,
} from './diffNotes';

const note: DiffNote = {
  id: 'note-fern',
  path: 'src/fern.ts',
  side: 'RIGHT',
  startLine: 10,
  endLine: 11,
  commitSha: 'a'.repeat(40),
  viewKind: 'pull-request',
  codeExcerpt: '  fresh  \n    ````',
  body: 'Keep this branch.',
};
const ref = { owner: 'Garden', repo: 'Workshop', number: 17 };
const key = diffNotesKey('!workshop:example.org', ref);

function stored(initial = [note]) {
  const values = new Map([[key, JSON.stringify(initial)]]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, raw: string) => {
      values.set(key, raw);
      return true;
    }),
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const read = () => parseDiffNotes(storage.getItem(key));
  const store = createDiffNoteStore(storage, key);
  return { storage, store, read };
}

describe('note provenance and formatting', () => {
  const file = parsePatchFiles(`diff --git a/src/fern.ts b/src/fern.ts
--- a/src/fern.ts
+++ b/src/fern.ts
@@ -8,2 +10,3 @@
-old
+${'  fresh  '}
+    \`\`\`\`
 spare
@@ -30 +33 @@
-a
+b
`)[0]!.files[0]!;

  it('quotes the exact side from hunk indexes, including blank lines and trailing space', () => {
    expect(diffNoteExcerpt(file, note)).toBe(note.codeExcerpt);
    expect(diffNoteExcerpt(file, { side: 'LEFT', startLine: 8, endLine: 9 })).toBe('old\nspare');
    expect(diffNoteExcerpt(file, { side: 'RIGHT', startLine: 33, endLine: 33 })).toBe('b');
    expect(diffNoteExcerpt(file, { ...note, endLine: 33 })).toBeUndefined();
    expect(diffNoteExcerpt(file, { ...note, startLine: 0 })).toBeUndefined();
    const blank = { ...file, additionLines: ['\n', ...file.additionLines.slice(1)] };
    expect(diffNoteExcerpt(blank, { ...note, endLine: 10 })).toBe('');
  });

  it('formats a batch with a fence longer than the code and quotes note Markdown separately', () => {
    expect(
      formatDiffNotes([
        { ...note, body: 'Check this:\n```', path: 'src/`fern`.ts' },
        { ...note, path: 'soil.ts', side: 'LEFT' },
      ])
    ).toBe(
      [
        '### `` src/`fern`.ts ``',
        'Lines: 10-11 (RIGHT)',
        `Commit: ${note.commitSha} (PR diff)`,
        '',
        '`````',
        '  fresh  ',
        '    ````',
        '`````',
        '',
        '> Check this:',
        '> ```',
        '',
        '### ` soil.ts `',
        'Lines: 10-11 (LEFT)',
        `Commit: ${note.commitSha} (PR diff)`,
        '',
        '`````',
        '  fresh  ',
        '    ````',
        '`````',
        '',
        '> Keep this branch.',
      ].join('\n')
    );
  });

  it('validates stored notes individually and separates rooms and pull requests', () => {
    expect(
      diffNotesKey('!workshop:example.org', { ...ref, owner: 'garden', repo: 'workshop' })
    ).toBe(key);
    expect(diffNotesKey('!elsewhere:example.org', ref)).not.toBe(key);
    expect(diffNotesKey('!workshop:example.org', { ...ref, number: 18 })).not.toBe(key);
    expect(parseDiffNotes('{oops')).toEqual([]);
    expect(
      parseDiffNotes(
        JSON.stringify([
          null,
          [],
          { ...note, commitSha: 'main' },
          { ...note, startLine: 12 },
          { ...note, side: 'new' },
          { ...note, codeExcerpt: '' },
          note,
          { ...note, body: 'duplicate' },
        ])
      )
    ).toEqual([note]);
  });
});

describe('storage and composer handoff', () => {
  it('leaves a refused or thrown append untouched and preserves the note on a failed save', () => {
    const { store, read, storage } = stored();
    const append = vi.fn(() => false);
    expect(store.handoff(append)).toBe('refused');
    expect(append).toHaveBeenCalledExactlyOnceWith(formatDiffNotes([note]));
    expect(
      store.handoff(() => {
        throw new Error('Composer unavailable');
      })
    ).toBe('refused');
    expect(read()).toEqual([note]);
    storage.setItem.mockReturnValueOnce(false);
    expect(store.save({ ...note, body: 'Edited' })).toBe(false);
    expect(read()).toEqual([note]);
  });

  it('reports that accepted notes could not be cleared when storage refuses the write', () => {
    const { store, read, storage } = stored();
    const append = vi.fn(() => true);
    storage.setItem.mockReturnValueOnce(false);
    expect(store.handoff(append)).toBe('cleanupError');
    expect(append).toHaveBeenCalledExactlyOnceWith(formatDiffNotes([note]));
    expect(read()).toEqual([note]);
  });

  it('does not append again when a second click reads the cleared batch', () => {
    const { store, read } = stored();
    const append = vi.fn(() => true);
    expect(store.handoff(append)).toBe('added');
    expect(store.handoff(append)).toBeUndefined();
    expect(append).toHaveBeenCalledTimes(1);
    expect(read()).toEqual([]);
  });
});
