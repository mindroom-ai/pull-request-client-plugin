import { useId, useRef, useState } from 'react';
import { usePanelFrame, usePluginTranslation, useRoomSidePanel } from '@mindroom/client-sdk/core';
import { useAppendToShownThread } from '@mindroom/client-sdk/room';
import { Button, TextAreaField, useScreenSize } from '@mindroom/client-sdk/ui';
import { DiffNoteAnnotation, type NoteActions } from './DiffNoteAnnotation';
import { formatDiffNotes, type createDiffNoteStore, type StoredDiffNote } from './diffNotes';

export function DiffNotesBar({
  notes,
  offDiff,
  store,
  editing,
  editDisabled,
  pending,
  onPendingChange,
  hasLinkedThreads,
  onEdit,
  onRemove,
}: NoteActions & {
  notes: readonly StoredDiffNote[];
  offDiff: readonly StoredDiffNote[];
  store: ReturnType<typeof createDiffNoteStore>;
  editing: boolean;
  editDisabled: boolean;
  pending: boolean;
  onPendingChange: (pending: boolean) => void;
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
  const busy = useRef(false);
  const [status, setStatus] = useState('');
  const [feedback, setFeedback] = useState<{ notes: typeof notes; manualText?: string }>();
  const copied = feedback?.notes === notes ? feedback : undefined;
  const ready = notes.filter((note) => !note.handingOff);
  const unavailable = !append
    ? (phone && panel?.isOpen) || frame?.layout === 'filled'
      ? 'notes.panelCovers'
      : 'notes.noComposer'
    : !navigator.locks
      ? 'notes.noLock'
      : undefined;

  const reason = unavailable ?? (editing ? 'notes.finishEditing' : undefined);

  if (notes.length === 0) return null;
  return (
    <section className="mrpr-notes-bar" aria-label={t('notes.local')}>
      <div className="mrpr-note-actions">
        <span>{t('notes.count', { count: notes.length })}</span>
        <Button
          tone="primary"
          size="sm"
          disabled={pending || !!reason || ready.length === 0}
          aria-describedby={reason ? reasonId : undefined}
          onClick={async () => {
            if (!append || reason || busy.current) return;
            busy.current = true;
            onPendingChange(true);
            setStatus('');
            setFeedback(undefined);
            const result = await store.handoff(ready, append);
            busy.current = false;
            onPendingChange(false);
            // Normally the SDK cannot append with a covering panel. Only close after acceptance.
            if (result !== 'added') setStatus(t(`notes.${result}`));
            else if (phone) panel?.close();
            else if (frame?.layout === 'filled') frame.setLayout('beside');
          }}
        >
          {t('notes.append', { count: ready.length })}
        </Button>
        <Button
          size="sm"
          disabled={pending}
          onClick={async () => {
            setStatus('');
            const text = formatDiffNotes(notes);
            try {
              await navigator.clipboard.writeText(text);
              setFeedback({ notes });
            } catch {
              setFeedback({ notes, manualText: text });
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
      {(status || copied) && (
        <p role="status" className="mrpr-status">
          {status || t(copied?.manualText === undefined ? 'notes.copied' : 'notes.manualCopy')}
        </p>
      )}
      {copied?.manualText !== undefined && (
        <TextAreaField
          label={t('notes.copy')}
          readOnly
          rows={3}
          value={copied.manualText}
          onFocus={(event) => event.currentTarget.select()}
        />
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
              <DiffNoteAnnotation
                key={note.id}
                note={note}
                offDiff
                editDisabled={editDisabled}
                onEdit={onEdit}
                onRemove={onRemove}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
