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
import { afterEach, beforeEach, vi } from 'vitest';
import plugin from '../index';
import { useShownPullRequest } from '../shownPullRequest';
import { THREAD_PULL_REQUEST_EVENT_TYPE } from '../threadPullRequests';
import { act } from './act';
import { addTestRoom, testMatrixClient, writeTestState } from './matrixClient';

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
vi.mock('../CodeTab', () => ({ CodeTab: () => null }));

export const root = '/p/pull-requests';
export const activeRoom = '!workshop:example.org';
export const otherRoom = '!nursery:example.org';
export const activity = (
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
export function fixture({ linked = true } = {}) {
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
export const github = vi.fn(async (url: string) => {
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
export async function setup(
  data = fixture(),
  path = root,
  screenSize: 'Mobile' | 'Desktop' = 'Desktop'
) {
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
export const click = (element: HTMLElement) => act(async () => element.click());
export const fill = (field: HTMLElement, value: string) =>
  act(async () => {
    const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!;
    set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
export const press = (element: Element, key: string) =>
  act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
export const storageKey = (client: ReturnType<typeof testMatrixClient>) =>
  `mindroom.plugin:${encodeURIComponent(client.getSafeUserId())}/pull-requests/prPage:state`;
export const prReads = () =>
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
  vi.useRealTimers();
});

export { navigate, servers };
