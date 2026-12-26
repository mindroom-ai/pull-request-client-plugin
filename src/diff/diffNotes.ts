// Excerpt and fence helpers adapted from T3 Code, apps/web/src/reviewCommentContext.ts at 294ea17e52, MIT, Copyright (c) 2026 T3 Tools Inc. See NOTICE.
import { useMemo, useSyncExternalStore } from 'react';
import { usePluginStorage, type PluginStorage } from '@mindroom/client-sdk/core';
import type { FileDiffMetadata } from '@pierre/diffs';
import { isCommitSha, type PullRequestRef } from '../github';
import type { CodePrefs } from './codePrefs';

export type DiffNote = {
  id: string;
  path: string;
  side: 'LEFT' | 'RIGHT';
  startLine: number;
  endLine: number;
  commitSha: string;
  viewKind: 'pull-request' | 'commit';
  codeExcerpt: string;
  body: string;
};

// A durable guard before calling the composer. If the tab stops or storage refuses cleanup,
// the original note remains visible, but can't be appended a second time by either tab.
export type StoredDiffNote = DiffNote & { handingOff?: true };
type DiffNoteLayout = CodePrefs['diffStyle'];
export type DiffNoteView = Pick<DiffNote, 'commitSha' | 'viewKind'> & { diffStyle: DiffNoteLayout };
export type DiffNoteRange = Pick<DiffNote, 'side' | 'startLine' | 'endLine'>;

export const newDiffNoteId = () =>
  crypto.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');

export const diffNotesKey = (roomId: string, ref: PullRequestRef) =>
  `diff-notes:v1:${JSON.stringify([roomId, ref.owner.toLowerCase(), ref.repo.toLowerCase(), ref.number])}`;

const lineNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const nonblank = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

function isDiffNote(value: unknown): value is StoredDiffNote {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const note = value as Partial<StoredDiffNote>;
  return (
    nonblank(note.id) &&
    nonblank(note.path) &&
    (note.side === 'LEFT' || note.side === 'RIGHT') &&
    lineNumber(note.startLine) &&
    lineNumber(note.endLine) &&
    note.endLine >= note.startLine &&
    isCommitSha(note.commitSha) &&
    (note.viewKind === 'commit' || note.viewKind === 'pull-request') &&
    typeof note.codeExcerpt === 'string' &&
    note.codeExcerpt.split('\n').length === note.endLine - note.startLine + 1 &&
    nonblank(note.body) &&
    (note.handingOff === undefined || note.handingOff === true)
  );
}

export function parseDiffNotes(raw: string | null): StoredDiffNote[] {
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const notes = new Map<string, StoredDiffNote>();
    for (const entry of value) {
      if (isDiffNote(entry) && !notes.has(entry.id)) notes.set(entry.id, entry);
    }
    return [...notes.values()];
  } catch {
    return [];
  }
}

const withoutLineEnding = (text: string) => text.replace(/\r?\n$|\r$/, '');

/** Read a contiguous range on one side. For placement, reject text hidden by the chosen layout. */
export function diffNoteExcerpt(
  file: FileDiffMetadata,
  range: DiffNoteRange,
  diffStyle?: DiffNoteLayout
): string | undefined {
  const { side, startLine, endLine } = range;
  if (!lineNumber(startLine) || !lineNumber(endLine) || endLine < startLine) return undefined;
  const left = side === 'LEFT';
  const lines = left ? file.deletionLines : file.additionLines;
  const excerpt: string[] = [];
  let next = startLine;
  for (const hunk of file.hunks) {
    const start = left ? hunk.deletionStart : hunk.additionStart;
    const end = start + (left ? hunk.deletionCount : hunk.additionCount) - 1;
    if (next < start || next > end) continue;
    const index = left ? hunk.deletionLineIndex : hunk.additionLineIndex;
    // Pierre draws the right-hand text on unified context rows, including whitespace changes
    // turned into context. Both sides still have their original text in the patch arrays.
    const shared =
      left && diffStyle === 'unified'
        ? hunk.hunkContent.filter((block) => block.type === 'context')
        : [];
    let blockIndex = 0;
    for (; next <= Math.min(end, endLine); next += 1) {
      const line = index + next - start;
      const source = lines[line];
      if (source === undefined) return undefined;
      const text = withoutLineEnding(source);
      let block = shared[blockIndex];
      while (block && line >= block.deletionLineIndex + block.lines) block = shared[++blockIndex];
      if (block && line >= block.deletionLineIndex) {
        const right = file.additionLines[block.additionLineIndex + line - block.deletionLineIndex];
        if (right === undefined || withoutLineEnding(right) !== text) return undefined;
      }
      excerpt.push(text);
    }
    if (next > endLine) return excerpt.join('\n');
  }
  return undefined;
}

const lineLabel = ({ startLine, endLine }: DiffNoteRange) =>
  startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`;

function backticks(text: string, minimum: number) {
  let length = minimum;
  for (const run of text.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);
  return '`'.repeat(length);
}

export function formatDiffNotes(notes: readonly DiffNote[]): string {
  return notes
    .map((note) => {
      const path = note.path.replace(/[\r\n]/g, (c) => (c === '\n' ? '\\n' : '\\r'));
      const pathFence = backticks(path, 1);
      const codeFence = backticks(note.codeExcerpt, 3);
      return [
        `### ${pathFence} ${path} ${pathFence}`,
        `Lines: ${lineLabel(note)} (${note.side})`,
        `Commit: ${note.commitSha} (${note.viewKind === 'commit' ? 'single commit' : 'PR diff'})`,
        '',
        codeFence,
        note.codeExcerpt,
        codeFence,
        '',
        // Keep a note's Markdown (even an unclosed fence) inside its own block.
        note.body.replace(/^/gm, '> '),
      ].join('\n');
    })
    .join('\n\n');
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
};

const sameNote = (a: StoredDiffNote, b: StoredDiffNote) => JSON.stringify(a) === JSON.stringify(b);
export type WriteResult = 'saved' | 'changed' | 'storageError';
type HandoffResult =
  'added' | 'refused' | 'cleanupError' | 'unavailable' | 'changed' | 'storageError';

export function createDiffNoteStore(storage: PluginStorage, key: string) {
  const read = () => parseDiffNotes(storage.getItem(key));
  const write = (notes: readonly StoredDiffNote[]) => storage.setItem(key, JSON.stringify(notes));

  // Every writer uses the same origin-wide lock (across tabs, including popped-out panels).
  // No await between staging, appending and clearing; the host callback is synchronous.
  async function change<T>(apply: () => T): Promise<T | 'storageError'> {
    try {
      return navigator.locks ? await navigator.locks.request(key, apply) : apply();
    } catch {
      return 'storageError';
    } finally {
      listeners.forEach((listener) => listener());
    }
  }

  return {
    save: (note: DiffNote, before?: DiffNote): Promise<WriteResult> =>
      change(() => {
        if (!isDiffNote(note)) return 'storageError';
        const current = read();
        const existing = current.find((entry) => entry.id === note.id);
        if (before && before.id !== note.id) return 'changed';
        if (existing) {
          if (!before || !sameNote(existing, before)) return 'changed';
          return write(current.map((entry) => (entry.id === note.id ? note : entry)))
            ? 'saved'
            : 'storageError';
        }
        // Another view may have handed off or removed the original. Keep only an actual revision
        // as a new note, so an unchanged draft cannot put the old note back in the queue.
        if (before && sameNote(note, before)) return 'saved';
        return write([...current, before ? { ...note, id: newDiffNoteId() } : note])
          ? 'saved'
          : 'storageError';
      }),
    remove: (note: StoredDiffNote): Promise<WriteResult> =>
      change(() => {
        const current = read();
        const next = current.filter((entry) => !sameNote(entry, note));
        return next.length === current.length ? 'changed' : write(next) ? 'saved' : 'storageError';
      }),
    handoff: (
      shown: readonly StoredDiffNote[],
      append: (text: string) => boolean
    ): Promise<HandoffResult> => {
      if (!navigator.locks) return Promise.resolve('unavailable');
      return change(() => {
        const current = read();
        const displayed = new Map(shown.map((note) => [note.id, note]));
        const planned = current.filter((entry) => {
          const seen = displayed.get(entry.id);
          return !entry.handingOff && seen && sameNote(entry, seen);
        });
        if (planned.length === 0) return 'changed';
        const marked = new Map(
          planned.map((note) => [note.id, { ...note, handingOff: true as const }])
        );
        if (!write(current.map((note) => marked.get(note.id) ?? note))) return 'storageError';
        let added: boolean;
        try {
          added = append(formatDiffNotes(planned)) === true;
        } catch {
          // If a host throws after changing the draft, do not risk resending it.
          return 'cleanupError';
        }
        try {
          const next = read().flatMap((note) => {
            const snapshot = marked.get(note.id);
            if (!snapshot || !sameNote(note, snapshot)) return [note];
            if (added) return [];
            const { handingOff: _, ...original } = note;
            return [original];
          });
          return write(next) ? (added ? 'added' : 'refused') : 'cleanupError';
        } catch {
          return 'cleanupError';
        }
      });
    },
  };
}

export function useDiffNotes(roomId: string | null, ref: PullRequestRef) {
  const storage = usePluginStorage('pull-requests');
  const key = roomId ? diffNotesKey(roomId, ref) : undefined;
  const raw = useSyncExternalStore(subscribe, () => {
    if (key === undefined) return null;
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  });
  return {
    notes: useMemo(() => parseDiffNotes(raw), [raw]),
    store: useMemo(
      () => (key === undefined ? undefined : createDiffNoteStore(storage, key)),
      [storage, key]
    ),
  };
}
