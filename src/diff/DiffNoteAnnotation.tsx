import { useLayoutEffect, useRef, useState } from 'react';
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
  opener?: HTMLElement;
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
  onSave,
  onClose,
}: {
  draft: DiffNoteEditorState;
  onSave: (note: DiffNote, before?: DiffNote) => Promise<WriteResult>;
  onClose: () => void;
}) {
  const t = usePluginTranslation('pull-requests');
  const [body, setBody] = useState(draft.note.body);
  const [side, setSide] = useState<DiffNoteRange['side']>(draft.note.side);
  const [start, setStart] = useState(String(draft.note.startLine));
  const [end, setEnd] = useState(String(draft.note.endLine));
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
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
          setError(t('notes.invalidRange'));
          startRef.current?.focus();
          return;
        }
        setSaving(true);
        const result = await onSave(
          { ...draft.note, ...range, codeExcerpt, body: body.trim() },
          draft.before
        );
        if (result === 'saved') onClose();
        else {
          setSaving(false);
          setError(t(result === 'changed' ? 'notes.changed' : 'notes.storageError'));
        }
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
            onChange={(event) => setSide(event.currentTarget.value === 'LEFT' ? 'LEFT' : 'RIGHT')}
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
            onChange={(event) => setStart(event.currentTarget.value)}
          />
          <TextField
            size="sm"
            label={t('notes.end')}
            inputMode="numeric"
            disabled={saving}
            value={end}
            onChange={(event) => setEnd(event.currentTarget.value)}
          />
        </div>
      )}
      <TextAreaField
        ref={bodyRef}
        label={t('notes.body')}
        readOnly={saving}
        value={body}
        onChange={(event) => setBody(event.currentTarget.value)}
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
          {error}
        </p>
      )}
    </form>
  );
}
