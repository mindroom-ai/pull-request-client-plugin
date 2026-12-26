import { useMatrixClient } from '@mindroom/client-sdk/matrix';
import type { CodeViewLineSelection, FileDiffMetadata, SelectedLineRange } from '@pierre/diffs';
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { isCommitSha, type PullRequestRef } from '../github';
import type { ReviewThread } from '../reviewThreads';
import { type DiffNoteEditorState } from './DiffNoteAnnotation';
import {
  diffNoteExcerpt,
  diffNotesKey,
  newDiffNoteId,
  useDiffNotes,
  type DiffNote,
  type DiffNoteRange,
  type DiffNoteView,
  type StoredDiffNote,
} from './diffNotes';
import { resolveFileDiffPath } from './diffRendering';
import { placeAnnotations } from './threadAnnotations';

// Only open drafts live here, for the lifetime of the signed-in client in this tab.
// Saved notes still have one owner: the account-scoped storage in useDiffNotes.
const draftsByClient = new WeakMap<
  ReturnType<typeof useMatrixClient>,
  Map<string, DiffNoteEditorState>
>();
const draftChanges = new EventTarget();
const subscribeDrafts = (listener: () => void) => {
  draftChanges.addEventListener('change', listener);
  return () => draftChanges.removeEventListener('change', listener);
};

export type NoteHeader = {
  canAddNote(path: string): boolean;
  selection: CodeViewLineSelection | null;
  noteEditorOpen: boolean;
  editDisabled: boolean;
  addNote(path: string, range: SelectedLineRange | null, opener?: HTMLElement): void;
  editNote(note: DiffNote, opener: HTMLElement): void;
  removeNote(note: StoredDiffNote): void;
};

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
  scope,
  diffsRef,
  foldButtonsRef,
}: DiffNoteView & {
  roomId: string | null;
  pullRequest: PullRequestRef;
  renderedDiffs: readonly FileDiffMetadata[];
  threads: readonly ReviewThread[];
  scope: string;
  diffsRef: RefObject<HTMLDivElement | null>;
  foldButtonsRef: RefObject<Map<string, HTMLButtonElement>>;
}) {
  const client = useMatrixClient();
  const key = roomId ? diffNotesKey(roomId, pullRequest) : undefined;
  const readDraft = () => (key === undefined ? undefined : draftsByClient.get(client)?.get(key));
  const draft = useSyncExternalStore(subscribeDrafts, readDraft);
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
      draftChanges.dispatchEvent(new Event('change'));
    },
    [client, key]
  );
  const openerRef = useRef<HTMLElement>(undefined);
  const { notes, store } = useDiffNotes(roomId, pullRequest);
  const [handoffPending, setHandoffPending] = useState(false);
  const [noteError, setNoteError] = useState<string>();
  const shownByPath = useMemo(
    () => new Map(renderedDiffs.map((file) => [resolveFileDiffPath(file), file])),
    [renderedDiffs]
  );
  const [selectionState, setSelection] = useState<{
    scope: string;
    value: CodeViewLineSelection;
  }>();
  const selection = selectionState?.scope === scope ? selectionState.value : null;
  const noteSelection = useMemo(() => {
    if (!selection) return null;
    const file = shownByPath.get(selection.id);
    return file && diffNoteExcerpt(file, noteRangeFromSelection(selection.range)) !== undefined
      ? selection
      : null;
  }, [selection, shownByPath]);
  const noteActionsEnabled = !!store && isCommitSha(commitSha);
  const canAddNote = useCallback(
    (path: string) => noteActionsEnabled && !!shownByPath.get(path)?.hunks.length,
    [noteActionsEnabled, shownByPath]
  );
  const addNote = useCallback(
    (path: string, range: SelectedLineRange | null, opener?: HTMLElement) => {
      const file = shownByPath.get(path);
      const firstRight = file?.hunks.find((hunk) => hunk.additionCount > 0);
      const firstLeft = file?.hunks.find((hunk) => hunk.deletionCount > 0);
      const first = firstRight?.additionStart ?? firstLeft?.deletionStart;
      if (!file || !noteActionsEnabled || first === undefined) return;
      const noteRange: DiffNoteRange = range
        ? noteRangeFromSelection(range)
        : { side: firstRight ? 'RIGHT' : 'LEFT', startLine: first, endLine: first };
      if (diffNoteExcerpt(file, noteRange) === undefined) {
        setNoteError('invalidRange');
        return;
      }
      openerRef.current = opener;
      changeDraft(
        (current) =>
          current ?? {
            file: { ...file },
            focusRange: !!opener || (!!range?.endSide && range.endSide !== range.side),
            note: {
              id: newDiffNoteId(),
              path,
              ...noteRange,
              commitSha,
              viewKind,
              codeExcerpt: '',
              body: '',
            },
          }
      );
      setNoteError(undefined);
    },
    [shownByPath, commitSha, viewKind, noteActionsEnabled, changeDraft]
  );
  const editNote = useCallback(
    (note: DiffNote, opener: HTMLElement) => {
      if (handoffPending) return;
      openerRef.current = opener;
      changeDraft((current) => current ?? { note, before: note });
      setNoteError(undefined);
    },
    [handoffPending, changeDraft]
  );
  const removeNote = useCallback(
    async (note: StoredDiffNote) => {
      if (!store) return;
      const result = await store.remove(note);
      setNoteError(result === 'saved' ? undefined : result);
    },
    [store]
  );
  const updateDraft = (fields: Partial<DiffNoteEditorState>) =>
    changeDraft((current) =>
      current?.note === draft?.note && current ? { ...current, ...fields } : current
    );
  const closeNoteEditor = () => {
    if (!draft || readDraft()?.note !== draft.note) return;
    const opener = openerRef.current;
    (opener?.isConnected
      ? opener
      : (foldButtonsRef.current.get(draft.note.path) ?? diffsRef.current)
    )?.focus({ preventScroll: true });
    changeDraft(() => undefined);
    setSelection(undefined);
  };
  const onSelectedLinesChange = useCallback(
    (value: CodeViewLineSelection | null) => {
      setSelection(value ? { scope, value } : undefined);
    },
    [scope]
  );
  const placed = useMemo(
    () => placeAnnotations(renderedDiffs, threads, notes, { commitSha, viewKind, diffStyle }),
    [renderedDiffs, threads, notes, commitSha, viewKind, diffStyle]
  );
  const noteEditorOpen = !!draft;
  const noteHeader = useMemo<NoteHeader>(
    () => ({
      canAddNote,
      selection: noteSelection,
      noteEditorOpen,
      editDisabled: noteEditorOpen || handoffPending,
      addNote,
      editNote,
      removeNote,
    }),
    [canAddNote, noteSelection, noteEditorOpen, handoffPending, addNote, editNote, removeNote]
  );
  return {
    draft,
    updateDraft,
    notes,
    store,
    handoffPending,
    setHandoffPending,
    noteError,
    closeNoteEditor,
    noteHeader,
    canStartNote: !draft && noteActionsEnabled,
    selection,
    onSelectedLinesChange,
    placed,
  };
}
