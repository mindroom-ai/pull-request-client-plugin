import { parsePatchFiles } from '@pierre/diffs';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  vi.stubGlobal('navigator', {
    locks: {
      request: async (_: string, callback: () => unknown) => Promise.resolve().then(callback),
    },
  });
  return { storage, store, read };
}

afterEach(() => vi.unstubAllGlobals());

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
  it('leaves a refused batch untouched and reports a failed save without losing the original', async () => {
    const { store, read, storage } = stored();
    const append = vi.fn(() => false);
    await expect(store.handoff([note], append)).resolves.toBe('refused');
    expect(append).toHaveBeenCalledExactlyOnceWith(formatDiffNotes([note]));
    expect(read()).toEqual([note]);
    storage.setItem.mockReturnValueOnce(false);
    await expect(store.save({ ...note, body: 'Edited' }, note)).resolves.toBe('storageError');
    expect(read()).toEqual([note]);
  });

  it('compares whole snapshots, not just IDs, before staging and again before deleting', async () => {
    const { store, read, storage } = stored();
    const edited = { ...note, body: 'Edited elsewhere' };
    await expect(store.save(edited, note)).resolves.toBe('saved');
    const append = vi.fn(() => {
      storage.setItem(key, JSON.stringify([note]));
      return true;
    });
    await expect(store.handoff([note], append)).resolves.toBe('changed');
    expect(append).not.toHaveBeenCalled();
    await expect(store.handoff([edited], append)).resolves.toBe('added');
    expect(read()).toEqual([note]);
  });

  it('saves an in-progress revision under a new ID if another view already handed off the original', async () => {
    const { store, read } = stored();
    const edited = { ...note, body: 'Please keep both branches.' };
    await expect(store.handoff([note], () => true)).resolves.toBe('added');
    await expect(store.save(note, note)).resolves.toBe('saved');
    expect(read()).toEqual([]);
    await expect(store.save(edited, note)).resolves.toBe('saved');
    const [revision] = read();
    expect(revision?.id).not.toBe(note.id);
    expect(read()).toEqual([{ ...edited, id: revision?.id }]);
  });

  it('does not overwrite a note edited in another view', async () => {
    const { store, read } = stored();
    const otherEdit = { ...note, body: 'Keep the lower branch.' };
    await expect(store.save(otherEdit, note)).resolves.toBe('saved');
    await expect(store.save({ ...note, body: 'Trim the lower branch.' }, note)).resolves.toBe(
      'changed'
    );
    expect(read()).toEqual([otherEdit]);
  });

  it('retains an accepted note on cleanup failure but never offers it to another host callback', async () => {
    const { store, read, storage } = stored();
    const append = vi.fn(() => {
      storage.setItem.mockReturnValueOnce(false);
      return true;
    });
    await expect(store.handoff([note], append)).resolves.toBe('cleanupError');
    const reopened = createDiffNoteStore(storage, key);
    expect(read()).toEqual([{ ...note, handingOff: true }]);
    await expect(reopened.handoff(read(), append)).resolves.toBe('changed');
    expect(append).toHaveBeenCalledTimes(1);
  });

  it('does not call the composer without a durable guard and serializes double activation', async () => {
    const { store, read, storage } = stored();
    const append = vi.fn(() => true);
    storage.setItem.mockReturnValueOnce(false);
    await expect(store.handoff([note], append)).resolves.toBe('storageError');
    expect(append).not.toHaveBeenCalled();
    const reopened = createDiffNoteStore(storage, key);
    await expect(
      Promise.all([store.handoff([note], append), reopened.handoff([note], append)])
    ).resolves.toEqual(['added', 'changed']);
    expect(append).toHaveBeenCalledTimes(1);
    expect(read()).toEqual([]);
  });
});
