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

function isDiffNote(value: unknown): value is DiffNote {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const note = value as Partial<DiffNote>;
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
    nonblank(note.body)
  );
}

export function parseDiffNotes(raw: string | null): DiffNote[] {
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const notes = new Map<string, DiffNote>();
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

export function createDiffNoteStore(storage: PluginStorage, key: string) {
  const read = () => parseDiffNotes(storage.getItem(key));
  const write = (notes: readonly DiffNote[]) => {
    if (!storage.setItem(key, JSON.stringify(notes))) return false;
    listeners.forEach((listener) => listener());
    return true;
  };

  return {
    save: (note: DiffNote) => {
      const notes = read();
      const index = notes.findIndex(({ id }) => id === note.id);
      notes[index < 0 ? notes.length : index] = note;
      return write(notes);
    },
    remove: (id: string) => write(read().filter((note) => note.id !== id)),
    handoff: (append: (text: string) => boolean) => {
      const notes = read();
      if (notes.length === 0) return;
      try {
        if (!append(formatDiffNotes(notes))) return 'refused';
      } catch {
        return 'refused';
      }
      return write([]) ? 'added' : 'cleanupError';
    },
  };
}

export function useDiffNotes(key: string | undefined) {
  const storage = usePluginStorage('pull-requests');
  const raw = useSyncExternalStore(subscribe, () =>
    key === undefined ? null : storage.getItem(key)
  );
  return {
    notes: useMemo(() => parseDiffNotes(raw), [raw]),
    store: useMemo(
      () => (key === undefined ? undefined : createDiffNoteStore(storage, key)),
      [storage, key]
    ),
  };
}
