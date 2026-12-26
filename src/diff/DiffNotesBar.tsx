import { useId, useState } from 'react';
import { usePanelFrame, usePluginTranslation } from '@mindroom/client-sdk/core';
import { useAppendToShownThread } from '@mindroom/client-sdk/room';
import { Button, TextAreaField, useScreenSize } from '@mindroom/client-sdk/ui';
import { DiffNoteAnnotation, type NoteActions } from './DiffNoteAnnotation';
import { formatDiffNotes, type createDiffNoteStore, type DiffNote } from './diffNotes';

export function DiffNotesBar({
  notes,
  offDiff,
  store,
  editing,
  ...actions
}: NoteActions & {
  notes: readonly DiffNote[];
  offDiff: readonly DiffNote[];
  store: ReturnType<typeof createDiffNoteStore>;
  editing: boolean;
}) {
  const t = usePluginTranslation('pull-requests');
  const append = useAppendToShownThread();
  const phone = useScreenSize() === 'Mobile';
  const frame = usePanelFrame();
  const reasonId = useId();
  const [feedback, setFeedback] = useState<{
    result: 'refused' | 'cleanupError' | 'copied' | 'copyFailed';
    batch: typeof notes;
  }>();
  const current = feedback?.batch === notes ? feedback.result : undefined;
  const reason = !append
    ? phone || frame?.layout === 'filled'
      ? 'notes.panelCovers'
      : 'notes.noComposer'
    : editing
      ? 'notes.finishEditing'
      : undefined;

  if (notes.length === 0) return null;
  return (
    <section className="mrpr-notes-bar" aria-label={t('notes.local')}>
      <div className="mrpr-note-actions">
        <span>{t('notes.count', { count: notes.length })}</span>
        <Button
          tone="primary"
          size="sm"
          disabled={!!reason}
          aria-describedby={reason ? reasonId : undefined}
          onClick={() => {
            if (!append || editing) return;
            const result = store.handoff(append);
            setFeedback(result && result !== 'added' ? { result, batch: notes } : undefined);
          }}
        >
          {t('notes.append', { count: notes.length })}
        </Button>
        <Button
          size="sm"
          onClick={async () => {
            setFeedback(undefined);
            try {
              await navigator.clipboard.writeText(formatDiffNotes(notes));
              setFeedback({ batch: notes, result: 'copied' });
            } catch {
              setFeedback({ batch: notes, result: 'copyFailed' });
            }
          }}
        >
          {t('notes.copy')}
        </Button>
      </div>
      {reason && (
        <p id={reasonId} className="mrpr-status">
          {t(reason)}
        </p>
      )}
      {current && (
        <p role="status" className="mrpr-status">
          {t(`notes.${current}`)}
        </p>
      )}
      {current === 'copyFailed' && (
        <TextAreaField label={t('notes.copyText')} value={formatDiffNotes(notes)} readOnly />
      )}
      {offDiff.length > 0 && (
        <details className="mrpr-notes-off-diff" open>
          <summary>{t('notes.offDiff', { count: offDiff.length })}</summary>
          {offDiff.map((note) => (
            <DiffNoteAnnotation key={note.id} note={note} offDiff {...actions} />
          ))}
        </details>
      )}
    </section>
  );
}
