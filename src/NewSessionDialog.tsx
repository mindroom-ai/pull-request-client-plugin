import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { FocusTrap } from 'focus-trap-react';
import { Overlay, OverlayBackdrop, OverlayCenter } from 'folds';
import { X } from 'lucide-react';
import { usePluginTranslation } from '@mindroom/client-sdk/core';
import { useMatrixClient } from '@mindroom/client-sdk/matrix';
import { useThreadStatuses } from '@mindroom/client-sdk/room';
import { Dialog } from '@mindroom/client-sdk/ui';
import type { Room } from 'matrix-js-sdk';
import { pullRequestUrl, type PullRequestRef } from './github';
import {
  describeSession,
  newestSessionFirst,
  useOpenPullRequestSession,
} from './pullRequestSessions';
import {
  keyOf,
  THREAD_PULL_REQUEST_EVENT_TYPE,
  useAllLinkedPullRequests,
} from './threadPullRequests';
import { pluginRootStyle } from './theme';

const writable = (room: Room) =>
  room.getMyMembership() === 'join' && !room.isSpaceRoom() && room.maySendMessage();

export function NewSessionDialog({
  pullRequest,
  title,
  onClose,
}: {
  pullRequest: PullRequestRef;
  title?: string;
  onClose: () => void;
}) {
  const t = usePluginTranslation('pull-requests');
  const client = useMatrixClient();
  const openSession = useOpenPullRequestSession(pullRequest);
  const groups = useAllLinkedPullRequests();
  const prKey = keyOf(pullRequest);
  const linked = groups.find(({ key }) => key === prKey)?.threads ?? [];
  const statuses = useThreadStatuses(linked);
  const ranked = [
    ...new Set(
      linked
        .map((entry, i) => describeSession(entry, statuses[i]))
        .sort(newestSessionFirst)
        .map(({ entry }) => entry.roomId)
    ),
  ];
  const sameRepo = new Set(
    groups
      .filter(({ key }) => key.startsWith(prKey.slice(0, prKey.indexOf('#') + 1)))
      .flatMap(({ threads }) => threads.map(({ roomId }) => roomId))
  );
  const priorities = new Map(ranked.map((id, i) => [id, i]));
  const priority = (id: string) => priorities.get(id) ?? ranked.length + Number(!sameRepo.has(id));
  const rooms = client
    .getRooms()
    .filter(writable)
    .sort(
      (a, b) =>
        priority(a.roomId) - priority(b.roomId) ||
        a.name.localeCompare(b.name) ||
        a.roomId.localeCompare(b.roomId)
    );
  const [selected, setSelected] = useState(rooms[0]?.roomId ?? '');
  const [prompt, setPrompt] = useState('');
  const [submission, setSubmission] = useState<'idle' | 'sending' | 'failed'>('idle');
  const sending = submission === 'sending';
  const pending = useRef(false); // FocusTrap keeps the callbacks passed when it mounts.
  const roomId = rooms.find((room) => room.roomId === selected)?.roomId ?? rooms[0]?.roomId ?? '';
  const heading = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (submission === 'failed') field.current?.focus();
  }, [submission]);

  const dismiss = () => {
    if (pending.current) return false;
    onClose();
    return true;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || !roomId || pending.current) return;
    const room = client.getRoom(roomId);
    if (!room || !writable(room)) {
      setSubmission('failed');
      return;
    }
    pending.current = true;
    setSubmission('sending');
    const url = pullRequestUrl(pullRequest);
    // #420 is not a mention of #42, but a link to #42's files or a comment still is.
    const alreadyLinked = trimmed
      .split(url)
      .slice(1)
      .some((tail) => !/^[\w%]/.test(tail));
    let eventId: string | undefined;
    try {
      const response = await client.sendTextMessage(
        roomId,
        alreadyLinked ? trimmed : `${url}\n\n${trimmed}`
      );
      eventId = response?.event_id;
    } catch {
      pending.current = false;
      if (mounted.current) setSubmission('failed');
      return;
    }
    try {
      const userId = client.getUserId();
      if (
        eventId &&
        userId &&
        room.currentState.maySendStateEvent(THREAD_PULL_REQUEST_EVENT_TYPE, userId)
      ) {
        await client.sendStateEvent(
          roomId,
          THREAD_PULL_REQUEST_EVENT_TYPE,
          { url, set_at: new Date().toISOString() },
          JSON.stringify([eventId, prKey])
        );
      }
    } catch {
      // The message was sent. Its URL is still in the thread even without a link state event.
    }
    if (!mounted.current) return;
    onClose();
    if (eventId) openSession(roomId, eventId);
  };

  return (
    <Overlay open backdrop={<OverlayBackdrop />}>
      <OverlayCenter>
        <FocusTrap
          focusTrapOptions={{
            initialFocus: () => (roomId ? field.current! : close.current!),
            fallbackFocus: () => dialog.current!,
            escapeDeactivates: dismiss,
            clickOutsideDeactivates: dismiss,
          }}
        >
          <Dialog
            ref={dialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby={heading}
            tabIndex={-1}
            className="mrpr-root mrpr-dialog mrpr-session-dialog"
            style={pluginRootStyle()}
          >
            <header className="mrpr-pr-line">
              <h2 id={heading} className="mrpr-dialog-title">
                {t('newSession.title', pullRequest)}
              </h2>
              <button
                ref={close}
                type="button"
                className="mrpr-button"
                disabled={sending}
                aria-label={t('newSession.close')}
                onClick={onClose}
              >
                <X className="mrpr-button-icon" aria-hidden />
              </button>
            </header>
            {title && <p className="mrpr-status">{title}</p>}
            <form onSubmit={(event) => void submit(event)}>
              <label>
                {t('newSession.room')}
                <select
                  className="mrpr-input"
                  value={roomId}
                  disabled={sending || !roomId}
                  onChange={(event) => setSelected(event.currentTarget.value)}
                >
                  {rooms.map(({ roomId, name }) => (
                    <option key={roomId} value={roomId}>
                      {priorities.has(roomId)
                        ? t('newSession.linkedRoom', { name: name || roomId })
                        : name || roomId}
                    </option>
                  ))}
                </select>
              </label>
              {!roomId && <p className="mrpr-status">{t('newSession.noRooms')}</p>}
              <label>
                {t('newSession.prompt')}
                <textarea
                  ref={field}
                  className="mrpr-input"
                  value={prompt}
                  rows={4}
                  disabled={sending || !roomId}
                  onChange={(event) => setPrompt(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      (event.metaKey || event.ctrlKey) &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
              </label>
              {submission === 'failed' && (
                <p className="mrpr-status" role="alert">
                  {t('newSession.failed')}
                </p>
              )}
              <button
                className="mrpr-button mrpr-button-primary"
                type="submit"
                disabled={sending || !roomId || !prompt.trim()}
              >
                {t(sending ? 'newSession.sending' : 'newSession.start')}
              </button>
            </form>
          </Dialog>
        </FocusTrap>
      </OverlayCenter>
    </Overlay>
  );
}
