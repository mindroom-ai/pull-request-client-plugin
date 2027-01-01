import { useMatrixClient } from '@mindroom/client-sdk/matrix';
import type { FileDiffMetadata, SelectedLineRange } from '@pierre/diffs';
import type { CodeViewHandle } from '@pierre/diffs/react';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { isCommitSha, type PullRequestRef } from '../github';
import type { ReviewThread } from '../reviewThreads';
import type { DiffNoteEditorState } from './DiffNoteAnnotation';
import {
  diffNoteExcerpt,
  diffNotesKey,
  newDiffNoteId,
  useDiffNotes,
  type DiffNote,
  type DiffNoteRange,
  type DiffNoteView,
} from './diffNotes';
import { resolveFileDiffPath } from './diffRendering';
import { notifyStorage, subscribeStorage } from './storageNotifications';
import { placeAnnotations, type LineGroup } from './threadAnnotations';

// Only open drafts live here, for the lifetime of the signed-in client in this tab.
// Saved notes still have one owner: the account-scoped storage in useDiffNotes.
const draftsByClient = new WeakMap<
  ReturnType<typeof useMatrixClient>,
  Map<string, DiffNoteEditorState>
>();

function noteRangeFromSelection(range: SelectedLineRange): DiffNoteRange {
  // A note has one side. Start on the first line of a cross-column gesture and let the form
  // refine the range.
  const end = range.endSide && range.endSide !== range.side ? range.start : range.end;
  return {
    side: range.side === 'deletions' ? 'LEFT' : 'RIGHT',
    startLine: Math.min(range.start, end),
    endLine: Math.max(range.start, end),
  };
}

export function useDiffNoteControls({
  roomId,
  pullRequest,
  renderedDiffs,
  threads,
  commitSha,
  viewKind,
  diffStyle,
  viewerRef,
  rootRef,
  diffsRef,
  foldButtonsRef,
}: DiffNoteView & {
  roomId: string | null;
  pullRequest: PullRequestRef;
  renderedDiffs: readonly FileDiffMetadata[];
  threads: readonly ReviewThread[];
  viewerRef: RefObject<CodeViewHandle<LineGroup, undefined> | null>;
  rootRef: RefObject<HTMLDivElement | null>;
  diffsRef: RefObject<HTMLDivElement | null>;
  foldButtonsRef: RefObject<Map<string, HTMLButtonElement>>;
}) {
  const client = useMatrixClient();
  const key = roomId ? diffNotesKey(roomId, pullRequest) : undefined;
  const draft = useSyncExternalStore(subscribeStorage, () =>
    key === undefined ? undefined : draftsByClient.get(client)?.get(key)
  );
  const changeDraft = useCallback(
    (change: (current: DiffNoteEditorState | undefined) => DiffNoteEditorState | undefined) => {
      if (key === undefined) return;
      const drafts = draftsByClient.get(client) ?? new Map<string, DiffNoteEditorState>();
      const current = drafts.get(key);
      const next = change(current);
      if (next === current) return;
      if (next) {
        drafts.set(key, next);
        draftsByClient.set(client, drafts);
      } else drafts.delete(key);
      notifyStorage();
    },
    [client, key]
  );
  const openerRef = useRef<HTMLElement>(undefined);
  const { notes, store } = useDiffNotes(key);
  const [noteError, setNoteError] = useState(false);
  const shownByPath = useMemo(
    () => new Map(renderedDiffs.map((file) => [resolveFileDiffPath(file), file])),
    [renderedDiffs]
  );
  useLayoutEffect(() => {
    viewerRef.current?.clearSelectedLines();
  }, [viewerRef, renderedDiffs, commitSha, diffStyle]);
  const noteActionsEnabled = !!store && isCommitSha(commitSha);
  const canAddNote = useCallback(
    (path: string) => noteActionsEnabled && !!shownByPath.get(path)?.hunks.length,
    [noteActionsEnabled, shownByPath]
  );
  const startNote = useCallback(
    (path: string, range: SelectedLineRange | null, opener?: HTMLElement) => {
      const file = shownByPath.get(path);
      const firstRight = file?.hunks.find((hunk) => hunk.additionCount > 0);
      const firstLeft = file?.hunks.find((hunk) => hunk.deletionCount > 0);
      const first = firstRight?.additionStart ?? firstLeft?.deletionStart;
      if (!file || !noteActionsEnabled || first === undefined) return;
      const selected = range && noteRangeFromSelection(range);
      const noteRange: DiffNoteRange =
        selected && (!opener || diffNoteExcerpt(file, selected) !== undefined)
          ? selected
          : { side: firstRight ? 'RIGHT' : 'LEFT', startLine: first, endLine: first };
      openerRef.current = opener;
      changeDraft(
        (current) =>
          current ?? {
            file,
            focusRange: !!opener || (!!range?.endSide && range.endSide !== range.side),
            id: newDiffNoteId(),
            path,
            commitSha,
            viewKind,
            side: noteRange.side,
            start: String(noteRange.startLine),
            end: String(noteRange.endLine),
            body: '',
          }
      );
      setNoteError(false);
    },
    [shownByPath, commitSha, viewKind, noteActionsEnabled, changeDraft]
  );
  const editNote = useCallback(
    (note: DiffNote, opener: HTMLElement) => {
      openerRef.current = opener;
      const { startLine, endLine, ...fields } = note;
      changeDraft(
        (current) => current ?? { ...fields, start: String(startLine), end: String(endLine) }
      );
      setNoteError(false);
    },
    [changeDraft]
  );
  const removeNote = useCallback(
    (id: string) => {
      if (store) setNoteError(!store.remove(id));
    },
    [store]
  );
  const updateDraft = (fields: Partial<DiffNoteEditorState>) =>
    changeDraft((current) => current && { ...current, ...fields });
  const closeNoteEditor = () => {
    if (!draft) return;
    const opener = openerRef.current;
    const fallback = foldButtonsRef.current.get(draft.path) ?? diffsRef.current;
    (opener?.isConnected ? opener : fallback)?.focus({ preventScroll: true });
    changeDraft(() => undefined);
    viewerRef.current?.clearSelectedLines();
    // Saving can replace the Edit button when Pierre redraws the saved note's row.
    if (!draft.file)
      requestAnimationFrame(() => {
        const root = rootRef.current;
        if (!root || opener?.isConnected) return;
        const { activeElement, body } = root.ownerDocument;
        if (activeElement !== body && activeElement !== fallback) return;
        const edit = [...root.querySelectorAll<HTMLButtonElement>('[data-note-edit]')].find(
          (button) => button.dataset.noteEdit === draft.id
        );
        (edit ?? fallback)?.focus({ preventScroll: true });
      });
  };
  const placed = useMemo(
    () => placeAnnotations(shownByPath, threads, notes, { commitSha, viewKind, diffStyle }),
    [shownByPath, threads, notes, commitSha, viewKind, diffStyle]
  );
  const draftId = draft?.id;
  const noteHeader = useMemo(
    () => ({
      canAddNote,
      draftId,
      addNote(path: string, opener: HTMLElement) {
        const selection = viewerRef.current?.getSelectedLines();
        startNote(path, selection?.id === path ? selection.range : null, opener);
      },
      editNote,
      removeNote,
    }),
    [canAddNote, draftId, viewerRef, startNote, editNote, removeNote]
  );
  return {
    draft,
    updateDraft,
    notes,
    store,
    noteError,
    closeNoteEditor,
    noteHeader,
    canStartNote: !draft && noteActionsEnabled,
    startNote,
    placed,
  };
}
