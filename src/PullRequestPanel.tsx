// Ported from T3 Code (https://github.com/pingdotgg/t3code, apps/web/src/components/pullRequest/PullRequestDetailLayout.tsx and PullRequestDetailCrumbs.tsx at 8ab427c6), MIT, Copyright (c) 2026 T3 Tools Inc. See NOTICE.
// The side panel: the header of the pull request a link opened, then its Summary and its Code.
// It shows its own name and header controls (`title: 'own'`, `frameControls: 'own'`), so the room
// draws no title row or open frame strip around it.
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { IconButton as PlainIconButton } from 'folds';
import { ArrowLeft, ChevronDown, ChevronUp, FileDiff, LoaderCircle } from 'lucide-react';
import { usePanelFrame, usePluginTranslation } from '@mindroom/client-sdk/core';
import { IconTooltip } from '@mindroom/client-sdk/ui';
import { useHeaderActions } from './actions/HeaderActions';
import { usePullRequestActions } from './actions/usePullRequestActions';
import { CodeTab, type ListState } from './CodeTab';
import { BaseBranch } from './detail/BaseBranch';
import { ChangeBreakdownStat } from './detail/ChangeBreakdownStat';
import { ChecksStatusLine } from './detail/ChecksStatusLine';
import { baseFreshness, commitsCut } from './detail/detail.logic';
import { SummaryTab } from './detail/SummaryTab';
import { TimelineTab } from './detail/TimelineTab';
import {
  parsePullRequestUrl,
  pullRequestUrl,
  type PullRequest,
  type PullRequestRef,
} from './github';
import { GitHubErrorState, useErrorTokenReason } from './GitHubErrorState';
import { PanelControlPill } from './PanelControlPill';
import { LinkedThreads, PanelLinkedThreadsButton } from './LinkedThreads';
import { keyOf, usePullRequestLinkedThreads } from './threadPullRequests';
import {
  PullRequestActorLabel,
  PullRequestMetaLine,
  RelativeTime,
  resolvePullRequestState,
} from './presentation';
import {
  INTERACTION_HOVER_STALE_MS,
  INTERACTION_OPEN_STALE_MS,
  refreshPullRequestIfStale,
  useBehindBy,
  useCommits,
  usePullRequest,
  usePullRequestFiles,
  useReviewComments,
} from './queries';
import { buildReviewThreads } from './reviewThreads';
import { clearShownPullRequest, setShownPullRequest } from './shownPullRequest';
import { pluginRootStyle } from './theme';
import {
  PanelTokenFormContext,
  GitHubServerContext,
  RemovedTokenNote,
  usePlaceFocus,
  RemovedTokenProvider,
  RoomGitHub,
  TokenForm,
  type TokenFormReason,
  useGitHubAccess,
  useGitHubToken,
  usePanelTokenForm,
} from './token';

const TABS = ['summary', 'timeline', 'code'] as const;
type Tab = (typeof TABS)[number];
// Chat gives each signed-in session its own query client.
const lastTabs = new WeakMap<QueryClient, Map<string, Tab>>();

/** The pull request a side panel request names, or undefined for anything that is not one. */
function readRequest(request: unknown): PullRequestRef | undefined {
  if (typeof request !== 'object' || request === null) return undefined;
  const { owner, repo, number } = request as Record<string, unknown>;
  if (typeof owner !== 'string' || typeof repo !== 'string' || typeof number !== 'number') {
    return undefined;
  }
  try {
    const parsed = parsePullRequestUrl(new URL(pullRequestUrl({ owner, repo, number })));
    // The URL parser resolves dot segments, so "../x" would name another repository; the request
    // counts only when it comes out as it went in.
    return parsed?.owner === owner && parsed.repo === repo && parsed.number === number
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

type Order = 'newest' | 'oldest';

function TabBar({
  value,
  onChange,
  end,
}: {
  value: Tab;
  onChange: (tab: Tab) => void;
  /** What the bar shows after the tabs. */
  end: ReactNode;
}) {
  const t = usePluginTranslation('pull-requests');
  const barRef = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const rtl = barRef.current ? getComputedStyle(barRef.current).direction === 'rtl' : false;
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = rtl ? 'ArrowRight' : 'ArrowLeft';
    if (event.key !== forward && event.key !== backward) return;
    event.preventDefault();
    const step = event.key === forward ? 1 : -1;
    const next = TABS[(TABS.indexOf(value) + step + TABS.length) % TABS.length] ?? value;
    onChange(next);
    barRef.current?.querySelector<HTMLElement>(`#mrpr-tab-${next}`)?.focus();
  };
  return (
    <div className="mrpr-tabbar">
      <div ref={barRef} className="mrpr-tabs" role="tablist" onKeyDown={onKeyDown}>
        {TABS.map((tab) => (
          <button
            key={tab}
            id={`mrpr-tab-${tab}`}
            className="mrpr-tab"
            type="button"
            role="tab"
            aria-selected={tab === value}
            aria-controls={`mrpr-tabpanel-${tab}`}
            tabIndex={tab === value ? 0 : -1}
            onClick={() => onChange(tab)}
          >
            {t(`tab.${tab}`)}
          </button>
        ))}
      </div>
      <div className="mrpr-tabbar-end">{end}</div>
    </div>
  );
}

/** The box that scrolls the panel's content below the top bar. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  return element.closest<HTMLElement>('.mrpr-panel-body');
}

/**
 * Whether the header has scrolled out of view at the top of the panel's body, while `watches`:
 * one observer of the header against `.mrpr-panel-body`, with no scroll listener.
 */
function useScrolledAway(header: RefObject<HTMLElement | null>, watches: boolean): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    const element = header.current;
    if (!watches || !element || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setAway(!entry.isIntersecting);
      },
      { root: scrollerOf(element), rootMargin: '0px' }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [header, watches]);
  // Unwatched, it starts again from the header in view.
  useEffect(() => {
    if (!watches) setAway(false);
  }, [watches]);
  return watches && away;
}

/**
 * The pull request's header, top to bottom: the top row (state, repository, number, badges, More
 * actions and Close), the title, the author and changes, the branches with the primary control,
 * and the lines of what runs. In the tabs that scroll with it (`scrolls`), once it is out of view
 * the top row stays as a bar with the number and title, which scrolls back up to it; on the Code
 * tab it starts expanded and collapses into that bar in place.
 */
function Header({
  pr,
  pullRequestRef: ref,
  state,
  actions,
  freshness,
  refreshing,
  scrolls,
  barSwapElement,
  barActionsElement,
  onUseToken,
  onForgetToken,
}: {
  pr: PullRequest;
  pullRequestRef: PullRequestRef;
  state: NonNullable<ReturnType<typeof resolvePullRequestState>>;
  actions: ReturnType<typeof usePullRequestActions>;
  freshness: ReturnType<typeof baseFreshness>;
  refreshing: boolean;
  scrolls: boolean;
  barSwapElement: HTMLSpanElement | null;
  barActionsElement: HTMLSpanElement | null;
  onUseToken?: () => void;
  onForgetToken?: () => void;
}) {
  const t = usePluginTranslation('pull-requests');
  const headerId = useId();
  const headerRef = useRef<HTMLDivElement>(null);
  const hideRef = useRef<HTMLButtonElement | null>(null);
  const { control, menu, lines, holds } = useHeaderActions({
    pullRequestRef: ref,
    pullRequest: pr,
    actions,
    checkout: `gh pr checkout ${ref.number} -R ${ref.owner}/${ref.repo}`,
    onUseToken,
    onForgetToken,
  });
  const scrolledAway = useScrolledAway(headerRef, scrolls && !holds);
  // On the Code tab the header starts expanded; collapsing it stays until switching tabs or pull requests.
  const codeScope = scrolls ? '' : pullRequestUrl(ref);
  const [collapsedScope, setCollapsedScope] = useState('');
  if (collapsedScope && collapsedScope !== codeScope) setCollapsedScope('');
  const codeHeaderCollapsed = !scrolls && collapsedScope === codeScope;
  const collapsed = !holds && (scrolls ? scrolledAway : codeHeaderCollapsed);
  // Focus handoff across collapse/expand transitions: read active focus while the outgoing element
  // is still mounted, then move focus once the new state commits.
  const shown = useRef(collapsed);
  const pendingFocus = useRef<'title' | 'swap' | null>(null);
  const swapFocus = useRef(false);
  if (shown.current !== collapsed) {
    const active = document.activeElement;
    swapFocus.current =
      (barSwapElement?.contains(active) ?? false) ||
      (!scrolls &&
        collapsed &&
        ((headerRef.current?.contains(active) ?? false) ||
          (hideRef.current?.contains(active) ?? false)));
  } else {
    pendingFocus.current = null;
    swapFocus.current = false;
  }
  // A hold that starts while the header is out of view, as from the bar's More actions, and a
  // line that comes under it while it holds (what a merge started at the top came to, after a
  // scroll), bring the header and its line back into view.
  useLayoutEffect(() => {
    const header = headerRef.current;
    const scroller = header && scrollerOf(header);
    if (!scrolls || !holds || !header || !scroller) return;
    if (
      shown.current ||
      header.getBoundingClientRect().bottom <= scroller.getBoundingClientRect().top
    ) {
      scroller.scrollTo?.({ top: 0 });
    }
  }, [scrolls, holds, actions.result]);
  useLayoutEffect(() => {
    shown.current = collapsed;
    const target = pendingFocus.current ?? (swapFocus.current ? 'swap' : null);
    pendingFocus.current = null;
    swapFocus.current = false;
    const next =
      target === 'title' && !collapsed
        ? headerRef.current?.querySelector<HTMLElement>('.mrpr-panel-title')
        : target === 'swap'
          ? barSwapElement?.querySelector<HTMLElement>('[data-mrpr-swap-focus]')
          : null;
    next?.focus({ preventScroll: true });
  }, [barSwapElement, collapsed]);
  const forkOwner =
    pr.headRepo && pr.headRepo !== pr.baseRepo ? pr.headRepo.split('/')[0] : undefined;
  const showDetails = () => {
    if (!scrolls) {
      pendingFocus.current = 'title';
      setCollapsedScope('');
      return;
    }
    const header = headerRef.current;
    const scroller = header && scrollerOf(header);
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    scroller?.scrollTo?.({ top: 0, behavior: still ? 'auto' : 'smooth' });
    header?.querySelector<HTMLElement>('.mrpr-panel-title')?.focus({ preventScroll: true });
  };
  const hideDetails = () => {
    pendingFocus.current = 'swap';
    setCollapsedScope(codeScope);
  };
  const stateIcon = <state.Icon aria-hidden className={`mrpr-icon ${state.toneClassName}`} />;
  const autoMergeBadge = pr.autoMerge ? (
    <span className="mrpr-badge mrpr-badge-outline mrpr-shrink-0">
      {t('badge.autoMerge', { method: pr.autoMerge.method })}
    </span>
  ) : null;
  const barSwap = collapsed ? (
    <button
      type="button"
      className="mrpr-bar-details"
      aria-label={t('showDetails', { number: ref.number, title: pr.title })}
      aria-expanded={scrolls ? undefined : false}
      aria-controls={scrolls ? undefined : headerId}
      data-mrpr-swap-focus
      onClick={showDetails}
    >
      {stateIcon}
      <span className={`mrpr-shrink-0 ${state.toneClassName}`}>#{ref.number}</span>
      {autoMergeBadge}
      <span className="mrpr-truncate mrpr-bar-title">{pr.title}</span>
      {scrolls ? null : <ChevronDown aria-hidden className="mrpr-icon mrpr-shrink-0" />}
    </button>
  ) : (
    <>
      {stateIcon}
      <a
        className="mrpr-crumb-link mrpr-truncate"
        href={`https://github.com/${ref.owner}/${ref.repo}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        {ref.owner}/{ref.repo}
      </a>
      <a
        className={`mrpr-crumb-link mrpr-shrink-0 ${state.toneClassName}`}
        href={pr.url}
        target="_blank"
        rel="noopener noreferrer"
        data-mrpr-swap-focus
      >
        #{ref.number}
      </a>
      <span className="mrpr-badges">
        {state.key === 'open' ? null : (
          <span className={`mrpr-badge mrpr-badge-state ${state.toneClassName}`}>
            {t(`state.${state.key}`)}
          </span>
        )}
        {autoMergeBadge}
      </span>
    </>
  );
  const barActions = (
    <>
      {!scrolls && !collapsed && !holds ? (
        <IconTooltip label={t('hideDetails')} align="End">
          {(triggerRef) => (
            <PlainIconButton
              ref={(node: HTMLButtonElement | null) => {
                triggerRef(node);
                hideRef.current = node;
              }}
              size="300"
              radii="300"
              variant="Surface"
              fill="None"
              className="mrpr-header-more"
              aria-label={t('hideDetails')}
              aria-expanded
              aria-controls={headerId}
              onClick={hideDetails}
            >
              <ChevronUp aria-hidden className="mrpr-button-icon" />
            </PlainIconButton>
          )}
        </IconTooltip>
      ) : null}
      {menu}
    </>
  );
  return (
    <>
      {barSwapElement && createPortal(barSwap, barSwapElement)}
      {barActionsElement && createPortal(barActions, barActionsElement)}
      <div
        ref={headerRef}
        id={headerId}
        className={!scrolls && collapsed ? 'mrpr-header mrpr-header-collapsed' : 'mrpr-header'}
      >
        <h2 className="mrpr-panel-title" tabIndex={-1}>
          {pr.title}
        </h2>
        <div className="mrpr-panel-meta">
          <PullRequestMetaLine>
            <PullRequestActorLabel key="author" actor={pr.author} profileUrl={pr.author?.url} />
            <span
              key="updated"
              className="mrpr-panel-updated"
              data-refreshing={refreshing ? 'true' : undefined}
              title={refreshing ? t('refreshing') : undefined}
            >
              <RelativeTime timestamp={pr.updatedAt} label={(time) => t('updated', { time })} />
              {refreshing && (
                <LoaderCircle
                  aria-hidden
                  className="mrpr-icon mrpr-spin mrpr-tone-muted mrpr-refresh-icon"
                />
              )}
            </span>
          </PullRequestMetaLine>
          <span className="mrpr-counts">
            <span className="mrpr-file-count">
              <FileDiff aria-hidden className="mrpr-arrow mrpr-file-icon" />
              {t('code.fileCount', { count: pr.changedFiles })}
            </span>
            <ChangeBreakdownStat
              pullRequestRef={ref}
              additions={pr.additions}
              deletions={pr.deletions}
            />
          </span>
        </div>
        <div className="mrpr-branches">
          <span className="mrpr-refs">
            <BaseBranch
              baseBranch={pr.baseRef}
              headBranch={pr.headRef}
              freshness={freshness}
              // As T3 Code: an update only for a branch GitHub found mergeable, not while it
              // still computes that (null) nor for one that conflicts.
              onUpdate={
                actions.repo?.canWrite && pr.mergeable === true
                  ? (action) => actions.perform(action)
                  : undefined
              }
              updating={actions.pending !== null}
            />
            <ArrowLeft aria-label={t('receivesChanges')} className="mrpr-arrow mrpr-arrow-back" />
            <span className="mrpr-truncate">
              {forkOwner ? `${forkOwner}:${pr.headRef}` : pr.headRef}
            </span>
          </span>
          {control}
        </div>
        <div className="mrpr-header-lines">{lines}</div>
      </div>
    </>
  );
}

/** What the Code tab is told of a list a query loads: its items, else its error and a retry. */
function listState<T>(
  items: T[] | undefined,
  query: { isError: boolean; error: unknown; refetch: () => Promise<unknown> }
): ListState<T> {
  if (items) return { status: 'success', items };
  if (query.isError) {
    return { status: 'error', error: query.error, retry: () => void query.refetch() };
  }
  return { status: 'pending' };
}

/** The Code tab with what it shows: the files, the review threads and the commits. */
function Files({
  notesRoomId,
  pullRequest,
  headSha,
  commitCount,
  commit,
  onCommitChange,
}: {
  notesRoomId: string | null;
  pullRequest: PullRequestRef;
  headSha: string;
  /** How many commits the pull request has, which the list of them may fall short of. */
  commitCount: number;
  commit: string | undefined;
  onCommitChange: (sha: string | undefined) => void;
}) {
  const query = usePullRequestFiles(pullRequest, true);
  const batch = query.data;
  // Deletion-only diffs name only the base, so use the PR head.
  const filesSha =
    batch?.commitSha ??
    (batch?.files.every((file) => file.status === 'removed') ? headSha : undefined);
  const reviewComments = useReviewComments(pullRequest, true);
  const commits = useCommits(pullRequest, true);
  const threads = useMemo(
    () => reviewComments.data && buildReviewThreads(reviewComments.data.items),
    [reviewComments.data]
  );
  return (
    <CodeTab
      // The tab's own state, such as its open bar, folds and selector, is one pull request's.
      key={JSON.stringify([notesRoomId, pullRequestUrl(pullRequest)])}
      notesRoomId={notesRoomId}
      filesSha={filesSha}
      pullRequest={pullRequest}
      files={batch?.files}
      filesError={
        query.isError ? { error: query.error, retry: () => void query.refetch() } : undefined
      }
      threads={listState(threads, reviewComments)}
      commits={listState(commits.data?.items, commits)}
      commit={commit}
      onCommitChange={onCommitChange}
      truncatedReviewComments={
        reviewComments.data?.truncated ? reviewComments.data.items.length : undefined
      }
      truncatedCommits={
        commits.data && commitsCut(commits.data, commitCount)
          ? commits.data.items.length
          : undefined
      }
    />
  );
}

type PanelProps = {
  roomId: string;
  request?: unknown;
  refreshTrigger?: number;
  standalone?: { onBack?: () => void; linkedSessions: ReactNode };
};

export default function PullRequestPanel(props: PanelProps) {
  return (
    <RoomGitHub roomId={props.roomId}>
      {/* A token removed from MindRoom may take the pull request with it (it reads anonymously
          then, or not at all), so the panel says it was removed, where neither view replaces it. */}
      <RemovedTokenProvider>
        <Panel {...props} />
      </RemovedTokenProvider>
    </RoomGitHub>
  );
}

function Panel({ roomId, request, refreshTrigger, standalone }: PanelProps) {
  const t = usePluginTranslation('pull-requests');
  const ref = useMemo(() => readRequest(request), [request]);
  const pullRequestKey = ref ? pullRequestUrl(ref) : '';
  const tabKey = ref ? keyOf(ref) : '';
  const inPage = standalone !== undefined;
  const linkedThreads = usePullRequestLinkedThreads(inPage ? undefined : ref, roomId);
  const threadButton = !inPage && ref && (
    <PanelLinkedThreadsButton key={pullRequestKey} threads={linkedThreads} pullRequest={ref} />
  );
  // The open thread's pull requests menu marks the item of the pull request the panel shows.
  useEffect(() => {
    if (inPage) return undefined;
    setShownPullRequest(roomId, ref);
    return () => clearShownPullRequest(roomId, ref);
  }, [inPage, roomId, ref]);
  const query = usePullRequest(ref);
  const { token, forget } = useGitHubToken();
  const access = useGitHubAccess();
  const { via, unreadable, key: accessKey } = access;
  const { server } = useContext(GitHubServerContext);
  const serverOrigin = server?.origin ?? '';
  const formScope = `${serverOrigin} ${pullRequestKey}`;
  const tokenForm = usePanelTokenForm(formScope);
  // The token form a person opened to use a token instead of MindRoom's connection, which goes
  // once a token is saved.
  const [overriding, setOverriding] = useState(false);
  const focusTokenForm = tokenForm.context.focus;
  useEffect(() => {
    if (via !== 'server') setOverriding(false);
    else if (overriding) focusTokenForm();
  }, [focusTokenForm, overriding, via]);
  // A control that goes while it has the focus (Remove token from MindRoom once removed, the
  // form once it saved) would leave the focus on the page: it goes to the panel's title, or to
  // the token field while no pull request shows. Nothing blurs when its element goes.
  const root = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const placeFocus = usePlaceFocus();
  useEffect(() => {
    if (!focused.current || document.activeElement !== document.body) return;
    placeFocus(
      root.current?.querySelector<HTMLElement>(
        '.mrpr-header:not(.mrpr-header-collapsed) .mrpr-panel-title, .mrpr-bar-details, .mrpr-token input'
      )
    );
  });
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>(
    () => (inPage ? undefined : lastTabs.get(queryClient)?.get(tabKey)) ?? 'summary'
  );
  // The Timeline tab's order, kept here so switching tabs preserves it.
  const [order, setOrder] = useState<Order>('newest');
  // The commit the Code tab shows, chosen there or from the Timeline. It belongs to the pull
  // request it was chosen in: another one opens on All commits.
  // What GitHub answered last, shown while the pull request is read again with the same access:
  // a read again from an error forgets it. Read with another, it says nothing of now.
  const readAs = `${accessKey} ${formScope}`;
  const lastError = useRef<{ key: string; error: unknown } | undefined>(undefined);
  if (query.isError) lastError.current = { key: readAs, error: query.error };
  const error = query.isError
    ? query.error
    : query.isFetching && lastError.current?.key === readAs
      ? lastError.current.error
      : undefined;
  const [commitScope, setCommitScope] = useState<{ pullRequestKey: string; sha?: string }>({
    pullRequestKey,
  });
  const selectedCommit =
    commitScope.pullRequestKey === pullRequestKey ? commitScope.sha : undefined;
  const selectCommit = (sha: string | undefined) => setCommitScope({ pullRequestKey, sha });
  const pr = query.data;
  const state = pr && resolvePullRequestState(pr);
  // One runner for every control that changes the pull request, so one action runs at a time.
  const actions = usePullRequestActions(ref, pr);
  // A branch is out of date only while the pull request can still merge.
  const behind = useBehindBy(ref, pr?.baseRef ?? '', pr?.headSha ?? '', pr?.state === 'open');
  const frame = usePanelFrame();
  const panelVisible = inPage || frame?.layout !== 'folded';
  // Room opens send a new request; the page uses its click counter so filter changes don't count.
  const openTrigger = inPage ? refreshTrigger : request;
  const lastCheckedRef = useRef<{ scope: string; tab: Tab; openTrigger: unknown } | undefined>(
    undefined
  );
  // Run after the panel's query hooks so their observers are subscribed on a warm remount.
  useEffect(() => {
    if (!panelVisible) {
      lastCheckedRef.current = undefined;
      return;
    }
    if (!ref || access.pending || access.via === undefined) return;
    const scope = `${pullRequestKey}\0${access.key}`;
    const last = lastCheckedRef.current;
    if (last?.scope !== scope || last.openTrigger !== openTrigger) {
      refreshPullRequestIfStale(queryClient, ref, access, INTERACTION_OPEN_STALE_MS);
    } else if (last.tab !== tab) {
      refreshPullRequestIfStale(queryClient, ref, access, INTERACTION_HOVER_STALE_MS);
    }
    lastCheckedRef.current = { scope, tab, openTrigger };
  }, [access, openTrigger, panelVisible, pullRequestKey, queryClient, ref, tab]);
  const freshness =
    pr?.state === 'open' ? baseFreshness(behind.data, pr.mergeableState) : undefined;
  // Why the panel's token form shows: in the loaded view, for the token MindRoom cannot read, a
  // part below that a token would let load, or Use a token in this browser; else as the error
  // view says.
  const errorReason = useErrorTokenReason(error);
  const formReason: TokenFormReason | undefined = !ref
    ? undefined
    : !pr || !state
      ? errorReason
      : unreadable
        ? 'unreadable'
        : (tokenForm.reason ?? (overriding && via === 'server' ? 'override' : undefined));
  // Latched for the scope from the render it first shows in; a reason gone since leaves it
  // without a hint (`override`). Each latch is its own value: one of another scope is released,
  // and only the form shown for this latch may close it.
  const [latch, setLatch] = useState<{ scope: string }>();
  // Forgetting the browser's token is the person's act too, from whichever view it is.
  const [knownToken, setKnownToken] = useState(token);
  if (knownToken !== token) {
    setKnownToken(token);
    if (token === undefined) setLatch(undefined);
  }
  const held = latch?.scope === formScope ? latch : undefined;
  if (!held && (latch || formReason)) setLatch(formReason ? { scope: formScope } : undefined);
  const shownReason = formReason ?? (held ? 'override' : undefined);
  const currentLatch = useRef(held);
  currentLatch.current = held;
  const closeForm = (mine: typeof held) => () => {
    if (currentLatch.current !== mine) return;
    // The kept error is of the token replaced, so it says nothing of the new one.
    lastError.current = undefined;
    setOverriding(false);
    setLatch(undefined);
  };
  const [barSwapElement, setBarSwapElement] = useState<HTMLSpanElement | null>(null);
  const [barActionsElement, setBarActionsElement] = useState<HTMLSpanElement | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef<HTMLDivElement>(null);
  // Section headings and focus targets keep clear of the taller sticky stack on the page.
  useLayoutEffect(() => {
    const stack = pinnedRef.current;
    const body = bodyRef.current;
    if (!stack || !body || typeof ResizeObserver === 'undefined') return undefined;
    const size = () => body.style.setProperty('--mrpr-tabbar-size', `${stack.offsetHeight}px`);
    size();
    const observer = new ResizeObserver(size);
    observer.observe(stack);
    return () => {
      observer.disconnect();
      body.style.removeProperty('--mrpr-tabbar-size');
    };
  }, [inPage]);
  // Summary, Timeline, and empty/loading/error views scroll in `.mrpr-panel-body` below
  // `.mrpr-bar`; the Code tab keeps `.mrpr-panel-body` unscrolling and scrolls inside itself.
  const loaded = Boolean(ref && pr && state);
  const scrolls = tab !== 'code' || !loaded;
  useLayoutEffect(() => {
    if (!scrolls && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [scrolls]);
  const framed = !inPage && frame !== undefined && frame.layout !== 'folded';
  const barActions = loaded ? (
    <span ref={setBarActionsElement} style={{ display: 'contents' }} />
  ) : null;
  const tabBar =
    pr && state && ref ? (
      <TabBar
        value={tab}
        onChange={setTab}
        end={<ChecksStatusLine pullRequest={pr} pullRequestRef={ref} />}
      />
    ) : null;
  useEffect(() => {
    if (inPage || !loaded || !panelVisible) return;
    const tabs = lastTabs.get(queryClient) ?? new Map<string, Tab>();
    tabs.set(tabKey, tab);
    lastTabs.set(queryClient, tabs);
  }, [inPage, loaded, panelVisible, queryClient, tab, tabKey]);
  const panelClassName = [
    'mrpr-root mrpr-panel',
    scrolls ? 'mrpr-panel-scrolls' : undefined,
    framed ? 'mrpr-panel-framed' : undefined,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={root}
      className={panelClassName}
      style={pluginRootStyle()}
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={() => {
        focused.current = false;
      }}
    >
      <PanelTokenFormContext.Provider value={tokenForm.context}>
        <div className="mrpr-crumbs mrpr-bar">
          {standalone?.onBack && (
            <button
              type="button"
              className="mrpr-button mrpr-pr-back"
              aria-label={t('prPage.back')}
              onClick={standalone.onBack}
            >
              <ArrowLeft aria-hidden className="mrpr-button-icon mrpr-arrow-back" />
            </button>
          )}
          {loaded ? (
            <span ref={setBarSwapElement} className="mrpr-bar-swap" />
          ) : (
            <h2 className="mrpr-bar-label mrpr-truncate">{t('panelLabel')}</h2>
          )}
          {/* The linked-thread trigger stays mounted while Header fills the loaded-only slots. */}
          {inPage ? (
            <span className="mrpr-bar-end">{barActions}</span>
          ) : (
            <PanelControlPill>
              {threadButton}
              {barActions}
            </PanelControlPill>
          )}
        </div>
        <div ref={bodyRef} className="mrpr-panel-body">
          <RemovedTokenNote className="mrpr-status mrpr-panel-removed" />
          {!ref ? (
            <p className="mrpr-status mrpr-panel-note">{t('emptyPanel')}</p>
          ) : !pr || !state ? (
            <div className="mrpr-panel-note">
              {error === undefined ? (
                <p className="mrpr-status">{t('loading')}</p>
              ) : (
                <GitHubErrorState
                  error={error}
                  onRetry={() => void query.refetch()}
                  withTokenForm={false}
                />
              )}
            </div>
          ) : (
            <Header
              pr={pr}
              pullRequestRef={ref}
              state={state}
              actions={actions}
              freshness={freshness}
              refreshing={query.isFetching && pr !== undefined}
              scrolls={scrolls}
              barSwapElement={barSwapElement}
              barActionsElement={barActionsElement}
              // Who the requests go as and what changes that sit in its menu, out of the way.
              onUseToken={
                via === 'server' && !tokenForm.reason && !overriding
                  ? () => setOverriding(true)
                  : undefined
              }
              onForgetToken={token !== undefined ? forget : undefined}
            />
          )}
          {/* Invariant: the panel's token form has exactly one owner, here, and one tree position,
            keyed only by the server's origin and the pull request; the loading, error and loaded
            views never mount their own copy. Once it has shown for (origin, pull request), it stays
            mounted until the person cancels it, a save or removal it started succeeds, or the origin
            or pull request changes. Reads and status changes never unmount it. */}
          {shownReason ? (
            <div className="mrpr-panel-token" key={formScope}>
              <TokenForm
                reason={shownReason}
                inputRef={tokenForm.inputRef}
                // Only one opened to use a token instead, or latched with nothing to show it for,
                // closes: a failure keeps the other.
                onCancel={
                  (shownReason === 'override' && overriding) || !formReason
                    ? closeForm(held)
                    : undefined
                }
                onDone={closeForm(held)}
              />
            </div>
          ) : null}
          {standalone && (
            <div className="mrpr-standalone-tabs" ref={pinnedRef}>
              {standalone.linkedSessions}
              {tabBar}
            </div>
          )}
          {pr && state && ref ? (
            <>
              {!inPage && tabBar}
              <div
                className={tab === 'code' ? 'mrpr-tabpanel mrpr-tabpanel-code' : 'mrpr-tabpanel'}
                role="tabpanel"
                id={`mrpr-tabpanel-${tab}`}
                aria-labelledby={`mrpr-tab-${tab}`}
              >
                {tab === 'summary' ? (
                  <SummaryTab
                    pullRequest={pr}
                    pullRequestRef={ref}
                    linkedThreads={
                      inPage ? null : (
                        <LinkedThreads
                          key={pullRequestKey}
                          threads={linkedThreads}
                          fromPanel={ref}
                          chips
                        />
                      )
                    }
                  />
                ) : tab === 'timeline' ? (
                  <TimelineTab
                    pullRequestRef={ref}
                    pullRequest={pr}
                    order={order}
                    onOrder={setOrder}
                    onOpenCommit={(sha) => {
                      selectCommit(sha);
                      setTab('code');
                    }}
                  />
                ) : (
                  <Files
                    notesRoomId={inPage ? null : roomId}
                    pullRequest={ref}
                    headSha={pr.headSha}
                    commitCount={pr.commitCount}
                    commit={selectedCommit}
                    onCommitChange={selectCommit}
                  />
                )}
              </div>
            </>
          ) : null}
        </div>
      </PanelTokenFormContext.Provider>
    </div>
  );
}
