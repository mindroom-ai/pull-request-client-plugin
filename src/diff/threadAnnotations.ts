// Ported from T3 Code (https://github.com/pingdotgg/t3code, apps/web/src/components/pullRequest/pullRequestDiff.logic.ts and PullRequestCodeTab.tsx at 8ab427c6), MIT, Copyright (c) 2026 T3 Tools Inc. See NOTICE.
// Where the Code tab shows a review thread: at its line in a rendered hunk, as an annotation of
// Pierre's diff view, else in the list of conversations not on the current diff.
import type { DiffLineAnnotation, FileDiffMetadata } from '@pierre/diffs';
import type { ReviewThread } from '../reviewThreads';
import { diffNoteExcerpt, type DiffNoteView, type StoredDiffNote } from './diffNotes';
import { resolveFileDiffPath } from './diffRendering';

/** The threads and notes on one side and line, in their respective input orders. */
export type LineGroup = { threads: ReviewThread[]; notes: StoredDiffNote[] };

export type LineAnnotation = DiffLineAnnotation<LineGroup>;

/** Only rendered hunks can anchor comments; list others off-diff. */
export function isLineInFileDiff(
  file: FileDiffMetadata,
  side: ReviewThread['side'],
  line: number
): boolean {
  return file.hunks.some((hunk) =>
    side === 'LEFT'
      ? line >= hunk.deletionStart && line < hunk.deletionStart + hunk.deletionCount
      : line >= hunk.additionStart && line < hunk.additionStart + hunk.additionCount
  );
}

export function toViewerSide(side: ReviewThread['side']) {
  return side === 'LEFT' ? ('deletions' as const) : ('additions' as const);
}

export type PlacedAnnotations = {
  /** The annotations of each file that has any, by its path. */
  annotations: ReadonlyMap<string, LineAnnotation[]>;
  /** The threads no rendered line holds, in the order they came. */
  offDiff: ReviewThread[];
  offDiffNotes: StoredDiffNote[];
};

/**
 * Group threads and notes by file, side, and rendered line, and list the rest off-diff.
 * Threads go off-diff if outdated, outside a rendered hunk, or in a single-commit view.
 * Notes go off-diff during handoff or when their original view or exact code does not match.
 */
export function placeAnnotations(
  files: readonly FileDiffMetadata[],
  threads: readonly ReviewThread[],
  notes: readonly StoredDiffNote[],
  view: DiffNoteView
): PlacedAnnotations {
  const filesByPath = new Map(files.map((file) => [resolveFileDiffPath(file), file]));
  const groups = new Map<string, Map<string, LineAnnotation>>();
  const offDiff: ReviewThread[] = [];
  const groupAt = (path: string, side: ReviewThread['side'], line: number) => {
    let fileGroups = groups.get(path);
    if (!fileGroups) groups.set(path, (fileGroups = new Map()));
    const key = `${side}:${line}`;
    const existing = fileGroups.get(key);
    if (existing) return existing.metadata;
    const metadata: LineGroup = { threads: [], notes: [] };
    fileGroups.set(key, { side: toViewerSide(side), lineNumber: line, metadata });
    return metadata;
  };
  for (const thread of threads) {
    const file = view.viewKind === 'commit' ? undefined : filesByPath.get(thread.path);
    const line = thread.outdated ? null : thread.line;
    if (!file || line === null || !isLineInFileDiff(file, thread.side, line)) {
      offDiff.push(thread);
      continue;
    }
    groupAt(thread.path, thread.side, line).threads.push(thread);
  }
  const offDiffNotes: StoredDiffNote[] = [];
  for (const note of notes) {
    const file = filesByPath.get(note.path);
    if (
      note.handingOff ||
      note.commitSha !== view.commitSha ||
      note.viewKind !== view.viewKind ||
      !file ||
      diffNoteExcerpt(file, note, view.diffStyle) !== note.codeExcerpt
    ) {
      offDiffNotes.push(note);
      continue;
    }
    groupAt(note.path, note.side, note.endLine).notes.push(note);
  }
  return {
    annotations: new Map([...groups].map(([path, fileGroups]) => [path, [...fileGroups.values()]])),
    offDiff,
    offDiffNotes,
  };
}

/**
 * Everything a file's annotations show, as one string. Pierre's view draws an item again only
 * when its version changes, so the version is made from this.
 */
export function annotationsKey(annotations: readonly LineAnnotation[]): string {
  return annotations
    .map(
      ({ side, lineNumber, metadata }) =>
        `${side}:${lineNumber}:${metadata.threads
          .map(
            (thread) =>
              `${thread.id}:${thread.comments
                .map(
                  (comment) =>
                    `${comment.id}:${comment.author?.login ?? ''}:${comment.createdAt}:${
                      comment.body
                    }:${comment.reactions
                      .map((reaction) => `${reaction.content}:${reaction.count}`)
                      .join(',')}`
                )
                .join(';')}`
          )
          .join(',')}:${JSON.stringify(metadata.notes)}`
    )
    .join('|');
}
