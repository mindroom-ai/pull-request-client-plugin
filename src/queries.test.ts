// @vitest-environment jsdom
import { createElement } from 'react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { act } from './testing/act';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubError, GitHubWriteError, type PullRequest } from './github';
import plugin from './index';
import {
  isSummaryOrChecksPart,
  markPullRequestMerged,
  refreshPullRequest,
  refreshPullRequestIfStale,
  reloadPullRequest,
  usePullRequest,
  usePullRequestFiles,
} from './queries';

const REF = { owner: 'o', repo: 'r', number: 7 };
const PULL = ['pull-requests', 'pr', 'o', 'r', 7] as const;

let client: QueryClient;
const unsubscribes: (() => void)[] = [];
/** A query of the pull request under `access` that is on screen, answering `answer()`. */
const shown = (access: boolean | string, answer: () => Promise<unknown>, ...part: string[]) => {
  const observer = new QueryObserver(client, {
    queryKey: [...PULL, access, ...part],
    queryFn: answer,
    retry: false,
  });
  unsubscribes.push(observer.subscribe(() => {}));
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  unsubscribes.splice(0).forEach((unsubscribe) => unsubscribe());
  client.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('refreshPullRequest', () => {
  it('settles on the read with the access the write used, not on another room shown without', async () => {
    client = new QueryClient();
    let reads = 0;
    shown('server:https://m.example.org:octo:0', async () => ({ title: `read ${++reads}` }));
    // A room without the server shows the private pull request as not found.
    shown(false, () => Promise.reject(new GitHubError('notFound', 404)));
    await settled();
    await expect(
      refreshPullRequest(client, REF, 'server:https://m.example.org:octo:0')
    ).resolves.toBe(true);
    expect(reads).toBe(2);
  });

  it('says the read failed when the read with the access the write used fails', async () => {
    client = new QueryClient();
    let fail = false;
    shown(true, () =>
      fail ? Promise.reject(new GitHubError('notFound', 404)) : Promise.resolve({ title: 'T' })
    );
    await settled();
    fail = true;
    await expect(refreshPullRequest(client, REF, true)).resolves.toBe(false);
  });
});

describe('refreshPullRequestIfStale', () => {
  const access = { key: true, via: 'token', pending: false } as const;
  const age = 5_000;

  it('refreshes only aged, active, non-refused matches under the chosen access', async () => {
    client = new QueryClient();
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.now();
    const summary = vi.fn(async () => ({ state: 'open' }));
    const checks = vi.fn(async () => []);
    const reviews = vi.fn(async () => []);
    const other = vi.fn(async () => ({ state: 'open' }));
    const refused = vi.fn(async () => {
      throw new GitHubError('notFound', 404);
    });
    const inactive = vi.fn(async () => []);
    shown(true, summary);
    shown(true, checks, 'checks', 'current');
    shown(true, refused, 'checks', 'old');
    shown(true, reviews, 'reviews');
    shown(false, other);
    await client.fetchQuery({ queryKey: [...PULL, true, 'checks', 'inactive'], queryFn: inactive });
    await settled();

    const refresh = () =>
      refreshPullRequestIfStale(client, REF, access, age, {
        openOnly: true,
        match: isSummaryOrChecksPart,
      });
    vi.setSystemTime(now + age - 1);
    refresh();
    expect(summary).toHaveBeenCalledTimes(1);
    expect(checks).toHaveBeenCalledTimes(1);

    vi.setSystemTime(now + age);
    refreshPullRequestIfStale(client, REF, { ...access, pending: true }, age);
    refreshPullRequestIfStale(client, REF, { ...access, key: false, via: undefined }, age);
    expect(summary).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    refresh();
    refresh(); // The same interaction can reach the cache from both opener and panel.
    expect(summary).toHaveBeenCalledTimes(2);
    expect(checks).toHaveBeenCalledTimes(2);
    for (const skipped of [reviews, other, refused, inactive])
      expect(skipped).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['rateLimited', 429],
    ['badToken', 401],
  ] as const)('skips a settled head-branch query after a %s refusal', async (kind, status) => {
    client = new QueryClient();
    vi.useFakeTimers({ toFake: ['Date'] });
    const headBranch = vi.fn(async () => {
      throw new GitHubWriteError(kind, status);
    });
    shown(true, headBranch, 'head-branch', 'repo-id', 'feature');
    await settled();

    vi.setSystemTime(Date.now() + age);
    refreshPullRequestIfStale(client, REF, access, age);
    expect(headBranch).toHaveBeenCalledTimes(1);
  });

  it('skips cold reads and throttles a transient failure from the error timestamp', async () => {
    client = new QueryClient();
    vi.useFakeTimers({ toFake: ['Date'] });
    let fail!: (error: Error) => void;
    const read = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        })
    );
    shown(true, read);
    const refresh = () => refreshPullRequestIfStale(client, REF, access, age);
    vi.setSystemTime(Date.now() + age);
    refresh();
    expect(read).toHaveBeenCalledTimes(1);
    fail(new GitHubError('failed', 502));
    await settled();
    refresh();
    expect(read).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + age);
    refresh();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('pullRequestQuery reload and merged monotonicity', () => {
  const TOKEN_KEY = 'mindroom.plugin:%40plugin-tester%3Aexample.org/pull-requests/githubToken';
  const pullJson = (extra: Record<string, unknown> = {}) =>
    new Response(JSON.stringify({ title: 'T', state: 'open', node_id: 'PR_kw7', ...extra }));
  const flush = (fn: () => unknown) => act(async () => (await fn(), await settled()));

  const mount = async (responder: () => Promise<Response>) => {
    localStorage.setItem(TOKEN_KEY, 'tok');
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fetchMock = vi.fn(responder);
    vi.stubGlobal('fetch', fetchMock);
    const state: { data: PullRequest | undefined } = { data: undefined };
    const Probe = () => ((state.data = usePullRequest(REF).data), null);
    const view = await renderPluginComponent(
      createElement(QueryClientProvider, { client }, createElement(Probe)),
      { id: 'pull-requests', plugin }
    );
    await vi.waitFor(() => expect(state.data?.state).toBe('open'));
    return { view, state, fetchMock };
  };

  it('uses cache reload for refreshPullRequest and reloadPullRequest', async () => {
    const { view, fetchMock } = await mount(async () => pullJson());
    await flush(() => refreshPullRequest(client, REF, true));
    await flush(() => reloadPullRequest(client, REF));
    expect(
      (fetchMock.mock.calls as unknown as [string, RequestInit][]).map(([, i]) => i.cache)
    ).toEqual(['no-cache', 'reload', 'reload']);
    view.unmount();
  });

  it('keeps a merged PR from regressing on stale open GETs and updates mergedAt on real merged data', async () => {
    let extra: Record<string, unknown> = {};
    const { view, state } = await mount(async () => pullJson(extra));
    await flush(() => markPullRequestMerged(client, REF, true));
    expect(state.data?.state).toBe('merged');
    await flush(() => reloadPullRequest(client, REF));
    expect(state.data).toMatchObject({ state: 'merged', mergedAt: null });
    extra = { state: 'closed', merged_at: '2026-11-16T00:00:00Z' };
    await flush(() => reloadPullRequest(client, REF));
    expect(state.data).toMatchObject({ state: 'merged', mergedAt: '2026-11-16T00:00:00Z' });
    view.unmount();
  });
});

it('keys every PR file response by its verified head and never publishes previous or raced hunks', async () => {
  client = new QueryClient();
  const heads = ['a', 'b', 'c'].map((char) => char.repeat(40));
  let upstreamHead = heads[0];
  let release: (() => void) | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      expect(init?.cache).toBe('reload');
      if (!url.includes('/files?')) return Response.json({ head: { sha: upstreamHead } });
      const got = upstreamHead;
      if (got === heads[1])
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return Response.json([{ filename: 'plant.ts', patch: `@@ -1 +1 @@\n-old\n+${got}` }]);
    })
  );
  function Probe({ head }: { head: string }) {
    const query = usePullRequestFiles(REF, head, true);
    return createElement('div', null, query.data?.[0]?.patch ?? query.status);
  }
  const jsx = (head: string) =>
    createElement(QueryClientProvider, { client }, createElement(Probe, { head }));
  const view = await renderPluginComponent(jsx(heads[0]), { id: 'pull-requests', plugin });
  await vi.waitFor(() => expect(view.container.textContent).toContain(heads[0]));
  upstreamHead = heads[1];
  view.rerender(jsx(heads[1]));
  expect(view.container.textContent).toBe('pending');
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  upstreamHead = heads[2];
  release?.();
  await vi.waitFor(() => expect(view.container.textContent).toBe('error'));
  view.rerender(jsx(heads[2]));
  expect(view.container.textContent).toBe('pending');
  await vi.waitFor(() => expect(view.container.textContent).toContain(heads[2]));
  view.rerender(jsx(heads[0]));
  expect(view.container.textContent).toContain(heads[0]);
  expect(
    client
      .getQueriesData({ queryKey: PULL })
      .filter(([key, result]) => key.includes('files') && result)
  ).toHaveLength(2);
  view.unmount();
});
