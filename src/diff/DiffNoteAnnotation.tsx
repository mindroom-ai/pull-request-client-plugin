import { useLayoutEffect, useRef } from 'react';
import { usePluginTranslation } from '@mindroom/client-sdk/core';
import { Button, NativeSelect, TextAreaField, TextField } from '@mindroom/client-sdk/ui';
import type { FileDiffMetadata } from '@pierre/diffs';
import { diffNoteExcerpt, type DiffNote, type DiffNoteRange } from './diffNotes';

export type DiffNoteEditorState = Pick<
  DiffNote,
  'id' | 'path' | 'commitSha' | 'viewKind' | 'body' | 'side'
> & {
  file?: FileDiffMetadata;
  codeExcerpt?: string;
  focusRange?: boolean;
  start: string;
  end: string;
  error?: 'invalidRange' | 'storageError';
};

export type NoteActions = {
  draftId?: string;
  onEdit: (note: DiffNote, opener: HTMLElement) => void;
  onRemove: (id: string) => void;
};

export function DiffNoteAnnotation({
  note,
  offDiff,
  draftId,
  onEdit,
  onRemove,
}: NoteActions & { note: DiffNote; offDiff?: boolean }) {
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
      <div className="mrpr-note-actions">
        <Button
          fill="None"
          size="sm"
          data-note-edit={note.id}
          aria-disabled={draftId !== undefined}
          onClick={(event) => {
            if (draftId === undefined) onEdit(note, event.currentTarget);
          }}
        >
          {t('notes.edit')}
        </Button>
        <Button
          fill="None"
          size="sm"
          disabled={draftId === note.id}
          onClick={() => onRemove(note.id)}
        >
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
  onSave: (note: DiffNote) => boolean;
  onClose: () => void;
}) {
  const t = usePluginTranslation('pull-requests');
  const { id, path, commitSha, viewKind, body, side, start, end, error, file, focusRange } = draft;
  const startRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    (focusRange ? startRef.current : bodyRef.current)?.focus();
  }, [focusRange]);
  return (
    <form
      className="mrpr-note-editor"
      aria-label={t(file ? 'notes.add' : 'notes.edit')}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        onClose();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!body.trim()) return;
        const range = { side, startLine: Number(start), endLine: Number(end) };
        const codeExcerpt = file ? diffNoteExcerpt(file, range) : draft.codeExcerpt;
        if (codeExcerpt === undefined) {
          onChange({ error: 'invalidRange' });
          startRef.current?.focus();
          return;
        }
        if (onSave({ id, path, commitSha, viewKind, ...range, codeExcerpt, body: body.trim() }))
          onClose();
        else onChange({ error: 'storageError' });
      }}
    >
      <p className="mrpr-note-location" dir="auto">
        {path} · <code>{commitSha}</code>
      </p>
      {file && (
        <div className="mrpr-note-range">
          <NativeSelect
            label={t('notes.side')}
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
            value={start}
            onChange={(event) => onChange({ start: event.currentTarget.value })}
          />
          <TextField
            size="sm"
            label={t('notes.end')}
            inputMode="numeric"
            value={end}
            onChange={(event) => onChange({ end: event.currentTarget.value })}
          />
        </div>
      )}
      <TextAreaField
        ref={bodyRef}
        label={t('notes.body')}
        value={body}
        onChange={(event) => onChange({ body: event.currentTarget.value })}
        rows={2}
      />
      <div className="mrpr-note-actions">
        <Button type="submit" size="sm" tone="primary" disabled={body.trim() === ''}>
          {t('notes.save')}
        </Button>
        <Button size="sm" fill="None" onClick={onClose}>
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
