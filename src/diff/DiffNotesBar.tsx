import { useId, useState } from 'react';
import { usePanelFrame, usePluginTranslation, useRoomSidePanel } from '@mindroom/client-sdk/core';
import { useAppendToShownThread } from '@mindroom/client-sdk/room';
import { Button, useScreenSize } from '@mindroom/client-sdk/ui';
import { DiffNoteAnnotation, type NoteActions } from './DiffNoteAnnotation';
import { formatDiffNotes, type createDiffNoteStore, type DiffNote } from './diffNotes';

export function DiffNotesBar({
  notes,
  offDiff,
  store,
  editing,
  hasLinkedThreads,
  ...actions
}: NoteActions & {
  notes: readonly DiffNote[];
  offDiff: readonly DiffNote[];
  store: ReturnType<typeof createDiffNoteStore>;
  editing: boolean;
  hasLinkedThreads?: boolean;
}) {
  const t = usePluginTranslation('pull-requests');
  const append = useAppendToShownThread();
  const phone = useScreenSize() === 'Mobile';
  const panel = useRoomSidePanel('pull-requests', 'pull-request');
  const frame = usePanelFrame();
  const reasonId = useId();
  const offDiffId = useId();
  const [open, setOpen] = useState(true);
  const [status, setStatus] = useState<string>();
  const [feedback, setFeedback] = useState<{
    notes: typeof notes;
    result: 'copied' | 'copyFailed';
  }>();
  const message = status ?? (feedback?.notes === notes ? t(`notes.${feedback.result}`) : undefined);
  const reason = !append
    ? (phone && panel?.isOpen) || frame?.layout === 'filled'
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
            setFeedback(undefined);
            const result = store.handoff(append);
            setStatus(result && result !== 'added' ? t(`notes.${result}`) : undefined);
            // Normally the SDK cannot append with a covering panel. Only close after acceptance.
            if (result === 'added') {
              if (phone) panel?.close();
              else if (frame?.layout === 'filled') frame.setLayout('beside');
            }
          }}
        >
          {t('notes.append', { count: notes.length })}
        </Button>
        <Button
          size="sm"
          onClick={async () => {
            setStatus(undefined);
            try {
              await navigator.clipboard.writeText(formatDiffNotes(notes));
              setFeedback({ notes, result: 'copied' });
            } catch {
              setFeedback({ notes, result: 'copyFailed' });
            }
          }}
        >
          {t('notes.copy')}
        </Button>
      </div>
      {reason && (
        <p id={reasonId} className="mrpr-status">
          {t(reason)} {!append && hasLinkedThreads && t('notes.linkedHint')}
        </p>
      )}
      {message && (
        <p role="status" className="mrpr-status">
          {message}
        </p>
      )}
      {offDiff.length > 0 && (
        <>
          <Button
            size="sm"
            fill="None"
            aria-expanded={open}
            aria-controls={offDiffId}
            onClick={() => setOpen(!open)}
          >
            {t('notes.offDiff', { count: offDiff.length })}
          </Button>
          <div id={offDiffId} className="mrpr-notes-off-diff" hidden={!open}>
            {offDiff.map((note) => (
              <DiffNoteAnnotation key={note.id} note={note} offDiff {...actions} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
