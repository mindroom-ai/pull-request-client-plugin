import { useId, useState } from 'react';
import { usePluginTranslation } from '@mindroom/client-sdk/core';
import { useThreadTitle } from '@mindroom/client-sdk/room';
import type { PullRequestRef } from './github';
import { NewSessionDialog } from './NewSessionDialog';
import { RelativeTime } from './presentation';
import { useOpenPullRequestSession, type PullRequestSession } from './pullRequestSessions';
import { answerOf, usePullRequest } from './queries';

function SessionRow({
  session,
  open,
}: {
  session: PullRequestSession;
  open: (roomId: string, threadId: string) => void;
}) {
  const t = usePluginTranslation('pull-requests');
  const { entry, state, activity, preview } = session;
  const title = useThreadTitle(entry.room, entry.threadId);
  return (
    <button
      className="mrpr-session-row"
      type="button"
      onClick={() => open(entry.roomId, entry.threadId)}
    >
      <span className="mrpr-pr-line">
        <strong className="mrpr-truncate" title={title}>
          {title}
        </strong>
        <span className="mrpr-badge mrpr-badge-outline mrpr-session-state">
          <span className="mrpr-session-dot" data-state={state} aria-hidden />
          {t(`prPage.status.${state}`)}
        </span>
      </span>
      {preview && (
        <span className="mrpr-status mrpr-truncate" title={preview}>
          {preview}
        </span>
      )}
      <span className="mrpr-pr-line mrpr-status">
        <span className="mrpr-linked-badge mrpr-truncate" title={entry.room.name || entry.roomId}>
          {entry.room.name || entry.roomId}
        </span>
        {activity !== 0 && <RelativeTime timestamp={new Date(activity).toISOString()} />}
      </span>
    </button>
  );
}

export function LinkedSessions({
  pullRequest,
  sessions,
}: {
  pullRequest: PullRequestRef;
  sessions: readonly PullRequestSession[];
}) {
  const t = usePluginTranslation('pull-requests');
  const heading = useId();
  const open = useOpenPullRequestSession(pullRequest);
  const [expanded, setExpanded] = useState(false);
  const [newSession, setNewSession] = useState(false);
  const resolved =
    sessions.length > 4 && sessions.some(({ resolved }) => !resolved)
      ? sessions.filter(({ resolved }) => resolved)
      : [];
  const visible = resolved.length ? sessions.filter(({ resolved }) => !resolved) : sessions;
  const rows = (entries: readonly PullRequestSession[]) =>
    entries.map((session) => (
      <SessionRow
        key={JSON.stringify([session.entry.roomId, session.entry.threadId])}
        session={session}
        open={open}
      />
    ));
  // This is inside the panel's RoomGitHub provider. It reads the answer the panel fetched.
  const pr = answerOf(usePullRequest(pullRequest, { enabled: false }));

  return (
    <section className="mrpr-session-card" aria-labelledby={heading}>
      <header className="mrpr-pr-line">
        <div className="mrpr-pr-ref">
          <h2 id={heading}>{t('prPage.sessions')}</h2>
          <span className="mrpr-badge mrpr-badge-outline">{sessions.length}</span>
        </div>
        <button
          className="mrpr-button"
          type="button"
          aria-haspopup="dialog"
          onClick={(event) => {
            event.currentTarget.focus();
            setNewSession(true);
          }}
        >
          {t('newSession.button')}
        </button>
      </header>
      <div className="mrpr-session-scroll">
        {sessions.length ? rows(visible) : <p className="mrpr-status">{t('prPage.noSessions')}</p>}
        {resolved.length > 0 && (
          <>
            <button
              className="mrpr-button"
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? t('prPage.hideResolved')
                : t('prPage.showResolved', { count: resolved.length })}
            </button>
            {expanded && rows(resolved)}
          </>
        )}
      </div>
      {newSession && (
        <NewSessionDialog
          pullRequest={pullRequest}
          title={pr?.title}
          onClose={() => setNewSession(false)}
        />
      )}
    </section>
  );
}
