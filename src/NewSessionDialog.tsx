import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { FocusTrap } from 'focus-trap-react';
import { Overlay, OverlayBackdrop, OverlayCenter } from 'folds';
import { X } from 'lucide-react';
import { usePluginTranslation } from '@mindroom/client-sdk/core';
import { useMatrixClient } from '@mindroom/client-sdk/matrix';
import { useThreadStatuses } from '@mindroom/client-sdk/room';
import { Dialog } from '@mindroom/client-sdk/ui';
import { EventStatus, EventType, type MatrixClient, type Room } from 'matrix-js-sdk';
import { pullRequestUrl, type PullRequestRef } from './github';
import {
  describeSession,
  newestSessionFirst,
  useOpenPullRequestSession,
} from './pullRequestSessions';
import {
  isWritableSessionRoom,
  keyOf,
  THREAD_PULL_REQUEST_EVENT_TYPE,
  useAllLinkedPullRequests,
  useWritableSessionRooms,
  type LinkedThread,
} from './threadPullRequests';
import { pluginRootStyle } from './theme';

const NO_LINKED_THREADS: readonly LinkedThread[] = [];

// Only the root message is safe for sharing a PR URL in an encrypted room.
const canLink = (room: Room, userId: string) =>
  !room.hasEncryptionStateEvent?.() &&
  !room.currentState.getStateEvents(EventType.RoomEncryption, '') &&
  room.currentState.maySendStateEvent(THREAD_PULL_REQUEST_EVENT_TYPE, userId);

async function recordLink(client: MatrixClient, room: Room, eventId: string, pr: PullRequestRef) {
  try {
    const userId = client.getSafeUserId();
    // Rust crypto may remember encryption even when the live room state doesn't.
    if (await client.getCrypto()?.isEncryptionEnabledInRoom(room.roomId)) return;
    if (!canLink(room, userId)) return;
    await client.sendStateEvent(
      room.roomId,
      THREAD_PULL_REQUEST_EVENT_TYPE,
      { url: pullRequestUrl(pr), set_at: new Date().toISOString(), set_by: userId },
      JSON.stringify([eventId, keyOf(pr)])
    );
  } catch {
    // An encryption lookup failure also skips the state write. The sent message has the URL.
  }
}

function duplicates(labels: readonly string[]) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) repeated.add(label);
    seen.add(label);
  }
  return repeated;
}

function roomOptionNames(
  rooms: readonly Room[],
  withAddress: (name: string, address: string) => string
) {
  const names = rooms.map((room) => room.name || room.roomId);
  const repeatedNames = duplicates(names);
  const labels = names.map((name, i) =>
    repeatedNames.has(name)
      ? withAddress(name, rooms[i].getCanonicalAlias() || rooms[i].roomId)
      : name
  );
  const repeatedLabels = duplicates(labels);
  return new Map(
    rooms.map(({ roomId }, i) => [
      roomId,
      repeatedLabels.has(labels[i]) ? withAddress(labels[i], roomId) : labels[i],
    ])
  );
}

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
  const linked = useMemo(
    () => groups.find(({ key }) => key === prKey)?.threads ?? NO_LINKED_THREADS,
    [groups, prKey]
  );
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
  const writableRooms = useWritableSessionRooms();
  const names = useMemo(
    () =>
      roomOptionNames(writableRooms, (name, address) =>
        t('newSession.roomWithAddress', { name, address })
      ),
    [t, writableRooms]
  );
  const rooms = [...writableRooms].sort(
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
  const selectedRoom = rooms.find((room) => room.roomId === selected);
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
    if (!trimmed || !selectedRoom || pending.current) return;
    const roomId = selectedRoom.roomId;
    const room = client.getRoom(roomId);
    if (!room || !isWritableSessionRoom(room)) return;
    pending.current = true;
    setSubmission('sending');
    const url = pullRequestUrl(pullRequest);
    // #420 is not a mention of #42, but a link to #42's files or a comment still is.
    const alreadyLinked = trimmed
      .split(url)
      .slice(1)
      .some((tail) => !/^[\w%]/.test(tail));
    const txnId = client.makeTxnId();
    let eventId: string | undefined;
    try {
      const response = await client.sendTextMessage(
        roomId,
        null, // A body starting with `$` otherwise looks like a thread ID to the SDK.
        alreadyLinked ? trimmed : `${trimmed}\n\n${url}`,
        txnId
      );
      eventId = response?.event_id;
    } catch {
      const echo = room.getEventForTxnId(txnId);
      if (echo?.status === EventStatus.NOT_SENT) client.cancelPendingEvent(echo);
      pending.current = false;
      if (mounted.current) setSubmission('failed');
      return;
    }
    if (eventId) void recordLink(client, room, eventId, pullRequest);
    if (!mounted.current) return;
    onClose();
    if (eventId) openSession(roomId, eventId);
  };

  return (
    <Overlay open backdrop={<OverlayBackdrop />}>
      <OverlayCenter>
        <FocusTrap
          focusTrapOptions={{
            initialFocus: () => (rooms.length ? field.current! : close.current!),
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
                  value={selectedRoom?.roomId ?? ''}
                  disabled={sending || !rooms.length}
                  onChange={(event) => setSelected(event.currentTarget.value)}
                >
                  {!selectedRoom && (
                    <option value="" disabled>
                      {t('newSession.chooseRoom')}
                    </option>
                  )}
                  {rooms.map(({ roomId, name }) => (
                    <option key={roomId} value={roomId}>
                      {priorities.has(roomId)
                        ? t('newSession.linkedRoom', { name: names.get(roomId) ?? name })
                        : (names.get(roomId) ?? name)}
                    </option>
                  ))}
                </select>
              </label>
              {selected && !selectedRoom && (
                <p className="mrpr-status" role="alert">
                  {t('newSession.roomUnavailable')}
                </p>
              )}
              {!rooms.length && <p className="mrpr-status">{t('newSession.noRooms')}</p>}
              <label>
                {t('newSession.prompt')}
                <textarea
                  ref={field}
                  className="mrpr-input"
                  value={prompt}
                  rows={4}
                  disabled={sending || (!rooms.length && !selected)}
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
              {selectedRoom && !canLink(selectedRoom, client.getSafeUserId()) && (
                <p className="mrpr-status">{t('newSession.messageLinkOnly')}</p>
              )}
              <button
                className="mrpr-button mrpr-button-primary"
                type="submit"
                disabled={sending || !selectedRoom || !prompt.trim()}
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
