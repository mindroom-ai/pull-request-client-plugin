import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { usePluginStorage } from '@mindroom/client-sdk/core';
import { useMatrixClient } from '@mindroom/client-sdk/matrix';
import type { MatrixClient } from 'matrix-js-sdk';
import type { PullRequestRef } from './github';
import type { PullRequestStateKey } from './presentation';
import type { LinkedPullRequestGroup } from './threadPullRequests';

type RepoFilter = { owners: string[]; repos: string[] };
export type PullRequestsPageState = RepoFilter & {
  search: string;
  state: 'all' | PullRequestStateKey;
  active: boolean;
  selectedKey: string | undefined;
};

export const PR_STATES = ['all', 'open', 'draft', 'merged', 'closed'] as const;
const KEY = 'prPage:state';
const OWNER = '[a-z0-9-]{1,39}';
const REPO = `${OWNER}/[a-z0-9._-]{1,100}`;
const OWNER_KEY = new RegExp(`^${OWNER}$`, 'i');
const REPO_KEY = new RegExp(`^${REPO}$`, 'i');
const PR_KEY = new RegExp(`^${REPO}#([1-9][0-9]*)$`, 'i');
const keys = (value: unknown, pattern: RegExp) =>
  Array.isArray(value)
    ? [
        ...new Set(
          value.flatMap((key) =>
            typeof key === 'string' && pattern.test(key) ? [key.toLowerCase()] : []
          )
        ),
      ]
    : [];

function readState(raw: string | null): PullRequestsPageState {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? 'null');
  } catch {
    value = null;
  }
  const stored = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const key = typeof stored.selectedKey === 'string' ? stored.selectedKey.toLowerCase() : undefined;
  return {
    search: typeof stored.search === 'string' ? stored.search : '',
    state: PR_STATES.find((state) => state === stored.state) ?? 'all',
    active: stored.active === true,
    owners: keys(stored.owners, OWNER_KEY),
    repos: keys(stored.repos, REPO_KEY),
    selectedKey: Number.isSafeInteger(Number(key?.match(PR_KEY)?.[1])) ? key : undefined,
  };
}

const fallback = new WeakMap<MatrixClient, PullRequestsPageState>();
export const pullRequestsPageScroll = new WeakMap<MatrixClient, number>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function usePullRequestsPageState() {
  const client = useMatrixClient();
  const storage = usePluginStorage('pull-requests');
  const snapshot = useSyncExternalStore(
    subscribe,
    () => fallback.get(client) ?? storage.getItem(KEY)
  );
  const pageState = useMemo(
    () => (typeof snapshot === 'object' && snapshot !== null ? snapshot : readState(snapshot)),
    [snapshot]
  );
  const update = useCallback(
    (change: Partial<PullRequestsPageState>) => {
      // Merge against the latest snapshot, including writes by other tabs since render.
      const current = fallback.get(client) ?? readState(storage.getItem(KEY));
      const next = { ...current, ...change };
      const serialized = JSON.stringify(next);
      if (serialized === JSON.stringify(current)) return;
      if (storage.setItem(KEY, serialized)) fallback.delete(client);
      else fallback.set(client, next);
      listeners.forEach((listener) => listener());
    },
    [client, storage]
  );
  return [pageState, update] as const;
}

export function matchesRepoFilter(
  ref: Pick<PullRequestRef, 'owner' | 'repo'>,
  owners: readonly string[],
  repos: readonly string[]
): boolean {
  const owner = ref.owner.toLowerCase();
  return (
    (!owners.length && !repos.length) ||
    owners.includes(owner) ||
    repos.includes(`${owner}/${ref.repo.toLowerCase()}`)
  );
}

export const ownerFilterChecked = (
  { owners, repos }: RepoFilter,
  owner: string,
  known: readonly string[]
) => owners.includes(owner) || (known.length > 0 && known.every((key) => repos.includes(key)));

export function toggleOwnerFilter(
  current: RepoFilter,
  owner: string,
  known: readonly string[]
): RepoFilter {
  return {
    owners: ownerFilterChecked(current, owner, known)
      ? current.owners.filter((key) => key !== owner)
      : [...current.owners, owner],
    repos: current.repos.filter((key) => !key.startsWith(`${owner}/`)),
  };
}

export function toggleRepoFilter(
  { owners, repos }: RepoFilter,
  owner: string,
  repo: string,
  known: readonly string[]
): RepoFilter {
  if (owners.includes(owner)) {
    return {
      owners: owners.filter((key) => key !== owner),
      repos: [
        ...new Set([
          ...repos.filter((key) => key !== repo),
          ...known.filter((key) => key !== repo),
        ]),
      ],
    };
  }
  return {
    owners,
    repos: repos.includes(repo) ? repos.filter((key) => key !== repo) : [...repos, repo],
  };
}

type Choice = { key: string; name: string; count: number };
const byCount = (a: Choice, b: Choice) =>
  b.count - a.count || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

export function buildRepositoryGroups(
  groups: readonly Pick<LinkedPullRequestGroup, 'pullRequest'>[],
  selectedOwners: readonly string[],
  selectedRepos: readonly string[]
) {
  const owners = new Map<string, Choice & { repos: Map<string, Choice> }>();
  const add = (owner: string, repo?: string, count = 0) => {
    const key = owner.toLowerCase();
    const group = owners.get(key) ?? {
      key,
      name: owner,
      count: 0,
      repos: new Map<string, Choice>(),
    };
    owners.set(key, group);
    group.count += count;
    if (repo === undefined) return;
    const repoKey = `${key}/${repo.toLowerCase()}`;
    const choice = group.repos.get(repoKey) ?? { key: repoKey, name: repo, count: 0 };
    choice.count += count;
    group.repos.set(repoKey, choice);
  };
  for (const {
    pullRequest: { owner, repo },
  } of groups)
    add(owner, repo, 1);
  for (const owner of selectedOwners) add(owner);
  for (const key of selectedRepos) {
    const [owner, repo] = key.split('/');
    add(owner, repo);
  }
  return [...owners.values()]
    .sort(byCount)
    .map(({ repos, ...group }) => ({ ...group, repos: [...repos.values()].sort(byCount) }));
}
