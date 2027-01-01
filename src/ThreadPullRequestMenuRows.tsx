import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePluginTranslation, useRoomSidePanel } from '@mindroom/client-sdk/core';
import { TextField } from '@mindroom/client-sdk/ui';
import { Folder, GitBranch, GitPullRequestArrow, Search } from 'lucide-react';
import { pullRequestUrl, samePullRequest, type PullRequest, type PullRequestRef } from './github';
import { middleTruncate } from './middleTruncate';
import {
  PullRequestDiffStat,
  PullRequestMetaLine,
  pullRequestChecksStatePresentation,
  RelativeTime,
  resolvePullRequestState,
  type PullRequestStateKey,
} from './presentation';
import { usePullRequestStatus } from './pullRequestStatus';
import {
  answerOf,
  BACKGROUND_READ,
  INTERACTION_MENU_STALE_MS,
  isSummaryOrChecksPart,
  NO_FOCUS_REFETCH,
  refreshPullRequestIfStale,
  unlessRefused,
  usePullRequests,
  type RefetchOptions,
} from './queries';
import { pluginRootStyle } from './theme';
import type { ThreadWorktree } from './threadPullRequests';
import { useGitHubAccess } from './token';

/** The most code points a worktree's path shows, shortened in its middle so its leaf stays. */
const PATH_MAX = 40;

// A hover shows what GitHub answered a chip, however old: only a pull request it has no answer for
// yet is asked for, so moving the pointer over cards spends none of the hourly limit. A refusal is an
// answer too: without `retryOnMount` every hover would ask again for a pull request GitHub refused,
// and the network coming back asks nothing either. (An answer the cache dropped is asked for again.)
const ANSWERED_ONLY = {
  ...NO_FOCUS_REFETCH,
  refetchOnMount: false,
  retryOnMount: false,
  refetchOnReconnect: false,
};

// How often the banner's button reads again a pull request that is still open or a draft.
const UNSETTLED_INTERVAL = 5 * 60_000;
const STALE_ON_MOUNT: RefetchOptions = {
  ...ANSWERED_ONLY,
  refetchOnMount: unlessRefused,
  refetchOnReconnect: unlessRefused,
};
const FOLLOWING: RefetchOptions = {
  ...STALE_ON_MOUNT,
  ...BACKGROUND_READ,
  refetchOnWindowFocus: unlessRefused,
  refetchInterval: (query) =>
    unlessRefused(query) && (query.state.data as PullRequest | undefined)?.state === 'open'
      ? UNSETTLED_INTERVAL
      : false,
  refetchIntervalInBackground: false,
};

/**
 * How the open thread's banner reads its pull requests: `following` for its button, which stays
 * mounted as long as the thread shows, else for its menu's rows and single-PR link hovers.
 * The menu adds background priority separately so link hover reads stay in the foreground.
 * With a token or MindRoom's connection GitHub allows 5,000 requests an hour, and a token's own
 * read of a pull request unchanged since, answered with a 304, costs none (one through MindRoom
 * is an ordinary request):
 * on mount, the menu refreshes answers at least two minutes old. Open/draft PRs also refresh on
 * menu open when their answers are at least 30 seconds old (`INTERACTION_MENU_STALE_MS`);
 * merged/closed PRs keep the two-minute mount policy. The button refreshes when the page shows
 * again and polls open/draft PRs every five minutes while visible. Anonymously, `ANSWERED_ONLY`,
 * as a hover.
 */
export function useBannerRefetch(following: boolean): RefetchOptions {
  if (useGitHubAccess().via === undefined) return ANSWERED_ONLY;
  return following ? FOLLOWING : STALE_ON_MOUNT;
}

const STATE_RANK: Record<PullRequestStateKey, number> = { open: 0, draft: 1, closed: 2, merged: 3 };

/**
 * `refs` open first, then drafts, closed and merged ones, each newest activity first; those without
 * an answer in `answers` (alongside) come last. Ties keep their order.
 */
export function orderPullRequests<T>(
  refs: readonly T[],
  answers: readonly (Pick<PullRequest, 'state' | 'draft' | 'updatedAt'> | undefined)[]
): T[] {
  const rank = (index: number) => {
    const answer = answers[index];
    return answer ? STATE_RANK[resolvePullRequestState(answer).key] : 4;
  };
  const time = (index: number) => Date.parse(answers[index]?.updatedAt ?? '') || 0;
  return refs
    .map((ref, index) => ({ ref, index }))
    .sort((a, b) => rank(a.index) - rank(b.index) || time(b.index) - time(a.index))
    .map(({ ref }) => ref);
}

function useFocusRemovalRef(key: string, onFocusedRemoval: (key: string) => void) {
  return useCallback(
    (item: HTMLElement | null) => {
      if (!item) return;
      return () => {
        if (item.ownerDocument.activeElement === item) onFocusedRemoval(key);
      };
    },
    [key, onFocusedRemoval]
  );
}

/**
 * One pull request row in a menu: opens the room side panel when available (marking the currently
 * shown pull request with `aria-current`), or falls back to an external GitHub link.
 */
function PullRequestMenuItem({
  pullRequest,
  panel,
  current,
  onClose,
  onFocusedRemoval,
  children,
}: {
  pullRequest: PullRequestRef;
  panel: ReturnType<typeof useRoomSidePanel>;
  current: PullRequestRef | undefined;
  onClose: () => void;
  onFocusedRemoval: (url: string) => void;
  children: ReactNode;
}) {
  const url = pullRequestUrl(pullRequest);
  const rowRef = useFocusRemovalRef(url, onFocusedRemoval);
  if (!panel) {
    return (
      <a
        ref={rowRef}
        role="menuitem"
        className="mrpr-thread-menu-item"
        href={url}
        target="_blank"
        rel="noreferrer"
        onClick={onClose}
      >
        {children}
      </a>
    );
  }
  return (
    <button
      ref={rowRef}
      type="button"
      role="menuitem"
      className="mrpr-thread-menu-item"
      aria-current={current && samePullRequest(current, pullRequest) ? 'true' : undefined}
      onClick={() => {
        onClose();
        panel.open({ ...pullRequest });
      }}
    >
      {children}
    </button>
  );
}

/** The menu's PRs scroll independently of its filter and worktree. */
export function ThreadPullRequestMenuRows({
  pullRequests,
  worktree,
  panel,
  current,
  onClose,
}: {
  pullRequests: readonly PullRequestRef[];
  worktree: ThreadWorktree | undefined;
  panel: ReturnType<typeof useRoomSidePanel>;
  current: PullRequestRef | undefined;
  onClose: () => void;
}) {
  const t = usePluginTranslation('pull-requests');
  const refetch = { ...useBannerRefetch(false), ...BACKGROUND_READ };
  const answers = usePullRequests(pullRequests, refetch).map(answerOf);
  const queryClient = useQueryClient();
  const access = useGitHubAccess();
  const { key, pending, via } = access;
  const urls = pullRequests.map(pullRequestUrl).join('\n');
  const refresh = useEffectEvent(() => {
    for (const ref of pullRequests) {
      refreshPullRequestIfStale(queryClient, ref, access, INTERACTION_MENU_STALE_MS, {
        openOnly: true,
        match: isSummaryOrChecksPart,
      });
    }
  });
  useEffect(() => refresh(), [key, pending, queryClient, urls, via]);
  const [search, setSearch] = useState('');
  const [showClosed, setShowClosed] = useState(false);
  const [showMerged, setShowMerged] = useState(false);
  const scaled = pullRequests.length > 6;
  const filter = scaled ? search.trim().toLowerCase() : '';
  const ordered = orderPullRequests(
    pullRequests.map((ref, index) => ({ ref, answer: answers[index] })),
    answers
  );
  const matches = filter
    ? ordered.filter(({ ref, answer }) =>
        `${ref.owner}/${ref.repo} #${ref.number} ${answer?.title ?? ''}`
          .toLowerCase()
          .includes(filter)
      )
    : ordered;
  const foldClosed = scaled && matches.some(({ answer }) => answer?.state === 'open');
  const foldMerged = scaled && matches.some(({ answer }) => answer?.state !== 'merged');
  const closed: typeof matches = [];
  const merged: typeof matches = [];
  const others: typeof matches = [];
  for (const item of matches) {
    if (foldClosed && item.answer?.state === 'closed') closed.push(item);
    else if (foldMerged && item.answer?.state === 'merged') merged.push(item);
    else others.push(item);
  }
  const filtering = Boolean(filter);
  const closedExpanded = showClosed || filtering;
  const mergedExpanded = showMerged || filtering;
  const visibleClosed = closedExpanded ? closed : [];
  const visibleMerged = mergedExpanded ? merged : [];
  const displayed = [...others, ...visibleClosed, ...visibleMerged];
  const menuContent = useRef<HTMLDivElement>(null);
  const removedFocus = useRef<string | undefined>(undefined);
  const rememberFocusedRemoval = useCallback((key: string) => {
    removedFocus.current = key;
  }, []);
  const closedRef = useFocusRemovalRef('closed', rememberFocusedRemoval);
  // Ref cleanup sees focus before removal; by layout we can focus the item that replaced it.
  useLayoutEffect(() => {
    const key = removedFocus.current;
    removedFocus.current = undefined;
    const menu = menuContent.current;
    if (!key || !menu || menu.ownerDocument.activeElement !== menu.ownerDocument.body) return;
    if (key === 'closed' && !closed.length) {
      // With no open or draft PRs, the now-unfolded closed rows come first.
      menu.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    } else if (!closedExpanded && closed.some(({ ref }) => pullRequestUrl(ref) === key)) {
      menu.querySelector<HTMLButtonElement>('[data-closed-disclosure]')?.focus();
    }
  });
  const rows = (items: typeof matches) =>
    items.map(({ ref }) => (
      <PullRequestMenuItem
        key={pullRequestUrl(ref)}
        pullRequest={ref}
        panel={panel}
        current={current}
        onClose={onClose}
        onFocusedRemoval={rememberFocusedRemoval}
      >
        <PullRequestDetails pullRequest={ref} worktreeBranch={worktree?.branch} refetch={refetch} />
      </PullRequestMenuItem>
    ));
  const disclosure = (
    state: 'closed' | 'merged',
    count: number,
    expanded: boolean,
    toggle: () => void
  ) =>
    count > 0 && (
      <button
        key={state}
        ref={state === 'closed' ? closedRef : undefined}
        data-closed-disclosure={state === 'closed' ? '' : undefined}
        type="button"
        role="menuitem"
        className="mrpr-button"
        aria-expanded={expanded}
        disabled={filtering}
        onClick={toggle}
      >
        {t(`threadPullRequests.${state}`, { count })}
      </button>
    );
  const placeholder = t('threadPullRequests.filter', { count: pullRequests.length });
  return (
    <div ref={menuContent} className="mrpr-root mrpr-details" style={pluginRootStyle()}>
      {scaled && (
        <div className="mrpr-compact-search">
          <TextField
            type="search"
            ariaLabel={placeholder}
            placeholder={placeholder}
            before={<Search size={14} aria-hidden />}
            clear={search ? { label: t('clearSearch'), onClear: () => setSearch('') } : undefined}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </div>
      )}
      <div className="mrpr-thread-menu-rows">
        {/* Keep PRs as keyed siblings so a late answer can move a visible row without remounting it. */}
        {[
          ...rows(others),
          disclosure('closed', closed.length, closedExpanded, () => setShowClosed((show) => !show)),
          ...rows(visibleClosed),
          disclosure('merged', merged.length, mergedExpanded, () => setShowMerged((show) => !show)),
          ...rows(visibleMerged),
        ]}
        {!matches.length && filter && (
          <p className="mrpr-status">{t('threadPullRequests.noMatches')}</p>
        )}
      </div>
      {worktree && (
        <div
          role="menuitem"
          aria-disabled="true"
          tabIndex={0}
          className="mrpr-thread-menu-item mrpr-thread-menu-worktree"
        >
          <WorktreeDetails
            worktree={worktree}
            showBranch={!displayed.some(({ answer }) => answer?.headRef === worktree.branch)}
          />
        </div>
      )}
    </div>
  );
}

function PullRequestDetails({
  pullRequest,
  worktreeBranch,
  refetch,
}: {
  pullRequest: PullRequestRef;
  worktreeBranch: string | undefined;
  refetch: RefetchOptions;
}) {
  const t = usePluginTranslation('pull-requests');
  // The very ref the chip asks with: the same queries, so a chip that loaded leaves nothing to ask.
  const { pr, state, checks } = usePullRequestStatus(pullRequest, refetch, true);
  const mark = checks && pullRequestChecksStatePresentation(checks);
  const StateIcon = state?.Icon ?? GitPullRequestArrow;
  return (
    <div className="mrpr-details-pull-request">
      <div className="mrpr-details-row">
        {/* Until GitHub answers, or when it refuses, the plain icon in the draft's tone. */}
        <StateIcon
          aria-hidden
          className={`mrpr-icon ${state?.toneClassName ?? 'mrpr-tone-draft'}`}
        />
        {/* As on a chip, the repository without its owner. */}
        <PullRequestMetaLine>
          <span key="number" className="mrpr-truncate">
            {t('details.pullRequest', { repository: pullRequest.repo, number: pullRequest.number })}
          </span>
          {state ? (
            // The tone colors the words through `mrpr-details-word`, in a shade text can have.
            <span key="state" className={state.toneClassName}>
              <span className="mrpr-details-word mrpr-details-state">
                {t(`state.${state.key}`)}
              </span>
            </span>
          ) : null}
          {mark ? (
            <span
              key="checks"
              className={`mrpr-state ${mark.toneClassName}`}
              title={t(`checksState.${checks}`)}
            >
              <mark.Icon aria-hidden className="mrpr-icon" />
              <span className="mrpr-details-word">{t(`details.checks.${checks}`)}</span>
            </span>
          ) : null}
        </PullRequestMetaLine>
      </div>
      {pr ? <LoadedPullRequestDetails pr={pr} here={pr.headRef === worktreeBranch} /> : null}
    </div>
  );
}

function LoadedPullRequestDetails({ pr, here }: { pr: PullRequest; here: boolean }) {
  const t = usePluginTranslation('pull-requests');
  return (
    <>
      <p className="mrpr-details-title">{pr.title}</p>
      <PullRequestMetaLine>
        {/* Without a changed line the stat draws nothing, so it is left out with its separator. */}
        {pr.additions > 0 || pr.deletions > 0 ? (
          <PullRequestDiffStat key="size" additions={pr.additions} deletions={pr.deletions} />
        ) : null}
        <span key="files">{t('code.fileCount', { count: pr.changedFiles })}</span>
        <span key="updated">
          <RelativeTime timestamp={pr.updatedAt} />
        </span>
        {here ? (
          <span key="here" className="mrpr-state mrpr-details-here">
            <Folder aria-hidden className="mrpr-icon" />
            {t('details.thisWorktree')}
          </span>
        ) : null}
      </PullRequestMetaLine>
    </>
  );
}

function WorktreeDetails({
  worktree,
  showBranch,
}: {
  worktree: ThreadWorktree;
  showBranch: boolean;
}) {
  const t = usePluginTranslation('pull-requests');
  const { path, branch } = worktree;
  return (
    <div className="mrpr-details-worktree">
      <p className="mrpr-details-label">{t('details.worktree')}</p>
      {branch && showBranch ? (
        <div className="mrpr-details-row">
          <GitBranch aria-hidden className="mrpr-icon" />
          <span className="mrpr-details-wrap">{branch}</span>
        </div>
      ) : null}
      <div className="mrpr-details-row">
        <Folder aria-hidden className="mrpr-icon" />
        <span className="mrpr-details-wrap mrpr-details-path" title={path}>
          {middleTruncate(path, PATH_MAX)}
        </span>
      </div>
    </div>
  );
}
