// @vitest-environment jsdom
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import type { Room } from 'matrix-js-sdk';
import { act } from './testing/act';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import plugin from './index';
import { setShownPullRequest } from './shownPullRequest';
import type { PullRequest } from './github';
import { pullRequestKey, usePullRequest } from './queries';
import { trapOptions } from './testing/focusTrapStandIn';
import { githubServer } from './testing/mindroomServer';
import { linkedRoom, type TestLink, type TestWorktree } from './testing/linkedRoom';
import { emptyMatrixClient } from './testing/matrixClient';
import { ThreadPullRequestsButton } from './ThreadPullRequestsButton';
import { PullRequestLinkHoverCard } from './PullRequestCard';
import { useGitHubToken } from './token';

vi.mock('focus-trap-react', async () => ({
  default: (await import('./testing/focusTrapStandIn')).FocusTrapStandIn,
}));

const ROOM_ID = '!room:example.org';

const page = vi.hoisted(() => ({
  panel: undefined as { isOpen: boolean; open: ReturnType<typeof vi.fn> } | undefined,
}));
// The room has no MindRoom server unless a test gives one: the stand-in client knows no room.
const roomServer = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('@mindroom/client-sdk/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mindroom/client-sdk/server')>()),
  useMindroomServerStatus: () => ({ server: roomServer.current, pending: false }),
}));
vi.mock('@mindroom/client-sdk/core', async (importOriginal) => {
  const core = await importOriginal<typeof import('@mindroom/client-sdk/core')>();
  return { ...core, useRoomSidePanel: () => page.panel };
});

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const pullRequestRequests = () =>
  fetchMock.mock.calls.filter(([url]) => /\/repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(url));

const pull = (state: string, over: Record<string, unknown> = {}) => ({
  title: 'Store sessions in Redis',
  state: state === 'merged' ? 'closed' : state,
  draft: false,
  merged_at: state === 'merged' ? '2026-11-18T10:00:00Z' : null,
  head: { sha: 'abc123', ref: 'redis-sessions', repo: { full_name: 'mindroom-ai/mindroom-chat' } },
  base: { ref: 'main', repo: { full_name: 'mindroom-ai/mindroom-chat' } },
  user: { login: 'acme-builder' },
  updated_at: '2026-11-18T10:00:00Z',
  ...over,
});
// GitHub with the pull requests of `mindroom-chat` by number; one held answers when `release` runs.
const held = vi.hoisted(() => ({ release: () => {} }));
const serve = (pulls: Record<number, unknown>, hold?: number) =>
  fetchMock.mockImplementation(async (url) => {
    const number = Number(/\/pulls\/(\d+)$/.exec(url)?.[1]);
    const body = pulls[number];
    if (number === hold)
      return new Promise((resolve) => {
        held.release = () => resolve(respond(body));
      });
    return body === undefined ? respond({ message: 'Not Found' }, 404) : respond(body);
  });
const holdGitHubReplies = (body: (url: string) => unknown) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  fetchMock.mockImplementation(async (url) => {
    await held;
    return respond(body(url));
  });
  return release;
};
// Where `usePluginStorage` keeps the GitHub token of the test's account.
const TOKEN_KEY = 'mindroom.plugin:%40plugin-tester%3Aexample.org/pull-requests/githubToken';
const withToken = () => localStorage.setItem(TOKEN_KEY, 'ghp_test');
/** What another surface read anonymously of pull request `number`, as it keeps it. */
const readAnonymously = (number: number, state: PullRequest['state']) =>
  client.setQueryData(
    [...pullRequestKey({ owner: 'mindroom-ai', repo: 'mindroom-chat', number }), false],
    { state, draft: false } as PullRequest
  );
const icon = (view: View) => trigger(view).querySelector('svg')!;
const tone = (view: View) =>
  [...icon(view).classList].find((name) => name.startsWith('mrpr-tone-'));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const button = (room: Room, threadId = '$t1') => (
  <QueryClientProvider client={client}>
    <div data-testid="slot">
      <ThreadPullRequestsButton room={room} threadId={threadId} />
    </div>
  </QueryClientProvider>
);
const show = async (links: TestLink[], worktrees: TestWorktree[] = [], threadId = '$t1') => {
  const room = linkedRoom(ROOM_ID, links, worktrees);
  const view = await renderPluginComponent(button(room, threadId), { id: 'pull-requests', plugin });
  return { view, room };
};
type View = Awaited<ReturnType<typeof show>>['view'];

const WORKTREE = { path: 'worktrees/redis-sessions', branch: 'redis-sessions' };

const trigger = (view: View) => view.getByRole('button', { name: /^Pull request|^Worktree/ });
const openMenu = async (view: View) => {
  await act(async () => trigger(view).click());
  return view.getByRole('menu');
};
const search = (input: HTMLElement, query: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const rows = (view: View) =>
  view.getAllByRole('menuitem').filter((row) => row.matches('.mrpr-thread-menu-item'));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  client.clear();
  roomServer.current = undefined;
  page.panel = { isOpen: false, open: vi.fn() };
  setShownPullRequest(ROOM_ID, undefined);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => respond({ message: 'Not Found' }, 404));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

describe('ThreadPullRequestsButton', () => {
  it("is the plugin's control in the thread banner, and the room header has none", () => {
    expect(plugin.threadHeaderSlot).toEqual([ThreadPullRequestsButton]);
    expect(plugin.roomHeaderSlot).toBeUndefined();
  });

  it('renders nothing for a thread without links or a worktree', async () => {
    const { view } = await show([{ number: 1 }], [WORKTREE], '$t2');
    expect(view.getByTestId('slot').childElementCount).toBe(0);
  });

  it('names the count of pull requests and shows it beside the icon past one', async () => {
    const one = await show([{ number: 1 }]);
    expect(trigger(one.view).getAttribute('aria-label')).toBe('Pull request');
    expect(trigger(one.view).textContent).toBe('');
    one.view.unmount();
    const { view } = await show([{ number: 1 }, { number: 2 }, { thread: '$t2', number: 3 }]);
    const shown = trigger(view);
    expect(shown.getAttribute('aria-label')).toBe('Pull requests (2)');
    expect(shown.textContent).toBe('2');
    expect(shown.getAttribute('aria-haspopup')).toBe('menu');
    expect(shown.getAttribute('aria-expanded')).toBe('false');
    await openMenu(view);
    expect(view.queryByRole('searchbox')).toBeNull();
  });

  it('folds closed and merged PRs independently and reveals matches while filtering', async () => {
    withToken();
    const worktree = { ...WORKTREE, branch: 'update-navigation' };
    serve({
      1: pull('open'),
      2: pull('open', { draft: true }),
      3: pull('closed', { head: { ref: worktree.branch } }),
      4: pull('merged', { title: 'Update navigation' }),
      6: pull('merged'),
      7: pull('merged'),
    });
    const { view } = await show(
      Array.from({ length: 7 }, (_, i) => ({ number: i + 1, ...(i === 6 && { repo: 'other' }) })),
      [worktree]
    );
    await openMenu(view);
    const merged = await view.findByRole('menuitem', { name: 'Merged (3)' });
    const closed = view.getByRole('menuitem', { name: 'Closed (1)' });
    expect(rows(view).map((row) => row.textContent?.match(/#\d+/)?.[0])).toEqual([
      '#1',
      '#2',
      '#5',
      undefined,
    ]);
    const footer = rows(view).at(-1)!;
    expect(footer.textContent).toContain(worktree.path);
    // A folded PR cannot show the branch on behalf of the worktree footer.
    expect(footer.textContent).toContain(worktree.branch);
    expect(footer.closest('.mrpr-thread-menu-rows')).toBeNull();
    await act(() => merged.click());
    expect(closed.getAttribute('aria-expanded')).toBe('false');
    await act(() => closed.click());
    expect(merged.getAttribute('aria-expanded')).toBe('true');
    expect(rows(view)).toHaveLength(8);
    expect(footer.textContent).not.toContain(worktree.branch);
    expect(view.getByText('this worktree')).toBeTruthy();
    await act(() => closed.click());
    expect(footer.textContent).toContain(worktree.branch);

    const input = view.getByRole('searchbox', { name: 'Filter 7 pull requests...' });
    await search(input, 'mindroom-chat');
    for (const name of ['Closed (1)', 'Merged (2)']) {
      const fold = view.getByRole('menuitem', { name }) as HTMLButtonElement;
      expect(fold.disabled).toBe(true);
      expect(fold.getAttribute('aria-expanded')).toBe('true');
    }
    expect(rows(view)).toHaveLength(7);
    expect(footer.textContent).not.toContain(worktree.branch);
    for (const [query, result] of [
      ['NAVIGATION', '#4'],
      ['#3', '#3'],
      ['#6', '#6'],
      ['other', '#7'],
    ]) {
      await search(input, query);
      expect(view.queryByRole('menuitem', { name: /^(Closed|Merged) \(/ })).toBeNull();
      expect(rows(view)).toHaveLength(2);
      expect(rows(view)[0]?.textContent).toContain(result);
      expect(rows(view)[1]).toBe(footer);
      expect(footer.textContent?.includes(worktree.branch)).toBe(result !== '#3');
    }
    await act(() => view.getByRole('button', { name: 'Clear search' }).click());
    expect(view.getByRole('menuitem', { name: 'Closed (1)' }).ariaExpanded).toBe('false');
    expect(view.getByRole('menuitem', { name: 'Merged (3)' }).ariaExpanded).toBe('true');
  });

  it.each([
    [6, 'open'],
    [7, 'merged'],
    [7, 'draft'],
  ])('folds closed PRs as expected with %i links and one %s PR', async (count, state) => {
    withToken();
    serve({
      1: pull(state === 'draft' ? 'open' : state, { draft: state === 'draft' }),
      2: pull('closed'),
    });
    const { view } = await show(Array.from({ length: count }, (_, i) => ({ number: i + 1 })));
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    await openMenu(view);
    expect(Boolean(view.queryByRole('menuitem', { name: 'Closed (1)' }))).toBe(state === 'draft');
    const numbers = rows(view).map((row) => row.textContent?.match(/#\d+/)?.[0]);
    expect(numbers.includes('#2')).toBe(state !== 'draft');
    expect(numbers).toContain('#3');
  });

  it('shows all seven merged pull requests without a fold', async () => {
    withToken();
    const worktree = { ...WORKTREE, branch: 'refresh-fixtures' };
    const links = Array.from({ length: 7 }, (_, i) => ({ number: i + 1 }));
    const pulls = Object.fromEntries(links.map(({ number }) => [number, pull('merged')]));
    pulls[4] = pull('merged', { title: 'Refresh fixtures', head: { ref: worktree.branch } });
    serve(pulls);
    const { view } = await show(links, [worktree]);
    await view.findByRole('button', { name: 'Pull requests (7): Merged' });
    await openMenu(view);

    expect(view.queryByRole('menuitem', { name: /^Merged \(/ })).toBeNull();
    expect(rows(view)).toHaveLength(8);
    const footer = rows(view).at(-1)!;
    expect(footer.textContent).toContain(worktree.path);
    expect(footer.textContent).not.toContain(worktree.branch);
    expect(view.getByText('this worktree')).toBeTruthy();

    await search(view.getByRole('searchbox', { name: 'Filter 7 pull requests...' }), 'FIXTURES');
    expect(rows(view)).toHaveLength(2);
    expect(rows(view)[0]?.textContent).toContain('#4');
  });

  it('names a thread with only a worktree by it, and lists the worktree alone', async () => {
    const { view } = await show([], [WORKTREE]);
    expect(trigger(view).getAttribute('aria-label')).toBe('Worktree');
    expect(trigger(view).textContent).toBe('');
    await openMenu(view);
    expect(rows(view)).toHaveLength(1);
    expect(rows(view)[0]?.textContent).toContain('worktrees/redis-sessions');
    // Something the menu's focus trap can hold, or the trap throws and the button goes.
    expect(rows(view)[0]?.tabIndex).toBe(0);
  });

  it('asks GitHub once for each pull request while closed, for no checks, and not again on a second mount', async () => {
    localStorage.setItem(TOKEN_KEY, 'ghp_test');
    serve({ 1: pull('open') });
    const first = await show([{ number: 1 }, { number: 2 }], [WORKTREE]);
    await vi.waitFor(() => expect(tone(first.view)).toBe('mrpr-tone-open'));
    expect(pullRequestRequests()).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    first.view.unmount();
    // The answer and the refusal (number 2) alike are kept: neither is asked again.
    const { view } = await show([{ number: 1 }, { number: 2 }], [WORKTREE]);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(tone(view)).toBe('mrpr-tone-open');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ 1: pull('open'), 2: pull('merged') }, 'open', 'Pull requests (2): Open'],
    [{ 1: pull('merged'), 2: pull('merged') }, 'merged', 'Pull requests (2): Merged'],
    [{ 1: pull('merged'), 2: pull('closed') }, 'closed', 'Pull requests (2): Closed'],
    [
      { 1: pull('open', { draft: true }), 2: pull('open', { draft: true }) },
      'draft',
      'Pull requests (2): Draft',
    ],
    // A pull request GitHub refused counts for nothing.
    [{ 1: pull('merged') }, 'merged', 'Pull requests (2): Merged'],
  ])('takes the tone and icon of its pull requests together: %#', async (pulls, state, label) => {
    withToken();
    serve(pulls);
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await vi.waitFor(() => expect(tone(view)).toBe(`mrpr-tone-${state}`));
    expect(trigger(view).getAttribute('aria-label')).toBe(label);
    expect(icon(view).classList).toContain(
      `lucide-${
        {
          open: 'git-pull-request-arrow',
          draft: 'git-pull-request-draft',
          closed: 'git-pull-request-closed',
          merged: 'git-merge',
        }[state]
      }`
    );
  });

  it('asks GitHub nothing without a token, and takes only the answers other surfaces read', async () => {
    serve({ 1: pull('open'), 2: pull('merged') });
    const first = await show([{ number: 1 }, { number: 2 }]);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(tone(first.view)).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    first.view.unmount();
    // A chip read one: still neutral, as the other might be open.
    readAnonymously(2, 'merged');
    const second = await show([{ number: 1 }, { number: 2 }]);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(tone(second.view)).toBeUndefined();
    second.view.unmount();
    readAnonymously(1, 'merged');
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays neutral until it knows how it reaches GitHub, then goes by that answer', async () => {
    // Anonymously a chip read it merged; the GitHub account connected in MindRoom sees it open.
    readAnonymously(1, 'merged');
    serve({ 1: pull('open') });
    const mindroom = githubServer(fetchMock);
    let answerStatus = () => {};
    const request = mindroom.server.request;
    roomServer.current = {
      origin: mindroom.server.origin,
      request: vi.fn((path: string, init?: RequestInit) =>
        path === '/api/github/status'
          ? new Promise((resolve) => {
              answerStatus = () => resolve(request(path, init));
            })
          : request(path, init)
      ),
    };
    const { view } = await show([{ number: 1 }]);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(tone(view)).toBeUndefined();
    await act(async () => answerStatus());
    await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
    expect(mindroom.githubRequests().map(({ path }) => path)).toEqual([
      '/repos/mindroom-ai/mindroom-chat/pulls/1',
    ]);
  });

  it('caps banner proxy reads at four and promotes a queued read on link hover', async () => {
    const mindroom = githubServer(fetchMock);
    roomServer.current = mindroom.server;
    client.setQueryData(['pull-requests-github-status', mindroom.server.origin], {
      connected: true,
      login: 'octo',
      via: 'app',
    });
    const links = [1, 2, 3, 4, 5, 6].map((number) => ({ number }));
    const requested = () => mindroom.githubRequests().map(({ path }) => path.split('/').at(-1));
    const release = holdGitHubReplies(() => pull('merged'));
    try {
      await show(links);
      expect(client.isFetching()).toBe(links.length);
      expect(requested()).toEqual(['1', '2', '3', '4']);

      await renderPluginComponent(
        <QueryClientProvider client={client}>
          <PullRequestLinkHoverCard
            href="https://github.com/mindroom-ai/mindroom-chat/pull/6"
            roomId={ROOM_ID}
          />
        </QueryClientProvider>,
        { id: 'pull-requests', plugin, client: emptyMatrixClient }
      );
      expect(requested()).toEqual(['1', '2', '3', '4', '6']);
    } finally {
      await act(async () => {
        release();
        await vi.waitFor(() => expect(client.isFetching()).toBe(0));
      });
    }
    expect(requested()).toEqual(['1', '2', '3', '4', '6', '5']);
  });

  it.each([4, 6])('caps proxy read jobs at four for a menu with %i PRs', async (count) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const mindroom = githubServer(fetchMock);
    roomServer.current = mindroom.server;
    const links = Array.from({ length: count }, (_, i) => ({ number: i + 1 }));
    serve(Object.fromEntries(links.map(({ number }) => [number, pull('open')])));
    const { view } = await show(links);
    await view.findByRole('button', { name: `Pull requests (${count}): Open` });
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));

    // In the larger menu, the cached open PRs also refresh at the menu's 30-second threshold.
    const stale = count > 4;
    if (stale) vi.setSystemTime(Date.now() + 31_000);
    mindroom.server.request.mockClear();
    const release = holdGitHubReplies((url) => (url.includes('/pulls/') ? pull('open') : {}));
    try {
      await openMenu(view);
      expect(client.isFetching()).toBe(stale ? 2 * count : count);
      // Count each checks job once: it requests both check runs and commit statuses.
      const jobs = mindroom.githubRequests().filter(({ path }) => !path.includes('/status?'));
      expect(jobs).toHaveLength(4);
    } finally {
      await act(async () => {
        release();
        await vi.waitFor(() => expect(client.isFetching()).toBe(0));
      });
    }
    expect(mindroom.githubRequests()).toHaveLength((stale ? 3 : 2) * count);
  });

  it('leaves out a pull request whose refetch GitHub refused, also one that showed before', async () => {
    localStorage.setItem(TOKEN_KEY, 'ghp_test');
    serve({ 1: pull('open'), 2: pull('merged') });
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
    // Number 1 is gone now: its query keeps the open pull request beside the error.
    serve({ 2: pull('merged') });
    await act(async () => client.invalidateQueries());
    await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'));
    expect(trigger(view).getAttribute('aria-label')).toBe('Pull requests (2): Merged');
    // Its menu lists the refused one last too, after the merged one, as one with no answer.
    await openMenu(view);
    expect(rows(view).map((row) => row.querySelector('.mrpr-truncate')?.textContent)).toEqual([
      'mindroom-chat #2',
      'mindroom-chat #1',
    ]);
    serve({});
    await act(async () => client.invalidateQueries());
    await vi.waitFor(() => expect(tone(view)).toBeUndefined());
    expect(trigger(view).getAttribute('aria-label')).toBe('Pull requests (2)');
  });

  it('names one pull request with its state', async () => {
    withToken();
    serve({ 1: pull('merged') });
    const { view } = await show([{ number: 1 }]);
    await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'));
    expect(trigger(view).getAttribute('aria-label')).toBe('Pull request: Merged');
  });

  it('stays neutral while every pull request is refused', async () => {
    withToken();
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await vi.waitFor(() => expect(pullRequestRequests()).toHaveLength(2));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(tone(view)).toBeUndefined();
    expect(trigger(view).getAttribute('aria-label')).toBe('Pull requests (2)');
  });

  it('stays neutral while one still loads, unless those answered already make it open', async () => {
    withToken();
    serve({ 1: pull('merged'), 2: pull('open') }, 2);
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await vi.waitFor(() => expect(pullRequestRequests()).toHaveLength(2));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    // Not merged first, then open: the tone never changes once it shows.
    expect(tone(view)).toBeUndefined();
    expect(trigger(view).getAttribute('aria-label')).toBe('Pull requests (2)');
    await act(async () => held.release());
    await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
    view.unmount();
    client.clear();
    serve({ 1: pull('open'), 2: pull('merged') }, 2);
    const again = await show([{ number: 1 }, { number: 2 }]);
    await vi.waitFor(() => expect(tone(again.view)).toBe('mrpr-tone-open'));
  });

  it('keeps the branch icon, without a tone, for a thread with only a worktree, and asks nothing', async () => {
    const mindroom = githubServer(fetchMock);
    roomServer.current = mindroom.server;
    const { view } = await show([], [WORKTREE]);
    expect(icon(view).classList).toContain('lucide-git-branch');
    expect(tone(view)).toBeUndefined();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    // Not even whether the room's MindRoom server has GitHub connected.
    expect(mindroom.server.request).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists each of the thread's pull requests and its worktree, and asks for those not loaded", async () => {
    const { view } = await show([{ number: 1 }, { number: 2 }], [WORKTREE]);
    const menu = await openMenu(view);
    expect(trigger(view).getAttribute('aria-expanded')).toBe('true');
    expect(menu.getAttribute('aria-label')).toBe('Pull requests (2)');
    expect(rows(view).map((row) => row.querySelector('.mrpr-truncate')?.textContent)).toEqual([
      'mindroom-chat #1',
      'mindroom-chat #2',
      // The worktree: a row the reader hears, which does nothing.
      undefined,
    ]);
    const worktree = rows(view)[2]!;
    expect(worktree.getAttribute('aria-disabled')).toBe('true');
    expect(worktree.textContent).toContain('worktrees/redis-sessions');
    await vi.waitFor(() => expect(pullRequestRequests()).toHaveLength(2));
  });

  it('opens a row in the side panel, closes and refocuses the button', async () => {
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await openMenu(view);
    await act(async () => rows(view)[1]!.click());
    expect(page.panel?.open).toHaveBeenCalledWith({
      owner: 'mindroom-ai',
      repo: 'mindroom-chat',
      number: 2,
    });
    expect(view.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger(view));
  });

  it('closes on Escape and gives the focus back, and on a click outside', async () => {
    const { view } = await show([{ number: 1 }]);
    await openMenu(view);
    await act(async () => {
      trapOptions().escapeDeactivates?.();
    });
    expect(view.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger(view));
    await openMenu(view);
    await act(async () => {
      const outside = trapOptions().clickOutsideDeactivates;
      if (typeof outside === 'function')
        outside({ target: document.body } as unknown as MouseEvent);
    });
    expect(view.queryByRole('menu')).toBeNull();
  });

  it('closes on a press over its button, which the menu layer covers, and gives it the focus', async () => {
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await openMenu(view);
    rows(view)[1]!.focus();
    vi.spyOn(trigger(view), 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 10, y: 10, width: 56, height: 32 })
    );
    // The press lands on the menu's layer, over the button: the trap hears it outside the menu.
    const press = new MouseEvent('mousedown', { clientX: 30, clientY: 20, cancelable: true });
    const outside = trapOptions().clickOutsideDeactivates;
    let closes = false;
    await act(async () => {
      closes = typeof outside === 'function' ? outside(press) : !!outside;
    });
    expect(closes).toBe(true);
    // Nor does the press's own focusing move the focus to the gone layer afterwards.
    expect(press.defaultPrevented).toBe(true);
    expect(view.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger(view));
  });

  it('forgets an open menu when the thread loses its last link, and does not reopen with the next', async () => {
    const { view } = await show([{ number: 1 }]);
    await openMenu(view);
    view.rerender(button(linkedRoom(ROOM_ID, [])));
    expect(view.getByTestId('slot').childElementCount).toBe(0);
    view.rerender(button(linkedRoom(ROOM_ID, [{ number: 2 }])));
    expect(trigger(view).getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByRole('menu')).toBeNull();
  });

  it('keeps its button and open menu when a thread with only a worktree gains or loses its first link', async () => {
    const { view } = await show([], [WORKTREE]);
    const before = trigger(view);
    before.focus();
    await openMenu(view);
    view.rerender(button(linkedRoom(ROOM_ID, [{ number: 1 }], [WORKTREE])));
    expect(trigger(view)).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(view.queryByRole('menu')).not.toBeNull();
    view.rerender(button(linkedRoom(ROOM_ID, [], [WORKTREE])));
    expect(trigger(view)).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(view.queryByRole('menu')).not.toBeNull();
  });

  it('keeps the focus on its row when an answer reorders the rows', async () => {
    withToken();
    serve({ 1: pull('open'), 2: pull('merged') }, 1);
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await openMenu(view);
    const number = (row: HTMLElement) => row.querySelector('.mrpr-truncate')?.textContent;
    // Number 1 is not answered yet: it comes after the merged one.
    await vi.waitFor(() =>
      expect(rows(view).map(number)).toEqual(['mindroom-chat #2', 'mindroom-chat #1'])
    );
    const merged = rows(view)[0]!;
    merged.focus();
    await act(async () => held.release());
    await vi.waitFor(() =>
      expect(rows(view).map(number)).toEqual(['mindroom-chat #1', 'mindroom-chat #2'])
    );
    expect(rows(view)[1]).toBe(merged);
    expect(document.activeElement).toBe(merged);
  });

  it.each(['expanded', 'collapsed'] as const)(
    'keeps focus in the menu when a loading row moves into the %s Closed group',
    async (group) => {
      withToken();
      serve({ 1: pull('open'), 2: pull('closed'), 7: pull('closed') }, 7);
      const { view } = await show(Array.from({ length: 7 }, (_, i) => ({ number: i + 1 })));
      await openMenu(view);
      const closed = await view.findByRole('menuitem', { name: 'Closed (1)' });
      if (group === 'expanded') await act(() => closed.click());
      await vi.waitFor(() =>
        expect(pullRequestRequests().some(([url]) => url.endsWith('/pulls/7'))).toBe(true)
      );
      const waiting = view.getByRole('menuitem', { name: 'mindroom-chat #7' });
      waiting.focus();
      expect(document.activeElement).toBe(waiting);
      await act(() => held.release());
      const disclosure = await view.findByRole('menuitem', { name: 'Closed (2)' });
      if (group === 'expanded') {
        expect(disclosure.getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(waiting);
        expect(rows(view).at(-1)).toBe(waiting);
      } else {
        expect(disclosure.getAttribute('aria-expanded')).toBe('false');
        expect(waiting.isConnected).toBe(false);
        expect(document.activeElement).toBe(disclosure);
      }
    }
  );

  it('focuses the first closed PR when a refresh removes the focused Closed disclosure', async () => {
    withToken();
    serve({ 1: pull('open'), 2: pull('closed'), 3: pull('merged') });
    const { view } = await show(Array.from({ length: 7 }, (_, i) => ({ number: i + 1 })));
    await openMenu(view);
    const disclosure = await view.findByRole('menuitem', { name: 'Closed (1)' });
    disclosure.focus();
    expect(document.activeElement).toBe(disclosure);

    const ref = { owner: 'mindroom-ai', repo: 'mindroom-chat', number: 1 };
    serve({ 1: pull('closed') }, 1);
    await act(async () => {
      const refresh = client.invalidateQueries({ queryKey: pullRequestKey(ref) });
      await vi.waitFor(() =>
        expect(pullRequestRequests().filter(([url]) => url.endsWith('/pulls/1'))).toHaveLength(2)
      );
      held.release();
      await refresh;
    });
    const firstClosed = await view.findByRole('menuitem', { name: /^mindroom-chat #1/ });
    expect(disclosure.isConnected).toBe(false);
    expect(firstClosed.textContent).toContain('Closed');
    expect(document.activeElement).toBe(firstClosed);
    const merged = await view.findByRole('menuitem', { name: 'Merged (1)' });
    expect(merged.ariaExpanded).toBe('false');
  });

  it('marks the row of the pull request the open panel shows, in any letter case', async () => {
    page.panel = { isOpen: true, open: vi.fn() };
    setShownPullRequest(ROOM_ID, { owner: 'MindRoom-AI', repo: 'MindRoom-Chat', number: 2 });
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await openMenu(view);
    expect(rows(view).map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true']);
  });

  it('marks no row while the panel is closed', async () => {
    setShownPullRequest(ROOM_ID, { owner: 'mindroom-ai', repo: 'mindroom-chat', number: 2 });
    const { view } = await show([{ number: 1 }, { number: 2 }]);
    await openMenu(view);
    expect(rows(view).map((row) => row.getAttribute('aria-current'))).toEqual([null, null]);
  });

  it('links each row to GitHub where the page has no panel controls', async () => {
    page.panel = undefined;
    const { view } = await show([{ number: 7 }]);
    await openMenu(view);
    const [row] = rows(view);
    expect(row?.tagName).toBe('A');
    expect(row?.getAttribute('href')).toBe('https://github.com/mindroom-ai/mindroom-chat/pull/7');
    expect(row?.getAttribute('target')).toBe('_blank');
    expect(row?.getAttribute('rel')).toBe('noreferrer');
  });

  describe('reading again what it shows', () => {
    // Past the two minutes an answer stays fresh.
    const STALE = 121_000;
    const FIVE_MINUTES = 5 * 60_000;
    // The page coming back: iOS resuming the app, or a tab shown again.
    const comeBack = () =>
      act(async () => {
        window.dispatchEvent(new Event('visibilitychange'));
      });
    const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
    const states = (view: View) =>
      [...view.baseElement.querySelectorAll('.mrpr-details-state')].map((node) => node.textContent);

    it('with a token, reads an open pull request again when the page comes back after it went stale, and turns merged', async () => {
      withToken();
      vi.useFakeTimers({ toFake: ['Date'] });
      serve({ 1: pull('open') });
      const { view } = await show([{ number: 1 }]);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
      expect(pullRequestRequests()).toHaveLength(1);
      serve({ 1: pull('merged') });
      // While the answer is fresh, coming back asks nothing.
      await comeBack();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(pullRequestRequests()).toHaveLength(1);
      later(STALE);
      await comeBack();
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'));
      expect(pullRequestRequests()).toHaveLength(2);
      expect(trigger(view).getAttribute('aria-label')).toBe('Pull request: Merged');
    });

    it('with a token, reads an open or draft pull request again every five minutes while the page shows, a merged one not', async () => {
      withToken();
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      serve({ 1: pull('open', { draft: true }) });
      const { view } = await show([{ number: 1 }]);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-draft'));
      serve({ 1: pull('open') });
      await act(async () => vi.advanceTimersByTime(FIVE_MINUTES));
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
      expect(pullRequestRequests()).toHaveLength(2);
      // Hidden, as a backgrounded app: nothing is asked.
      focusManager.setFocused(false);
      serve({ 1: pull('merged') });
      await act(async () => vi.advanceTimersByTime(FIVE_MINUTES));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(pullRequestRequests()).toHaveLength(2);
      focusManager.setFocused(true);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'));
      expect(pullRequestRequests()).toHaveLength(3);
      // Merged is settled: no more polling.
      await act(async () => vi.advanceTimersByTime(3 * FIVE_MINUTES));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(pullRequestRequests()).toHaveLength(3);
    });

    it('with a token, its menu reads a stale answer again when it opens', async () => {
      withToken();
      vi.useFakeTimers({ toFake: ['Date'] });
      serve({ 1: pull('open'), 2: pull('merged') });
      const { view } = await show([{ number: 1 }, { number: 2 }]);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
      expect(pullRequestRequests()).toHaveLength(2);
      serve({ 1: pull('merged'), 2: pull('merged') });
      later(STALE);
      await openMenu(view);
      await vi.waitFor(() => expect(states(view)).toEqual(['Merged', 'Merged']));
      expect(pullRequestRequests()).toHaveLength(4);
      expect(tone(view)).toBe('mrpr-tone-merged');
    });

    it('refreshes only open PRs at the menu threshold and leaves selection refresh to the panel', async () => {
      withToken();
      vi.useFakeTimers({ toFake: ['Date'] });
      serve({ 1: pull('open'), 2: pull('merged') });
      const { view } = await show([{ number: 1 }, { number: 2 }]);
      const open = page.panel!.open;
      await vi.waitFor(() => expect(client.isFetching()).toBe(0));
      fetchMock.mockClear();
      serve({ 1: pull('open', { title: 'New title' }), 2: pull('merged') });
      later(31_000);
      await openMenu(view);
      await view.findByText('New title');
      expect(pullRequestRequests().map(([url]) => url.split('/').at(-1))).toEqual(['1']);

      await act(async () => view.getByRole('menuitem', { name: /#2/ }).click());
      expect(view.queryByRole('menu')).toBeNull();
      expect(pullRequestRequests().map(([url]) => url.split('/').at(-1))).toEqual(['1']);

      await openMenu(view);
      await act(async () => view.getByRole('menuitem', { name: /#2/ }).click());
      const request = { owner: 'mindroom-ai', repo: 'mindroom-chat', number: 2 };
      expect(open.mock.calls).toEqual([[request], [request]]);
      expect(open.mock.calls[1]![0]).not.toBe(open.mock.calls[0]![0]);
      expect(pullRequestRequests().map(([url]) => url.split('/').at(-1))).toEqual(['1']);
    });

    it('with a token, its menu asks nothing again for a fresh answer', async () => {
      withToken();
      serve({ 1: pull('merged') });
      const { view } = await show([{ number: 1 }]);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'));
      await openMenu(view);
      expect(states(view)).toEqual(['Merged']);
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(pullRequestRequests()).toHaveLength(1);
    });

    it('with a token, keeps the last answer of a pull request whose read again failed, until one works', async () => {
      withToken();
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      serve({ 1: pull('open'), 2: pull('merged') });
      const { view } = await show([{ number: 1 }, { number: 2 }]);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
      expect(pullRequestRequests()).toHaveLength(2);
      const failing = (url: string) =>
        /\/pulls\/1$/.test(url)
          ? respond({ message: 'Bad Gateway' }, 502)
          : respond(pull('merged'));
      fetchMock.mockImplementation(async (url) => failing(url));
      await act(async () => vi.advanceTimersByTime(FIVE_MINUTES));
      // The read and its two tries again, a second and two apart.
      await vi.waitFor(() => expect(pullRequestRequests()).toHaveLength(5), { timeout: 6_000 });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(tone(view)).toBe('mrpr-tone-open');
      expect(trigger(view).getAttribute('aria-label')).toBe('Pull requests (2): Open');
      await openMenu(view);
      const number = (row: HTMLElement) => row.querySelector('.mrpr-truncate')?.textContent;
      expect(rows(view).map(number)).toEqual(['mindroom-chat #1', 'mindroom-chat #2']);
      serve({ 1: pull('merged'), 2: pull('merged') });
      await act(async () => vi.advanceTimersByTime(FIVE_MINUTES));
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'), { timeout: 6_000 });
      expect(states(view)).toEqual(['Merged', 'Merged']);
    }, 15_000);

    it('with a token, asks nothing again by itself after GitHub refused a pull request, until asked to', async () => {
      withToken();
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      serve({ 1: pull('open') });
      const { view } = await show([{ number: 1 }]);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
      serve({});
      await act(async () => vi.advanceTimersByTime(FIVE_MINUTES));
      await vi.waitFor(() => expect(tone(view)).toBeUndefined());
      expect(pullRequestRequests()).toHaveLength(2);
      const asked = fetchMock.mock.calls.length;
      // Not on the next interval, nor when the page comes back, the window is focused or the network
      // returns, nor when
      // the menu opens stale, whose row shows no state and asks for no checks.
      await act(async () => vi.advanceTimersByTime(FIVE_MINUTES));
      later(STALE);
      await comeBack();
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      });
      await openMenu(view);
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(states(view)).toEqual([]);
      expect(fetchMock.mock.calls.length).toBe(asked);
      // What asks again on purpose (a new token, Refresh) still does.
      serve({ 1: pull('merged') });
      await act(async () => client.invalidateQueries());
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'));
      expect(pullRequestRequests()).toHaveLength(3);
    });

    it('with a token, revives no answer from before a refusal when a read after it fails', async () => {
      withToken();
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      serve({ 1: pull('open') });
      const { view } = await show([{ number: 1 }]);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
      serve({});
      await act(async () => vi.advanceTimersByTime(FIVE_MINUTES));
      await vi.waitFor(() => expect(tone(view)).toBeUndefined());
      // Refresh, and GitHub fails: the open pull request from before the refusal stays gone.
      fetchMock.mockImplementation(async () => respond({ message: 'Bad Gateway' }, 502));
      await act(async () => client.invalidateQueries());
      await vi.waitFor(() => expect(pullRequestRequests()).toHaveLength(5), { timeout: 6_000 });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(tone(view)).toBeUndefined();
      await act(async () => vi.advanceTimersByTime(2 * FIVE_MINUTES));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(pullRequestRequests()).toHaveLength(5);
      serve({ 1: pull('open') });
      await act(async () => client.invalidateQueries());
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
    }, 15_000);

    it('with a token, reads again after a refused token is removed and a working one added', async () => {
      withToken();
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      serve({ 1: pull('open') });
      const tokens = { current: undefined as ReturnType<typeof useGitHubToken> | undefined };
      const TokenForm = () => {
        tokens.current = useGitHubToken();
        return null;
      };
      const view = await renderPluginComponent(
        <QueryClientProvider client={client}>
          <TokenForm />
          <div data-testid="slot">
            <ThreadPullRequestsButton room={linkedRoom(ROOM_ID, [{ number: 1 }])} threadId="$t1" />
          </div>
        </QueryClientProvider>,
        { id: 'pull-requests', plugin }
      );
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
      fetchMock.mockImplementation(async () => respond({ message: 'Bad credentials' }, 401));
      await act(async () => vi.advanceTimersByTime(FIVE_MINUTES));
      await vi.waitFor(() => expect(tone(view)).toBeUndefined());
      await act(async () => tokens.current!.forget());
      serve({ 1: pull('merged') });
      await act(async () => tokens.current!.setToken('ghp_working'));
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'));
    });

    it('keeps an anonymous refusal through a browser token set and removed, as the menu then asks nothing', async () => {
      serve({ 1: pull('open') });
      const tokens = { current: undefined as ReturnType<typeof useGitHubToken> | undefined };
      const Chip = ({ shown }: { shown: boolean }) => {
        tokens.current = useGitHubToken();
        const ref = { owner: 'mindroom-ai', repo: 'mindroom-chat', number: 1 };
        usePullRequest(shown ? ref : undefined);
        return null;
      };
      const tree = (shown: boolean) => (
        <QueryClientProvider client={client}>
          <Chip shown={shown} />
        </QueryClientProvider>
      );
      const chip = await renderPluginComponent(tree(true), { id: 'pull-requests', plugin });
      const key = [
        ...pullRequestKey({ owner: 'mindroom-ai', repo: 'mindroom-chat', number: 1 }),
        false,
      ];
      await vi.waitFor(() => expect(client.getQueryData(key)).toBeDefined());
      // Read again, refused: the query keeps the answer before beside the 404.
      serve({});
      await act(async () => client.invalidateQueries());
      expect(client.getQueryState(key)?.status).toBe('error');
      expect(pullRequestRequests()).toHaveLength(2);
      chip.rerender(tree(false));
      await act(async () => tokens.current!.setToken('ghp_test'));
      await act(async () => tokens.current!.forget());
      chip.unmount();
      const { view } = await show([{ number: 1 }]);
      await openMenu(view);
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(pullRequestRequests()).toHaveLength(2);
    });

    it('with a token, reads a stale answer again when the window is focused while the page shows', async () => {
      withToken();
      vi.useFakeTimers({ toFake: ['Date'] });
      serve({ 1: pull('open') });
      const { view } = await show([{ number: 1 }]);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
      serve({ 1: pull('merged') });
      const focus = () =>
        act(async () => {
          window.dispatchEvent(new Event('focus'));
        });
      await focus();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(pullRequestRequests()).toHaveLength(1);
      later(STALE);
      await focus();
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-merged'));
      expect(pullRequestRequests()).toHaveLength(2);
    });

    it('without a token, asks nothing on mount, when the page comes back, on an interval or when the menu opens', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      serve({ 1: pull('merged') });
      readAnonymously(1, 'open');
      const { view } = await show([{ number: 1 }]);
      await vi.waitFor(() => expect(tone(view)).toBe('mrpr-tone-open'));
      later(STALE);
      await comeBack();
      await act(async () => vi.advanceTimersByTime(3 * FIVE_MINUTES));
      await openMenu(view);
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(states(view)).toEqual(['Open']);
      expect(tone(view)).toBe('mrpr-tone-open');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
