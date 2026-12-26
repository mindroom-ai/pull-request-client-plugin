import { useLayoutEffect, useRef } from 'react';
import { usePluginTranslation } from '@mindroom/client-sdk/core';
import { Button, NativeSelect, TextAreaField, TextField } from '@mindroom/client-sdk/ui';
import type { FileDiffMetadata } from '@pierre/diffs';
import {
  diffNoteExcerpt,
  type DiffNote,
  type DiffNoteRange,
  type StoredDiffNote,
  type WriteResult,
} from './diffNotes';

export type DiffNoteEditorState = {
  note: DiffNote;
  file?: FileDiffMetadata;
  before?: DiffNote;
  focusRange?: boolean;
  body?: string;
  side?: DiffNoteRange['side'];
  start?: string;
  end?: string;
  error?: 'invalidRange' | 'changed' | 'storageError';
  saving?: boolean;
};

export type NoteActions = {
  onEdit: (note: DiffNote, opener: HTMLElement) => void;
  onRemove: (note: StoredDiffNote) => void;
};

export function DiffNoteAnnotation({
  note,
  offDiff,
  editDisabled,
  onEdit,
  onRemove,
}: NoteActions & { note: StoredDiffNote; offDiff?: boolean; editDisabled?: boolean }) {
  const t = usePluginTranslation('pull-requests');
  return (
    <article className="mrpr-diff-note" aria-label={t('notes.local')}>
      <p className="mrpr-note-location" dir="auto">
        {note.path} · {t(note.side === 'LEFT' ? 'notes.left' : 'notes.right')} ·{' '}
        {note.startLine === note.endLine
          ? t('code.line', { line: note.startLine })
          : t('notes.lines', { start: note.startLine, end: note.endLine })}
      </p>
      {offDiff && (
        <>
          <p className="mrpr-note-location">
            {t(note.viewKind === 'commit' ? 'notes.commitView' : 'notes.prView')}{' '}
            <code>{note.commitSha}</code>
          </p>
          <pre className="mrpr-note-excerpt">{note.codeExcerpt}</pre>
        </>
      )}
      <p className="mrpr-note-text" dir="auto">
        {note.body}
      </p>
      {note.handingOff && <p className="mrpr-status">{t('notes.uncertain')}</p>}
      <div className="mrpr-note-actions">
        {!note.handingOff && (
          <Button
            fill="None"
            size="sm"
            disabled={editDisabled}
            onClick={(event) => onEdit(note, event.currentTarget)}
          >
            {t('notes.edit')}
          </Button>
        )}
        <Button fill="None" size="sm" onClick={() => onRemove(note)}>
          {t('notes.remove')}
        </Button>
      </div>
    </article>
  );
}

/** The editor is in the Code tab's light DOM, outside Pierre's virtualized rows and portals. */
export function DiffNoteEditor({
  draft,
  onChange,
  onSave,
  onClose,
}: {
  draft: DiffNoteEditorState;
  onChange: (fields: Partial<DiffNoteEditorState>) => void;
  onSave: (note: DiffNote, before?: DiffNote) => Promise<WriteResult>;
  onClose: () => void;
}) {
  const t = usePluginTranslation('pull-requests');
  const {
    body = draft.note.body,
    side = draft.note.side,
    start = String(draft.note.startLine),
    end = String(draft.note.endLine),
    error,
    saving,
  } = draft;
  const startRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    (draft.focusRange ? startRef.current : bodyRef.current)?.focus();
  }, [draft.focusRange]);
  return (
    <form
      className="mrpr-note-editor"
      aria-label={t(draft.before ? 'notes.edit' : 'notes.add')}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || saving) return;
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        onClose();
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !body.trim()) return;
        const range = { side, startLine: Number(start), endLine: Number(end) };
        const codeExcerpt = draft.file
          ? diffNoteExcerpt(draft.file, range)
          : draft.note.codeExcerpt;
        if (codeExcerpt === undefined) {
          onChange({ error: 'invalidRange' });
          startRef.current?.focus();
          return;
        }
        onChange({ saving: true });
        const result = await onSave(
          { ...draft.note, ...range, codeExcerpt, body: body.trim() },
          draft.before
        );
        if (result === 'saved') onClose();
        else onChange({ saving: false, error: result });
      }}
    >
      <p className="mrpr-note-location" dir="auto">
        {draft.note.path} · <code>{draft.note.commitSha}</code>
      </p>
      {draft.file && (
        <div className="mrpr-note-range">
          <NativeSelect
            label={t('notes.side')}
            disabled={saving}
            value={side}
            onChange={(event) =>
              onChange({ side: event.currentTarget.value === 'LEFT' ? 'LEFT' : 'RIGHT' })
            }
          >
            <option value="RIGHT">{t('notes.right')}</option>
            <option value="LEFT">{t('notes.left')}</option>
          </NativeSelect>
          <TextField
            ref={startRef}
            size="sm"
            label={t('notes.start')}
            inputMode="numeric"
            disabled={saving}
            value={start}
            onChange={(event) => onChange({ start: event.currentTarget.value })}
          />
          <TextField
            size="sm"
            label={t('notes.end')}
            inputMode="numeric"
            disabled={saving}
            value={end}
            onChange={(event) => onChange({ end: event.currentTarget.value })}
          />
        </div>
      )}
      <TextAreaField
        ref={bodyRef}
        label={t('notes.body')}
        readOnly={saving}
        value={body}
        onChange={(event) => onChange({ body: event.currentTarget.value })}
        rows={2}
      />
      <div className="mrpr-note-actions">
        <Button type="submit" size="sm" tone="primary" disabled={saving || body.trim() === ''}>
          {t('notes.save')}
        </Button>
        <Button size="sm" fill="None" disabled={saving} onClick={onClose}>
          {t('notes.cancel')}
        </Button>
      </div>
      {error && (
        <p className="mrpr-status" role="alert">
          {t(`notes.${error}`)}
        </p>
      )}
    </form>
  );
}
