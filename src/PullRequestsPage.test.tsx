// @vitest-environment jsdom
import { Suspense } from 'react';
import {
  Link,
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
} from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ThreadStatus } from '@mindroom/client-sdk/room';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import plugin from './index';
import { useShownPullRequest } from './shownPullRequest';
import { THREAD_PULL_REQUEST_EVENT_TYPE } from './threadPullRequests';
import { act } from './testing/act';
import {
  addTestRoom,
  resolveTestThread,
  testMatrixClient,
  writeTestState,
} from './testing/matrixClient';
import { githubServer } from './testing/mindroomServer';

const { navigate, statuses, servers } = vi.hoisted(() => ({
  navigate: vi.fn(),
  statuses: new Map<string, ThreadStatus>(),
  servers: new Map<string, unknown>(),
}));
vi.mock('@mindroom/client-sdk/room', async (original) => ({
  ...(await original<typeof import('@mindroom/client-sdk/room')>()),
  useThreadStatuses: (threads: { roomId: string; threadId: string }[]) =>
    threads.map(({ roomId, threadId }) => statuses.get(`${roomId}/${threadId}`)),
  useThreadTitle: (_room: unknown, threadId: string) => threadId.slice(1),
  useRoomNavigate: () => ({ navigateRoomThread: navigate }),
}));
vi.mock('@mindroom/client-sdk/server', async (original) => ({
  ...(await original<typeof import('@mindroom/client-sdk/server')>()),
  useMindroomServerStatus: (roomId: string) => ({ server: servers.get(roomId), pending: false }),
}));
vi.mock('./CodeTab', () => ({ CodeTab: () => null }));

const root = '/p/pull-requests';
const ref = { owner: 'acme', repo: 'widgets', number: 42 };
const activeRoom = '!workshop:example.org';
const otherRoom = '!nursery:example.org';
const activity = (
  room: string,
  thread: string,
  state: ThreadStatus['state'],
  patch: Partial<ThreadStatus> = {}
) =>
  statuses.set(`${room}/${thread}`, {
    state,
    isActive: state === 'working',
    isResolved: state === 'done',
    hasAttention: state === 'needsYou',
    isUnread: false,
    replyCount: 1,
    ...patch,
  });
function fixture({ linked = true } = {}) {
  const client = testMatrixClient();
  const workshop = addTestRoom(client, activeRoom);
  const nursery = addTestRoom(client, otherRoom);
  workshop.name = 'Workshop';
  nursery.name = 'Nursery';
  for (const room of [workshop, nursery]) writeTestState(room, 'm.room.create', '', {});
  const link = (
    room: typeof workshop,
    id: string,
    number: number,
    setAt = '2026-10-01T00:00:00Z',
    repository = 'acme/widgets'
  ) =>
    writeTestState(
      room,
      THREAD_PULL_REQUEST_EVENT_TYPE,
      JSON.stringify([id, `${repository.toLowerCase()}#${number}`]),
      {
        url: `https://github.com/${repository}/pull/${number}`,
        set_at: setAt,
      }
    );
  if (linked) {
    link(workshop, '$Tune the motor', 42);
    link(nursery, '$Inspect the bearings', 43, '2026-10-02T00:00:00Z');
    activity(activeRoom, '$Tune the motor', 'working', { preview: 'Checking the new gear' });
  }
  return { client, workshop, nursery, link };
}

const prPayloads: Record<number, object> = {
  42: {
    title: 'Tune the motor controller',
    state: 'open',
    draft: true,
    head: { ref: 'motor-speed' },
    additions: 12,
    deletions: 3,
  },
  43: { title: 'Inspect the bearings', state: 'closed', merged_at: '2026-10-02T00:00:00Z' },
  44: { title: 'Retire the old fixture', state: 'closed' },
};
const github = vi.fn(async (url: string) => {
  const number = Number(url.match(/\/pulls\/(\d+)$/)?.[1]);
  const pr = prPayloads[number];
  return Response.json(pr ? { ...pr, mergeable: true } : [], { status: 200 });
});

function Page({ kind }: { kind: number }) {
  const params = useParams();
  const Component = plugin.pages![kind]!.Component;
  return <Component params={params} />;
}
function Probe() {
  const location = useLocation();
  const go = useNavigate();
  const navigationType = useNavigationType();
  const shown = useShownPullRequest(activeRoom);
  return (
    <>
      <output
        aria-label="Current route"
        data-shown-pr={shown?.number}
        data-navigation-type={navigationType}
        data-history-key={location.key}
      >
        {location.pathname}
      </output>
      <Link to="/home">Home rail</Link>
      <Link to={root}>Pull Requests rail</Link>
      <button type="button" onClick={() => go(-1)}>
        Browser Back
      </button>
    </>
  );
}
const router = (path: string) => (
  <MemoryRouter initialEntries={[path]}>
    <Probe />
    <Suspense fallback={null}>
      <Routes>
        <Route path="/home" element={<h1>Home</h1>} />
        <Route path={root} element={<Page kind={0} />} />
        <Route path={`${root}/:owner/:repo/:number`} element={<Page kind={1} />} />
      </Routes>
    </Suspense>
  </MemoryRouter>
);
async function setup(data = fixture(), path = root, screenSize: 'Mobile' | 'Desktop' = 'Desktop') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = <QueryClientProvider client={queryClient}>{router(path)}</QueryClientProvider>;
  const view = await renderPluginComponent(tree, {
    id: 'pull-requests',
    plugin,
    client: data.client,
    screenSize,
  });
  return {
    ...data,
    view,
    refresh: () =>
      view.rerender(<QueryClientProvider client={queryClient}>{router(path)}</QueryClientProvider>),
  };
}
const click = (element: HTMLElement) => act(async () => element.click());
const search = (input: HTMLElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = (element: Element, key: string) =>
  act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
const storageKey = (client: ReturnType<typeof testMatrixClient>) =>
  `mindroom.plugin:${encodeURIComponent(client.getSafeUserId())}/pull-requests/prPage:state`;
const prReads = () =>
  github.mock.calls.map(([url]) => url).filter((url) => /\/pulls\/\d+$/.test(url));

beforeEach(() => {
  localStorage.clear();
  statuses.clear();
  servers.clear();
  navigate.mockClear();
  github.mockClear();
  vi.stubGlobal('fetch', github);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Pull Requests page', () => {
  it('opens the working PR first on desktop and reads other PRs only on selection without auth', async () => {
    const { view } = await setup();
    const first = await view.findByRole('button', { name: /widgets #42/ });
    expect(view.queryByRole('button', { name: /^Filter repositories/ })).toBeNull();
    const second = view.getByRole('button', { name: /widgets #43/ });
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(first.getAttribute('aria-current')).toBe('true');
    expect(await view.findByRole('heading', { name: 'Tune the motor controller' })).toBeTruthy();
    expect(
      await view.findByRole('button', { name: /widgets #42.*Tune the motor controller/ })
    ).toBe(first);
    expect(view.getByLabelText('Current route').getAttribute('data-shown-pr')).toBeNull();
    expect(prReads()).toEqual(['https://api.github.com/repos/acme/widgets/pulls/42']);
    await click(second);
    expect(view.getByLabelText('Current route').textContent).toBe(`${root}/acme/widgets/43`);
    expect(await view.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
    expect(prReads()).toContain('https://api.github.com/repos/acme/widgets/pulls/43');
  });

  it('restores the root PR when browser Back returns from an explicit detail route', async () => {
    const { view } = await setup();
    expect(
      (await view.findByRole('button', { name: /widgets #42/ })).getAttribute('aria-current')
    ).toBe('true');
    await click(view.getByRole('button', { name: /widgets #43/ }));
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(view.getByRole('button', { name: 'Browser Back' }));
    expect(view.getByLabelText('Current route').textContent).toBe(root);
    expect(view.getByRole('button', { name: /widgets #42/ }).getAttribute('aria-current')).toBe(
      'true'
    );
    expect(await view.findByRole('heading', { name: 'Tune the motor controller' })).toBeTruthy();
  });

  it('restores the root fallback on Back after a remount, but keeps the chosen PR for the rail', async () => {
    const { view } = await setup();
    const back = view.getByRole('button', { name: 'Browser Back' });
    const home = view.getByRole('link', { name: 'Home rail' });
    await view.findByRole('heading', { name: 'Tune the motor controller' });
    await click(view.getByRole('button', { name: /widgets #43/ }));
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(home);
    await click(back);
    expect(view.getByLabelText('Current route').textContent).toBe(`${root}/acme/widgets/43`);
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(back);
    expect(view.getByLabelText('Current route').textContent).toBe(root);
    expect(await view.findByRole('heading', { name: 'Tune the motor controller' })).toBeTruthy();

    await click(home);
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    expect(await view.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
  });

  it('restores selection, filters and scroll after leaving; a fresh client keeps the PR through sync', async () => {
    const data = fixture();
    data.link(data.nursery, '$Upgrade the jig', 44, undefined, 'acme/gadgets');
    const { view } = await setup(data);
    await click(await view.findByRole('button', { name: /widgets #43/ }));
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(view.getByRole('button', { name: 'Draft' }));
    await click(view.getByRole('button', { name: 'Active' }));
    await search(view.getByRole('searchbox', { name: 'Search pull requests' }), '#42');
    await click(view.getByRole('button', { name: 'Filter repositories' }));
    expect(view.queryByRole('checkbox', { name: /^acme$/i })).toBeNull();
    await click(view.getByRole('checkbox', { name: /widgets/ }));
    const list = view.getByRole('region', { name: 'Pull Requests' });
    await act(async () => {
      list.scrollTop = 120;
      list.dispatchEvent(new Event('scroll'));
    });

    await click(view.getByRole('link', { name: 'Home rail' }));
    expect(view.queryByRole('region', { name: 'Pull Requests' })).toBeNull();
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    expect(view.getByRole('region', { name: 'Pull Requests' }).scrollTop).toBe(120);
    expect(await view.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
    view.unmount();

    const syncing = fixture({ linked: false });
    const { view: reloaded } = await setup(syncing);
    expect(reloaded.getByDisplayValue('#42')).toBeTruthy();
    expect(reloaded.getByRole('button', { name: 'Draft', pressed: true })).toBeTruthy();
    expect(reloaded.getByRole('button', { name: 'Active', pressed: true })).toBeTruthy();
    expect(reloaded.getByRole('button', { name: 'Filter repositories: widgets' })).toBeTruthy();
    expect(reloaded.getByText('0 / 0')).toBeTruthy();
    await act(async () => syncing.link(syncing.workshop, '$Tune the motor', 42));
    expect(
      await reloaded.findByRole('heading', { name: 'Tune the motor controller' })
    ).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(storageKey(syncing.client))!)).toMatchObject({
      selectedKey: 'acme/widgets#43',
    });
    await act(async () => syncing.link(syncing.nursery, '$Inspect the bearings', 43));
    expect(await reloaded.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
    expect(reloaded.getByText('1 / 2')).toBeTruthy();
  });

  it('retries restoring scroll when a title search needs metadata to render its rows', async () => {
    const { view } = await setup();
    await view.findByRole('heading', { name: 'Tune the motor controller' });
    await search(view.getByRole('searchbox'), 'motor controller');
    const list = view.getByRole('region', { name: 'Pull Requests' });
    await act(async () => {
      list.scrollTop = 120;
      list.dispatchEvent(new Event('scroll'));
    });
    await click(view.getByRole('link', { name: 'Home rail' }));

    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    const attempts: number[] = [];
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (
      this: Element,
      value: number
    ) {
      // jsdom has no layout; model the browser clamping the scroll offset without list rows.
      const applied = this.querySelector('.mrpr-pr-row') ? value : 0;
      scrollTop.set!.call(this, applied);
      attempts.push(applied);
      if (applied !== value) this.dispatchEvent(new Event('scroll'));
    });
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    await view.findByRole('button', { name: /widgets #42.*Tune the motor controller/ });
    expect(attempts).toEqual([0, 120]);
    expect(view.getByRole('region', { name: 'Pull Requests' }).scrollTop).toBe(120);
  });

  it('filters the page by repository and clears it together with the other filters', async () => {
    const data = fixture();
    data.link(data.nursery, '$Upgrade the jig', 44, undefined, 'acme/gadgets');
    data.link(data.nursery, '$Paint the hub', 45, undefined, 'northwind/widgets');
    const { view } = await setup(data, root, 'Mobile');
    const trigger = view.getByRole('button', { name: 'Filter repositories' });
    await click(trigger);
    await click(view.getByRole('checkbox', { name: 'northwind/widgets' }));
    await press(view.getByRole('searchbox', { name: 'Filter repositories...' }), 'Escape');
    expect(view.getByText('1 / 4')).toBeTruthy();
    expect(view.getByRole('button', { name: /widgets #45/ })).toBeTruthy();
    expect(view.queryByRole('button', { name: /widgets #42/ })).toBeNull();

    await click(view.getByRole('button', { name: 'Merged' }));
    await click(view.getByRole('button', { name: 'Active' }));
    await search(view.getByRole('searchbox'), 'nothing');
    expect(view.getByText('0 / 4')).toBeTruthy();
    await click(view.getByRole('button', { name: 'Clear filters' }));
    expect(trigger.textContent).toBe('Repositories');
    expect(view.getByRole('button', { name: 'All', pressed: true })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Active', pressed: false })).toBeTruthy();
    expect((view.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    expect(view.getAllByRole('button', { name: /#4[2-5]/ })).toHaveLength(4);
  });

  it('reads changes from another tab and keeps unlinked repository filters clearable', async () => {
    const { view, client } = await setup(fixture(), root, 'Mobile');
    const key = storageKey(client);
    const receive = (newValue: string) =>
      act(async () => {
        localStorage.setItem(key, newValue);
        window.dispatchEvent(
          new StorageEvent('storage', { key, newValue, storageArea: localStorage })
        );
      });
    await receive('{broken json');
    expect(view.getByRole('button', { name: 'All', pressed: true })).toBeTruthy();
    await receive(
      JSON.stringify({
        search: 3,
        state: 'invalid',
        active: 'true',
        owners: [null, 'NORTHWIND', 'northwind'],
        repos: ['ACME/Gadgets', 3, 'acme/gadgets'],
      })
    );
    expect(view.getByText('0 / 2')).toBeTruthy();
    const trigger = view.getByRole('button', { name: 'Filter repositories: 2 repos' });
    await click(trigger);
    expect(view.getByRole('checkbox', { name: 'northwind', checked: true })).toBeTruthy();
    expect(view.getByRole('checkbox', { name: 'acme/gadgets', checked: true })).toBeTruthy();
    await click(view.getByRole('button', { name: 'Clear' }));
    expect(view.getByRole('dialog')).toBeTruthy();
    await press(view.getByRole('searchbox', { name: 'Filter repositories...' }), 'Escape');
    expect(view.queryByRole('button', { name: /^Filter repositories/ })).toBeNull();
    expect(document.activeElement).toBe(
      view.getByRole('searchbox', { name: 'Search pull requests' })
    );
    expect(view.getByRole('button', { name: /widgets #42/ })).toBeTruthy();
  });

  it('keeps state for the current Matrix client when storage is full', async () => {
    const { view } = await setup();
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key.endsWith('/prPage:state')) throw new DOMException('Full', 'QuotaExceededError');
      write.call(this, key, value);
    });
    await click(await view.findByRole('button', { name: /widgets #43/ }));
    await search(view.getByRole('searchbox'), '#43');
    await click(view.getByRole('link', { name: 'Home rail' }));
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    expect(await view.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
    expect(view.getByDisplayValue('#43')).toBeTruthy();
    view.unmount();
    const fresh = await setup();
    expect(
      await fresh.view.findByRole('heading', { name: 'Tune the motor controller' })
    ).toBeTruthy();
    expect(fresh.view.queryByDisplayValue('#43')).toBeNull();
  });

  it('does not push a duplicate history entry when clicking the PR already in the URL', async () => {
    const { view } = await setup(fixture(), `${root}/Acme/Widgets/43`);
    const path = view.getByLabelText('Current route');
    const historyKey = path.getAttribute('data-history-key');
    await click(await view.findByRole('button', { name: /widgets #43/ }));
    expect(path.getAttribute('data-history-key')).toBe(historyKey);
    expect(path.textContent).toBe(`${root}/Acme/Widgets/43`);
  });

  it('does not save a detail URL carried over from another account', async () => {
    const account = fixture();
    const key = storageKey(account.client);
    const saved = JSON.stringify({ selectedKey: 'acme/widgets#43' });
    localStorage.setItem(key, saved);

    // The active account has switched, but the router has not left the previous account's PR.
    const { view } = await setup(account, `${root}/northwind/harbor/42`);
    await view.findByRole('heading', { name: 'Tune the motor controller' });
    expect(localStorage.getItem(key)).toBe(saved);
    await click(view.getByRole('link', { name: 'Home rail' }));
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    expect(await view.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
  });

  it('uses each PR’s latest session room for authenticated metadata, and filters by state, text and active sessions', async () => {
    const data = fixture();
    data.link(data.nursery, '$Polish jig', 44);
    data.link(data.nursery, '$Older motor discussion', 42, '2026-09-01T00:00:00Z');
    const shop = githubServer(github, undefined, 'https://workshop.example.org');
    const nursery = githubServer(github, undefined, 'https://nursery.example.org');
    servers.set(activeRoom, shop.server);
    servers.set(otherRoom, nursery.server);
    const { view } = await setup(data);
    const row = await view.findByRole('button', { name: /widgets #42.*Tune the motor controller/ });
    expect(row.textContent).toContain('+12');
    const closed = await view.findByRole('button', { name: 'Closed' });
    expect(shop.githubRequests().map(({ path }) => path)).toContain('/repos/acme/widgets/pulls/42');
    expect(nursery.githubRequests().map(({ path }) => path)).toContain(
      '/repos/acme/widgets/pulls/44'
    );
    expect(nursery.githubRequests().map(({ path }) => path)).not.toContain(
      '/repos/acme/widgets/pulls/42'
    );
    await click(closed);
    expect(view.queryByRole('button', { name: /widgets #42/ })).toBeNull();
    expect(
      view.getByRole('button', { name: /widgets #44/ }).getAttribute('aria-current')
    ).toBeNull();
    expect(view.getByRole('heading', { name: 'Tune the motor controller' })).toBeTruthy();
    await click(view.getByRole('button', { name: 'Merged' }));
    expect(view.getByRole('button', { name: /widgets #43/ })).toBeTruthy();
    await click(view.getByRole('button', { name: 'Draft' }));
    expect(view.getByRole('button', { name: /widgets #42/ })).toBeTruthy();
    await click(view.getByRole('button', { name: 'All' }));
    const field = view.getByRole('searchbox');
    for (const text of ['acme/widgets', '#42', 'motor controller', 'MOTOR-SPEED', 'Workshop']) {
      await search(field, text);
      expect(view.getByRole('button', { name: /widgets #42/ })).toBeTruthy();
    }
    await search(field, 'Nursery');
    await click(view.getByRole('button', { name: 'Active' }));
    expect(view.getByRole('button', { name: /widgets #42/ })).toBeTruthy();
    expect(view.queryByRole('button', { name: /widgets #43/ })).toBeNull();
    await search(field, 'No such project');
    expect(view.getByText('No pull requests match your filters')).toBeTruthy();
    await click(view.getByRole('button', { name: 'Clear filters' }));
    expect(view.getByRole('button', { name: /widgets #43/ })).toBeTruthy();
  });

  it('keeps the open PR, room and draft when activity reorders or filters out the PR', async () => {
    const data = fixture();
    data.link(data.nursery, '$Second motor session', 42, '2026-09-01T00:00:00Z');
    const shop = githubServer(github, undefined, 'https://workshop.example.org');
    const nursery = githubServer(github, undefined, 'https://nursery.example.org');
    servers.set(activeRoom, shop.server);
    servers.set(otherRoom, nursery.server);
    const { view, refresh } = await setup(data);
    await view.findByRole('heading', { name: 'Tune the motor controller' });
    await click(view.getByRole('button', { name: 'Active' }));
    await click(view.getByRole('button', { name: '+ New session' }));
    const prompt = view.getByRole('textbox', { name: 'Prompt' });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        prompt,
        'Keep the draft.'
      );
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
    });
    activity(otherRoom, '$Second motor session', 'idle', { lastActivityTs: Date.UTC(2026, 9, 5) });
    activity(otherRoom, '$Inspect the bearings', 'working', {
      lastActivityTs: Date.UTC(2026, 9, 6),
    });
    await act(async () => refresh());
    const rows = view.getAllByRole('button', { name: /widgets #\d+/ });
    expect(rows[0]?.textContent).toContain('#43');
    expect(rows[1]?.getAttribute('aria-current')).toBe('true');
    expect(view.getByRole('textbox', { name: 'Prompt' })).toBe(prompt);
    expect((prompt as HTMLTextAreaElement).value).toBe('Keep the draft.');
    expect(nursery.githubRequests().map(({ path }) => path)).not.toContain(
      '/repos/acme/widgets/pulls/42'
    );
    activity(activeRoom, '$Tune the motor', 'done');
    await act(async () => refresh());
    expect(view.queryByRole('button', { name: /widgets #42/ })).toBeNull();
    expect(view.getByRole('textbox', { name: 'Prompt' })).toBe(prompt);
    expect((prompt as HTMLTextAreaElement).value).toBe('Keep the draft.');
    await click(view.getByRole('button', { name: 'Close' }));
    await click(view.getByRole('button', { name: 'Active' }));
    await act(async () => data.workshop.updateMyMembership('leave'));
    await vi.waitFor(() =>
      expect(nursery.githubRequests().map(({ path }) => path)).toContain(
        '/repos/acme/widgets/pulls/42'
      )
    );
    expect(view.getByRole('button', { name: /widgets #42/ }).getAttribute('aria-current')).toBe(
      'true'
    );
    await act(async () =>
      writeTestState(
        data.nursery,
        THREAD_PULL_REQUEST_EVENT_TYPE,
        JSON.stringify(['$Second motor session', 'acme/widgets#42']),
        {}
      )
    );
    expect(view.getByRole('button', { name: /widgets #43/ }).getAttribute('aria-current')).toBe(
      'true'
    );
  });

  it('keeps the replacement root PR open when a filter hides it after unlinking the saved PR', async () => {
    const data = fixture();
    data.link(data.nursery, '$Retire the fixture', 44);
    localStorage.setItem(
      storageKey(data.client),
      JSON.stringify({ selectedKey: 'acme/widgets#42' })
    );
    const { view } = await setup(data);
    await view.findByRole('heading', { name: 'Tune the motor controller' });

    await act(async () =>
      writeTestState(
        data.workshop,
        THREAD_PULL_REQUEST_EVENT_TYPE,
        JSON.stringify(['$Tune the motor', 'acme/widgets#42']),
        {}
      )
    );
    const replacement = await view.findByRole('heading', { name: 'Inspect the bearings' });
    await search(view.getByRole('searchbox'), '#44');
    expect(view.getByRole('button', { name: /widgets #44/ })).toBeTruthy();
    expect(view.queryByRole('button', { name: /widgets #43/ })).toBeNull();
    expect(view.getByRole('heading', { name: 'Inspect the bearings' })).toBe(replacement);
  });

  it('keeps unloaded anonymous PRs selectable below known status matches without list requests', async () => {
    const { view } = await setup(fixture(), root, 'Mobile');
    await click(view.getByRole('button', { name: 'Merged' }));
    expect(view.getByText(/haven’t been loaded from GitHub yet/)).toBeTruthy();
    expect(view.getByRole('button', { name: /widgets #42/ })).toBeTruthy();
    expect(view.getByRole('button', { name: /widgets #43/ })).toBeTruthy();
    expect(prReads()).toEqual([]);
    await click(view.getByRole('button', { name: /widgets #43/ }));
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(view.getByRole('button', { name: 'Back to Pull Requests' }));
    await click(view.getByRole('button', { name: 'Merged' }));
    const rows = view.getAllByRole('button', { name: /widgets #\d+/ });
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('#43'),
      expect.stringContaining('#42'),
    ]);
    expect(prReads()).toEqual(['https://api.github.com/repos/acme/widgets/pulls/43']);
  });

  it('uses live activity then link time and PR key to order non-working sessions', async () => {
    const data = fixture({ linked: false });
    data.link(data.workshop, '$First link', 43);
    data.link(data.workshop, '$Second link', 42);
    data.link(data.nursery, '$Recent link', 44, '2026-10-02T00:00:00Z');
    activity(activeRoom, '$First link', 'needsYou', { lastActivityTs: Date.UTC(2026, 9, 3) });
    data.link(data.nursery, '$Tied link', 45, '2026-10-02T00:00:00Z');
    const { view } = await setup(data, root, 'Mobile');
    const rows = () =>
      view.getAllByRole('button', { name: /widgets #\d+/ }).map((row) => row.textContent);
    expect(rows()).toEqual([43, 44, 45, 42].map((number) => expect.stringContaining(`#${number}`)));
    await click(view.getByRole('button', { name: 'Active' }));
    expect(rows()).toEqual([expect.stringContaining('#43')]);
  });

  it('shows live status and preview, folds resolved sessions, and jumps to the thread with the PR panel on desktop', async () => {
    const data = fixture();
    for (const [id, state] of [
      ['$Ready to review', 'needsYou'],
      ['$Paused', 'later'],
      ['$Quiet', 'idle'],
    ] as const) {
      data.link(data.workshop, id, 42);
      activity(activeRoom, id, state);
    }
    data.link(data.workshop, '$Not indexed yet', 42);
    data.link(data.nursery, '$Old investigation', 42);
    resolveTestThread(data.nursery, '$Old investigation');
    const { view, refresh } = await setup(data, `${root}/acme/widgets/42`);
    const linked = await view.findByRole('region', { name: 'Linked sessions' });
    expect(
      linked.compareDocumentPosition(await view.findByRole('tab', { name: 'Summary' })) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(linked.textContent).toContain('Checking the new gear');
    expect(view.queryByText('Threads', { exact: true })).toBeNull();
    for (const status of ['Working', 'Needs you', 'Later', 'Idle', 'Open'])
      expect(linked.textContent).toContain(status);
    expect(view.queryByRole('button', { name: /Old investigation/ })).toBeNull();
    await click(view.getByRole('button', { name: 'Show 1 resolved' }));
    expect(view.getByRole('button', { name: /Old investigation.*Done/ })).toBeTruthy();
    await click(view.getByRole('button', { name: /^Tune the motor\s*Working/ }));
    expect(navigate).toHaveBeenCalledWith(activeRoom, '$Tune the motor', {
      sidePanel: { pluginId: 'pull-requests', panelId: 'pull-request', request: ref },
    });
    activity(activeRoom, '$Tune the motor', 'done');
    refresh();
    expect(view.getByRole('button', { name: /^Tune the motor\s*Done/ })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Close pull request panel' })).toBeNull();
  });

  it('keeps mobile list and detail separate, navigates back, and jumps without a side panel', async () => {
    const { view } = await setup(fixture(), root, 'Mobile');
    expect(await view.findByRole('heading', { name: 'Pull Requests' })).toBeTruthy();
    expect(view.queryByRole('region', { name: 'Linked sessions' })).toBeNull();
    expect(prReads()).toEqual([]);
    await search(view.getByRole('searchbox'), '#42');
    await act(async () => {
      const list = view.getByRole('region', { name: 'Pull Requests' });
      list.scrollTop = 96;
      list.dispatchEvent(new Event('scroll'));
    });
    await click(view.getByRole('button', { name: /widgets #42/ }));
    expect(view.queryByRole('heading', { name: 'Pull Requests' })).toBeNull();
    await click(view.getByRole('button', { name: /Tune the motor.*Working/ }));
    expect(navigate).toHaveBeenCalledWith(activeRoom, '$Tune the motor', undefined);
    await click(view.getByRole('button', { name: 'Back to Pull Requests' }));
    expect(view.getByLabelText('Current route').textContent).toBe(root);
    expect(view.getByLabelText('Current route').getAttribute('data-navigation-type')).toBe('POP');
    expect(view.getByRole('heading', { name: 'Pull Requests' })).toBeTruthy();
    expect(view.getByDisplayValue('#42')).toBeTruthy();
    expect(view.getByRole('region', { name: 'Pull Requests' }).scrollTop).toBe(96);
    expect(view.queryByRole('region', { name: 'Linked sessions' })).toBeNull();
  });

  it('replaces a directly opened mobile detail route with the list', async () => {
    const { view } = await setup(fixture(), `${root}/acme/widgets/42`, 'Mobile');
    await click(await view.findByRole('button', { name: 'Back to Pull Requests' }));
    expect(view.getByLabelText('Current route').textContent).toBe(root);
    expect(view.getByLabelText('Current route').getAttribute('data-navigation-type')).toBe(
      'REPLACE'
    );
  });

  it.each(['0', '-2', '4.2', '9007199254740993', '4%2F5'])(
    'does not open an invalid mobile PR number (%s)',
    async (number) => {
      const { view } = await setup(fixture(), `${root}/acme/widgets/${number}`, 'Mobile');
      expect(await view.findByRole('heading', { name: 'Pull Requests' })).toBeTruthy();
      expect(view.queryByRole('region', { name: 'Linked sessions' })).toBeNull();
    }
  );

  it('explains an empty list and supports a direct link to a PR that has no sessions yet', async () => {
    const data = fixture({ linked: false });
    const empty = await setup(data);
    expect(await empty.view.findByText(/Once a pull request is linked/)).toBeTruthy();
    empty.view.unmount();
    const { view } = await setup(data, `${root}/acme/widgets/42`, 'Mobile');
    expect(await view.findByRole('button', { name: '+ New session' })).toBeTruthy();
    expect(view.getByText('No linked sessions yet.')).toBeTruthy();
    await click(view.getByRole('button', { name: '+ New session' }));
    expect(view.getByRole('dialog', { name: 'New session on acme/widgets #42' })).toBeTruthy();
  });

  it('leaves rail visibility to the host and only shows a dot for active linked sessions', async () => {
    const data = fixture({ linked: false });
    const useRailState = plugin.railTabs![0]!.useState!;
    function State() {
      return <output>{JSON.stringify(useRailState())}</output>;
    }
    const view = await renderPluginComponent(<State />, {
      id: 'pull-requests',
      plugin,
      client: data.client,
    });
    expect(view.getByRole('status').textContent).toBe('{"dot":false}');
    await act(async () => data.link(data.workshop, '$Tune the motor', 42));
    expect(view.getByRole('status').textContent).toBe('{"dot":false}');
    activity(activeRoom, '$Tune the motor', 'working');
    view.rerender(<State />);
    expect(view.getByRole('status').textContent).toBe('{"dot":true}');
    await act(async () =>
      writeTestState(
        data.workshop,
        THREAD_PULL_REQUEST_EVENT_TYPE,
        JSON.stringify(['$Tune the motor', 'acme/widgets#42']),
        {}
      )
    );
    expect(view.getByRole('status').textContent).toBe('{"dot":false}');
  });
});
