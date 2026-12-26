import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CircleDashed, Search } from 'lucide-react';
import {
  pluginRoutePath,
  usePluginTranslation,
  type PluginPageProps,
} from '@mindroom/client-sdk/core';
import { useMatrixClient } from '@mindroom/client-sdk/matrix';
import { useThreadStatuses } from '@mindroom/client-sdk/room';
import { TextField, useScreenSize } from '@mindroom/client-sdk/ui';
import { parsePullRequestUrl, type PullRequest, type PullRequestRef } from './github';
import { LinkedSessions } from './LinkedSessions';
import { PullRequestDiffStat, RelativeTime, resolvePullRequestState } from './presentation';
import PullRequestPanel from './PullRequestPanel';
import {
  buildRepositoryGroups,
  matchesRepoFilter,
  PR_STATES,
  pullRequestsPageScroll,
  usePullRequestsPageState,
} from './pullRequestsPageState';
import { describeSession, newestSessionFirst } from './pullRequestSessions';
import { answerOf, cardRefetch, usePullRequests } from './queries';
import { RepositoryFilter } from './RepositoryFilter';
import { pluginRootStyle } from './theme';
import { keyOf, useAllLinkedPullRequests, type LinkedPullRequestGroup } from './threadPullRequests';
import { RoomGitHub, useGitHubAccess } from './token';

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

const pathFor = (ref?: PullRequestRef) =>
  pluginRoutePath('pull-requests', ref ? `${ref.owner}/${ref.repo}/${ref.number}` : '');

function routePullRequest({ owner, repo, number }: PluginPageProps['params']) {
  if (!owner || !repo || !number) return undefined;
  const parsed = parsePullRequestUrl(new URL(`https://github.com/${owner}/${repo}/pull/${number}`));
  // A decoded route segment must not become another segment, including through URL normalization.
  return parsed?.owner === owner && parsed.repo === repo && String(parsed.number) === number
    ? parsed
    : undefined;
}

type Metadata = PullRequest | 'anonymous-unloaded';
type MetadataReporter = (key: string, metadata: Metadata | undefined) => void;

// Auth and its cache key are scoped to each room provider. The parent needs their answers
// before paint to apply one filter and keep one selection across those independent providers.
function ReadMetadata({
  group,
  report,
}: {
  group: LinkedPullRequestGroup;
  report: MetadataReporter;
}) {
  const { via, pending } = useGitHubAccess();
  // An anonymous list may observe the cache but only the foreground panel can spend its quota.
  const [query] = usePullRequests([group.pullRequest], cardRefetch(via !== undefined));
  const answer =
    !pending && query
      ? (answerOf(query) ?? (via === undefined ? 'anonymous-unloaded' : undefined))
      : undefined;
  useLayoutEffect(() => {
    report(group.key, answer);
    return () => report(group.key, undefined);
  }, [group.key, answer, report]);
  return null;
}

function useRows(
  groups: readonly LinkedPullRequestGroup[],
  metadata: ReadonlyMap<string, Metadata>
) {
  const linked = useMemo(() => groups.flatMap(({ threads }) => threads), [groups]);
  const statuses = useThreadStatuses(linked);
  let i = 0;
  return groups
    .map((group) => {
      const sessions = group.threads
        .map((entry) => describeSession(entry, statuses[i++]))
        .sort(newestSessionFirst);
      const working = sessions.some(({ state }) => state === 'working');
      const needsYou = sessions.some(({ state }) => state === 'needsYou');
      const active = sessions.some(
        ({ state, resolved }) => !resolved && (state === 'working' || state === 'needsYou')
      );
      const latest = sessions[0];
      const meta = metadata.get(group.key);
      return {
        group,
        sessions,
        latest,
        working,
        needsYou,
        active,
        roomNames: [...new Set(sessions.map(({ entry }) => entry.room.name || entry.roomId))],
        pr: meta === 'anonymous-unloaded' ? undefined : meta,
        anonymousUnloaded: meta === 'anonymous-unloaded',
      };
    })
    .sort(
      (a, b) =>
        Number(b.working) - Number(a.working) ||
        (b.latest?.activity ?? 0) - (a.latest?.activity ?? 0) ||
        a.group.key.localeCompare(b.group.key)
    );
}

type Row = ReturnType<typeof useRows>[number];

function PRListCard({
  row,
  selected,
  showOwner,
  open,
}: {
  row: Row;
  selected: boolean;
  showOwner: boolean;
  open: () => void;
}) {
  const t = usePluginTranslation('pull-requests');
  const { pr, sessions, roomNames, latest, working, needsYou } = row;
  const { owner, repo, number } = row.group.pullRequest;
  const state = pr && resolvePullRequestState(pr);
  const Icon = state?.Icon ?? CircleDashed;
  const reference = `${owner}/${repo} #${number}`;
  const liveState = working ? 'working' : needsYou ? 'needsYou' : undefined;
  return (
    <button
      type="button"
      className="mrpr-pr-row"
      aria-current={selected || undefined}
      onClick={open}
    >
      <span className="mrpr-pr-line mrpr-status">
        <span className="mrpr-pr-ref">
          <Icon className={`mrpr-icon ${state?.toneClassName ?? ''}`} aria-hidden />
          {state && <span className="mrpr-sr-only">{t(`state.${state.key}`)} </span>}
          <span className="mrpr-truncate">{showOwner ? `${owner}/${repo}` : repo}</span> #{number}
        </span>
        {pr && <PullRequestDiffStat additions={pr.additions} deletions={pr.deletions} />}
      </span>
      <strong className="mrpr-pr-row-title" title={pr?.title || reference}>
        {pr?.title || reference}
      </strong>
      <span className="mrpr-pr-line mrpr-status">
        <span className="mrpr-badge mrpr-badge-outline">
          {liveState && (
            <>
              <span className="mrpr-session-dot" data-state={liveState} aria-hidden />
              <span className="mrpr-sr-only">{t(`prPage.status.${liveState}`)} </span>
            </>
          )}
          {t('prPage.sessionCount', { count: sessions.length })}
        </span>
        <span className="mrpr-truncate" title={roomNames.join(', ')}>
          {roomNames.join(', ')}
        </span>
        {latest && latest.activity !== 0 && (
          <RelativeTime timestamp={new Date(latest.activity).toISOString()} />
        )}
      </span>
    </button>
  );
}

export default function PullRequestsPage({ params }: PluginPageProps) {
  const t = usePluginTranslation('pull-requests');
  const navigate = useNavigate();
  const location = useLocation();
  const client = useMatrixClient();
  const mobile = useScreenSize() === 'Mobile';
  const groups = useAllLinkedPullRequests();
  const [metadata, setMetadata] = useState<ReadonlyMap<string, Metadata>>(() => new Map());
  const report = useCallback<MetadataReporter>((key, answer) => {
    setMetadata((current) => {
      if (current.get(key) === answer) return current;
      const next = new Map(current);
      if (answer) next.set(key, answer);
      else next.delete(key);
      return next;
    });
  }, []);
  const [pageState, update] = usePullRequestsPageState();
  const { search, state, active, owners, repos } = pageState;
  const [rootKey, setRootKey] = useState<string | undefined>(() =>
    params.number === undefined ? pageState.selectedKey : undefined
  );
  const master = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const pendingScroll = useRef<number | undefined>(undefined);
  const repositoryGroups = useMemo(
    () => buildRepositoryGroups(groups, owners, repos),
    [groups, owners, repos]
  );
  const [open, setOpen] = useState<{ key?: string; roomId: string }>({ roomId: '' });
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const rows = useRows(groups, metadata);
  const filter = search.trim().toLowerCase();
  const hasFilters = Boolean(filter || state !== 'all' || active || owners.length || repos.length);
  const matched: Row[] = [];
  const unknown: Row[] = [];
  let filtersHideUnloaded = false;
  for (const row of rows) {
    if (active && !row.active) continue;
    const { group, pr, roomNames } = row;
    if (!matchesRepoFilter(group.pullRequest, owners, repos)) continue;
    const { owner, repo, number } = group.pullRequest;
    const matchesSearch =
      !filter ||
      [group.key, `${owner}/${repo} #${number}`, pr?.title, pr?.headRef, ...roomNames].some(
        (text) => text?.toLowerCase().includes(filter)
      );
    if (matchesSearch && (state === 'all' || (pr && resolvePullRequestState(pr).key === state))) {
      matched.push(row);
    } else if (matchesSearch && row.anonymousUnloaded) {
      unknown.push(row);
    } else if (!pr) {
      filtersHideUnloaded = true;
    }
  }
  const filtered = [...matched, ...unknown];
  const counts = { shown: filtered.length, total: groups.length };
  const route = routePullRequest(params);
  const routeKey = route && keyOf(route);
  // Filters control the list, not an already open detail (which may have an unsent draft).
  const selected = routeKey
    ? rows.find(({ group }) => group.key === routeKey)
    : mobile
      ? undefined
      : (rows.find(({ group }) => group.key === rootKey) ?? filtered[0]);
  const prRef = selected?.group.pullRequest ?? route;
  const openKey = routeKey ?? selected?.group.key;
  // Keep the saved key while the list is empty; once a fallback opens, latch it to protect drafts.
  if (!mobile && params.number === undefined && openKey !== undefined && rootKey !== openKey) {
    setRootKey(openKey);
  }
  // Live order can change without changing what the person is looking at or its auth scope.
  const roomId =
    open.key === openKey && selected?.group.threads.some((entry) => entry.roomId === open.roomId)
      ? open.roomId
      : (selected?.latest?.entry.roomId ?? '');
  if (open.key !== openKey || open.roomId !== roomId) setOpen({ key: openKey, roomId });
  const showList = !mobile || !route;
  useLayoutEffect(() => {
    pendingScroll.current = showList ? pullRequestsPageScroll.get(client) : undefined;
    const list = master.current;
    if (!list) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) pendingScroll.current = undefined;
    };
    list.addEventListener('keydown', onKeyDown);
    return () => list.removeEventListener('keydown', onKeyDown);
  }, [client, showList]);
  useLayoutEffect(() => {
    const list = master.current;
    const target = pendingScroll.current;
    if (!showList || !list || target === undefined) return;
    list.scrollTop = target;
    if (target === 0 || list.scrollTop >= target - 1) pendingScroll.current = undefined;
  }, [client, showList, filtered.length]);
  const cancelScrollRestore = () => {
    pendingScroll.current = undefined;
  };
  const updateFilters: typeof update = (change) => {
    cancelScrollRestore();
    update(change);
  };
  const updateSearch = (search: string) => {
    // On an anonymous reload, opening this PR supplies the metadata needed for a title search.
    const selectedKey =
      !mobile &&
      params.number === undefined &&
      selected &&
      search.trim() &&
      !rows.some(({ group }) => group.key === pageState.selectedKey)
        ? selected.group.key
        : undefined;
    updateFilters(selectedKey ? { search, selectedKey } : { search });
  };
  const showOwner = new Set(groups.map(({ pullRequest }) => pullRequest.owner)).size > 1;
  const hasClosed = rows.some(({ pr }) => pr && resolvePullRequestState(pr).key === 'closed');
  const backToList = () => {
    if ((location.state as { fromList?: boolean } | null)?.fromList === true) void navigate(-1);
    else void navigate(pathFor(), { replace: true });
  };

  return (
    <div
      className={`mrpr-root mrpr-pr-page${mobile ? ' mrpr-pr-page-mobile' : ''}`}
      style={pluginRootStyle()}
    >
      {showList && (
        <section
          ref={master}
          className="mrpr-pr-master"
          aria-label={t('railLabel')}
          onWheel={cancelScrollRestore}
          onTouchStart={cancelScrollRestore}
          onPointerDown={cancelScrollRestore}
          onScroll={(event) => {
            if (pendingScroll.current !== undefined) return;
            pullRequestsPageScroll.set(client, event.currentTarget.scrollTop);
          }}
        >
          {rows.map(({ group, latest }) => (
            <RoomGitHub
              key={group.key}
              roomId={group.key === openKey ? roomId : (latest?.entry.roomId ?? '')}
            >
              <ReadMetadata group={group} report={report} />
            </RoomGitHub>
          ))}
          <header className="mrpr-pr-list-header">
            <div className="mrpr-pr-line">
              <h1>{t('railLabel')}</h1>
              <span className="mrpr-badge mrpr-badge-outline">
                <span aria-hidden>
                  {hasFilters ? t('prPage.filteredCount', counts) : counts.total}
                </span>
                <span className="mrpr-sr-only">
                  {hasFilters
                    ? t('prPage.filteredCountLabel', { ...counts, count: counts.total })
                    : t('prPage.pullRequestCount', { count: counts.total })}
                </span>
              </span>
            </div>
            <TextField
              ref={searchInput}
              type="search"
              ariaLabel={t('prPage.search')}
              placeholder={t('prPage.search')}
              before={<Search size={14} aria-hidden />}
              clear={
                search ? { label: t('clearSearch'), onClear: () => updateSearch('') } : undefined
              }
              value={search}
              onChange={(event) => updateSearch(event.currentTarget.value)}
            />
            <div className="mrpr-pr-filters">
              {PR_STATES.filter((item) => item !== 'closed' || hasClosed || state === 'closed').map(
                (item) => (
                  <button
                    className="mrpr-button"
                    type="button"
                    key={item}
                    aria-pressed={state === item}
                    onClick={() => updateFilters({ state: item })}
                  >
                    {t(item === 'all' ? 'prPage.all' : `state.${item}`)}
                  </button>
                )
              )}
              <button
                className="mrpr-button"
                type="button"
                aria-pressed={active}
                onClick={() => updateFilters({ active: !active })}
              >
                {t('prPage.active')}
              </button>
              <RepositoryFilter
                groups={repositoryGroups}
                selection={pageState}
                onChange={updateFilters}
                fallbackFocusRef={searchInput}
              />
            </div>
            {unknown.length > 0 && <p className="mrpr-status">{t('prPage.unknownStatus')}</p>}
            {filtersHideUnloaded && <p className="mrpr-status">{t('prPage.unloaded')}</p>}
          </header>
          {filtered.map((row) => (
            <PRListCard
              key={row.group.key}
              row={row}
              showOwner={showOwner}
              selected={row === selected}
              open={() => {
                update({ selectedKey: row.group.key });
                if (routeKey === row.group.key || row === selected) {
                  setRefreshTrigger((count) => count + 1);
                }
                if (routeKey === row.group.key) return;
                void navigate(
                  pathFor(row.group.pullRequest),
                  mobile ? { state: { fromList: true } } : undefined
                );
              }}
            />
          ))}
          {groups.length === 0 ? (
            <p className="mrpr-status">{t('prPage.none')}</p>
          ) : (
            filtered.length === 0 && (
              <div>
                <p className="mrpr-status">{t('prPage.noMatches')}</p>
                <button
                  className="mrpr-button"
                  type="button"
                  onClick={() =>
                    updateFilters({
                      search: '',
                      state: 'all',
                      active: false,
                      owners: [],
                      repos: [],
                    })
                  }
                >
                  {t('prPage.clear')}
                </button>
              </div>
            )
          )}
        </section>
      )}
      {prRef && (
        <div className="mrpr-pr-detail">
          <PullRequestPanel
            key={keyOf(prRef)}
            roomId={roomId}
            request={prRef}
            refreshTrigger={refreshTrigger}
            standalone={{
              onBack: mobile ? backToList : undefined,
              hasLinkedThreads: !!selected?.sessions.length,
              linkedSessions: (
                <LinkedSessions pullRequest={prRef} sessions={selected?.sessions ?? []} />
              ),
            }}
          />
        </div>
      )}
    </div>
  );
}
