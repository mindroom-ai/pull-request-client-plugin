// Ported from T3 Code (https://github.com/pingdotgg/t3code, apps/web/src/components/pullRequest/PullRequestLinkPreview.tsx at 8ab427c6), MIT, Copyright (c) 2026 T3 Tools Inc. See NOTICE.
// The card a pull request link in a message opens: the app draws its glass menu around this, and
// the card draws the pull request's summary and its actions as menu rows.
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Icons } from 'folds';
import {
  useRoomSidePanel,
  usePluginTranslation,
  type MessageLinkCardProps,
  type MessageLinkHoverCardProps,
} from '@mindroom/client-sdk/core';
import { MenuEntry, MenuGroup } from '@mindroom/client-sdk/ui';
import { parsePullRequestUrl } from './github';
import { GitHubErrorState } from './GitHubErrorState';
import {
  PullRequestActorAvatar,
  PullRequestDiffStat,
  PullRequestMetaLine,
  RelativeTime,
  pullRequestChecksStatePresentation,
} from './presentation';
import { LinkedThreads } from './LinkedThreads';
import { usePullRequestStatus } from './pullRequestStatus';
import {
  INTERACTION_HOVER_STALE_MS,
  INTERACTION_OPEN_STALE_MS,
  isSummaryOrChecksPart,
  refreshPullRequestIfStale,
} from './queries';
import { usePullRequestLinkedThreads } from './threadPullRequests';
import { useBannerRefetch } from './ThreadPullRequestMenuRows';
import { pluginRootStyle } from './theme';
import { RoomGitHub, useGitHubAccess } from './token';

const parse = (href: string) => {
  try {
    return parsePullRequestUrl(new URL(href));
  } catch {
    return undefined;
  }
};

export function PullRequestCard(props: MessageLinkCardProps) {
  return (
    <RoomGitHub roomId={props.roomId}>
      <Card {...props} />
    </RoomGitHub>
  );
}

export function PullRequestLinkHoverCard(props: MessageLinkHoverCardProps) {
  return (
    <RoomGitHub roomId={props.roomId}>
      <Card {...props} hover />
    </RoomGitHub>
  );
}

function Card({ href, roomId, close, hover }: MessageLinkHoverCardProps & { hover?: boolean }) {
  const t = usePluginTranslation('pull-requests');
  const ref = useMemo(() => parse(href), [href]);
  const hoverRefetch = useBannerRefetch(false);
  const { pr, state, checks, error, retry } = usePullRequestStatus(
    ref,
    hover ? hoverRefetch : {},
    true
  );
  const linked = usePullRequestLinkedThreads(ref, roomId);
  const panel = useRoomSidePanel('pull-requests', 'pull-request');
  const [copied, setCopied] = useState(false);
  const queryClient = useQueryClient();
  const access = useGitHubAccess();
  useEffect(() => {
    if (!ref) return;
    refreshPullRequestIfStale(
      queryClient,
      ref,
      access,
      hover ? INTERACTION_HOVER_STALE_MS : INTERACTION_OPEN_STALE_MS,
      { openOnly: hover, match: isSummaryOrChecksPart }
    );
  }, [access, hover, queryClient, ref]);
  if (!ref) return null;
  const mark = checks && pullRequestChecksStatePresentation(checks);

  const copy = async () => {
    // A page without a clipboard (an insecure context) leaves the row as it was.
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(href);
      setCopied(true);
    } catch {
      // The browser refused the clipboard; the row stays as it was.
    }
  };

  return (
    <div className="mrpr-root mrpr-card-shell" style={pluginRootStyle()}>
      <div className="mrpr-card-summary">
        <PullRequestMetaLine>
          <span key="ref" className="mrpr-meta">
            <span className="mrpr-truncate">
              {ref.owner}/{ref.repo}
            </span>
            <span className="mrpr-shrink-0">#{ref.number}</span>
          </span>
          {state && (
            <span key="state" className="mrpr-state">
              <state.Icon aria-hidden className={`mrpr-icon ${state.toneClassName}`} />
              {t(`state.${state.key}`)}
            </span>
          )}
        </PullRequestMetaLine>
        {pr ? (
          <>
            <p className="mrpr-title">{pr.title}</p>
            {mark && (
              <span className="mrpr-meta mrpr-card-checks">
                <mark.Icon aria-hidden className={`mrpr-icon ${mark.toneClassName}`} />
                {t(`details.checks.${checks}`)}
              </span>
            )}
            <PullRequestMetaLine>
              {pr.additions || pr.deletions ? (
                <PullRequestDiffStat key="diff" additions={pr.additions} deletions={pr.deletions} />
              ) : null}
              <span key="files">{t('code.fileCount', { count: pr.changedFiles })}</span>
              {pr.updatedAt && <RelativeTime key="updated" timestamp={pr.updatedAt} />}
            </PullRequestMetaLine>
            <div className="mrpr-author">
              <PullRequestMetaLine>
                <span key="author" className="mrpr-author-name">
                  <PullRequestActorAvatar actor={pr.author} />
                  <span className="mrpr-truncate">{pr.author?.login ?? t('ghost')}</span>
                </span>
                <span key="opened" className="mrpr-shrink-0">
                  <RelativeTime timestamp={pr.createdAt} label={(time) => t('opened', { time })} />
                </span>
              </PullRequestMetaLine>
            </div>
          </>
        ) : null}
        {error ? (
          <GitHubErrorState error={error} onRetry={retry} />
        ) : !pr ? (
          <p className="mrpr-status">{t('loading')}</p>
        ) : null}
      </div>
      {panel && (
        <MenuGroup>
          <MenuEntry
            label={t('openInSidePanel')}
            icon={Icons.Code}
            onSelect={() => {
              panel.open(ref);
              refreshPullRequestIfStale(queryClient, ref, access, INTERACTION_OPEN_STALE_MS);
              close?.();
            }}
          />
        </MenuGroup>
      )}
      <div className="mrpr-card-threads">
        <p className="mrpr-linked-label">{t('linkedThreads.heading')}</p>
        <LinkedThreads threads={linked} close={close} menu={!hover} />
      </div>
      <MenuGroup>
        <MenuEntry
          label={t('openOnGitHub')}
          icon={Icons.External}
          onSelect={() => {
            window.open(href, '_blank', 'noopener,noreferrer');
            close?.();
          }}
        />
        <MenuEntry
          label={copied ? t('copied') : t('copyLink')}
          icon={copied ? Icons.Check : Icons.Link}
          onSelect={() => void copy()}
        />
      </MenuGroup>
    </div>
  );
}
