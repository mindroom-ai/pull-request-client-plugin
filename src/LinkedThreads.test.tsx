// @vitest-environment jsdom
import { ClientEvent, RoomEvent, RoomStateEvent } from 'matrix-js-sdk';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import plugin from './index';
import { LinkedThreads, PanelLinkedThreadsButton } from './LinkedThreads';
import { THREAD_PULL_REQUEST_EVENT_TYPE, usePullRequestLinkedThreads } from './threadPullRequests';
import { act } from './testing/act';
import { trapOptions } from './testing/focusTrapStandIn';
import {
  addTestRoom,
  resolveTestThread,
  testMatrixClient,
  writeTestState,
} from './testing/matrixClient';

const mocks = vi.hoisted(() => ({
  shown: undefined as string | undefined,
  title: vi.fn((_: unknown, id: string) => id.slice(1)),
  navigate: vi.fn(),
  closePanel: vi.fn(),
}));
vi.mock('@mindroom/client-sdk/room', async (original) => ({
  ...(await original<typeof import('@mindroom/client-sdk/room')>()),
  useShownThread: () => mocks.shown,
  useRoomNavigate: () => ({ navigateRoomThread: mocks.navigate }),
  useThreadTitle: mocks.title,
}));
vi.mock('@mindroom/client-sdk/core', async (original) => ({
  ...(await original<typeof import('@mindroom/client-sdk/core')>()),
  useRoomSidePanel: () => ({ close: mocks.closePanel }),
}));
vi.mock('focus-trap-react', async () => ({
  default: (await import('./testing/focusTrapStandIn')).FocusTrapStandIn,
}));

const ROOM = '!local:example.org';
const OTHER = '!other:example.org';
const REF = { owner: 'fable-labs', repo: 'paper-kite', number: 200 };
const link = (room: ReturnType<typeof addTestRoom>, id: string, day = 1, linked = true) =>
  writeTestState(
    room,
    THREAD_PULL_REQUEST_EVENT_TYPE,
    JSON.stringify([id, `${REF.owner}/${REF.repo}#${REF.number}`]),
    linked
      ? {
          url: `https://github.com/${REF.owner}/${REF.repo}/pull/${REF.number}`,
          set_at: `2026-11-${String(day).padStart(2, '0')}T10:00:00Z`,
        }
      : {}
  );
const click = (element: HTMLElement) => act(async () => element.click());
const search = (element: HTMLElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, text);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
const render = (
  ui: React.ReactElement,
  client: ReturnType<typeof testMatrixClient>,
  options?: Pick<Parameters<typeof renderPluginComponent>[1], 'frame' | 'screenSize'>
) => renderPluginComponent(ui, { id: 'pull-requests', plugin, client, ...options });

function Surface({
  toolbar,
  chips,
  menu,
  fromPanel = true,
}: {
  toolbar?: boolean;
  chips?: boolean;
  menu?: boolean;
  fromPanel?: boolean;
}) {
  const threads = usePullRequestLinkedThreads(REF, ROOM);
  return toolbar ? (
    <PanelLinkedThreadsButton threads={threads} pullRequest={REF} />
  ) : (
    <LinkedThreads
      threads={threads}
      fromPanel={fromPanel ? REF : undefined}
      chips={chips}
      menu={menu}
    />
  );
}

beforeEach(() => {
  mocks.shown = undefined;
  vi.clearAllMocks();
});

describe('Matrix linked thread index', () => {
  it('reads joined rooms, orders current / same-room / other / resolved, and reacts to Matrix state', async () => {
    const client = testMatrixClient();
    const local = addTestRoom(client, ROOM);
    const other = addTestRoom(client, OTHER);
    const invite = addTestRoom(client, '!invite:example.org', false);
    link(local, '$Current', 1);
    link(local, '$Local', 2);
    link(other, '$Remote', 3);
    link(other, '$FirstDone', 4);
    resolveTestThread(other, '$FirstDone');
    link(local, '$LatestDone', 5);
    resolveTestThread(local, '$LatestDone');
    link(invite, '$Invited');
    mocks.shown = '$Current';
    const Probe = () => (
      <output>
        {usePullRequestLinkedThreads(REF, ROOM)
          .map(({ threadId, resolved }) => `${threadId}${resolved ? '!' : ''}`)
          .join(' ')}
      </output>
    );
    const view = await render(
      <>
        <Probe />
        <Probe />
      </>,
      client
    );
    const results = () =>
      [...view.container.querySelectorAll('output')].map((node) => node.textContent);
    const both = (text: string) => expect(results()).toEqual([text, text]);
    const events = [
      RoomStateEvent.Events,
      ClientEvent.Room,
      RoomEvent.MyMembership,
      RoomEvent.Name,
    ] as const;
    for (const event of events) expect(client.listenerCount(event)).toBe(1);
    both('$Current $Local $Remote $LatestDone! $FirstDone!');
    await act(async () =>
      writeTestState(other, 'm.room.pinned_events', '', { pinned: ['$FirstDone'] })
    );
    both('$Current $Local $FirstDone $Remote $LatestDone!');
    await act(async () => resolveTestThread(other, '$Remote'));
    both('$Current $Local $FirstDone $LatestDone! $Remote!');
    await act(async () => link(local, '$Local', 1, false));
    both('$Current $FirstDone $LatestDone! $Remote!');
    await act(async () => other.updateMyMembership('leave'));
    both('$Current $LatestDone!');
    await act(async () => invite.updateMyMembership('join'));
    both('$Current $Invited $LatestDone!');
    await act(async () => link(addTestRoom(client, '!new:example.org'), '$New', 10));
    both('$Current $New $Invited $LatestDone!');
    view.unmount();
    for (const event of events) expect(client.listenerCount(event)).toBe(0);
    expect(mocks.title).not.toHaveBeenCalled();
    const switched = await render(<Probe />, testMatrixClient());
    expect(switched.getByRole('status').textContent).toBe('');
  });
});

describe('Linked thread navigation', () => {
  it('opens the floating list, focuses its trigger on Escape, and opens the PR in the destination without changing the filled layout', async () => {
    const client = testMatrixClient();
    const local = addTestRoom(client, ROOM);
    link(local, '$Current');
    link(local, '$Follow-up');
    mocks.shown = '$Current';
    const setLayout = vi.fn();
    const view = await render(<Surface toolbar />, client, {
      frame: { layout: 'filled', label: 'PR', setLayout },
    });
    const trigger = view.getByRole('button', { name: 'Linked threads (2)' });
    expect(mocks.title).not.toHaveBeenCalled();
    await click(trigger);
    const current = view.getByRole('button', { name: 'Current Current' });
    current.focus();
    await act(async () => {
      trapOptions().escapeDeactivates?.();
    });
    expect(view.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await click(trigger);
    await click(view.getByRole('button', { name: 'Follow-up' }));
    expect(view.queryByRole('dialog')).toBeNull();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(ROOM, '$Follow-up', {
      sidePanel: { pluginId: 'pull-requests', panelId: 'pull-request', request: REF },
    });
    expect(setLayout).not.toHaveBeenCalled();
    expect(mocks.closePanel).not.toHaveBeenCalled();
  });

  it('opens the same PR from a single linked thread in another room', async () => {
    const client = testMatrixClient();
    link(addTestRoom(client, OTHER), '$Remote');
    mocks.shown = '$Remote';
    const setLayout = vi.fn();
    const view = await render(<Surface toolbar />, client, {
      frame: { layout: 'filled', label: 'PR', setLayout },
    });
    await click(view.getByRole('button', { name: 'Linked thread: Remote' }));
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(OTHER, '$Remote', {
      sidePanel: { pluginId: 'pull-requests', panelId: 'pull-request', request: REF },
    });
    expect(setLayout).not.toHaveBeenCalled();
    expect(mocks.closePanel).not.toHaveBeenCalled();
  });

  it('navigates without opening a PR when the linked list is outside the panel', async () => {
    const client = testMatrixClient();
    link(addTestRoom(client, ROOM), '$Local');
    const view = await render(<Surface fromPanel={false} />, client);
    await click(view.getByRole('button', { name: 'Local' }));
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(ROOM, '$Local');
    expect(mocks.closePanel).not.toHaveBeenCalled();
  });

  it('closes a floating list on a press over its covered trigger and restores focus', async () => {
    const client = testMatrixClient();
    const local = addTestRoom(client, ROOM);
    link(local, '$First');
    link(local, '$Second');
    const view = await render(<Surface toolbar />, client);
    const trigger = view.getByRole('button', { name: 'Linked threads (2)' });
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 10, y: 10, width: 56, height: 32 })
    );
    await click(trigger);
    view.getByRole('button', { name: 'First' }).focus();
    const press = new MouseEvent('mousedown', { clientX: 30, clientY: 20, cancelable: true });
    await act(async () => {
      const outside = trapOptions().clickOutsideDeactivates;
      if (typeof outside === 'function') outside(press);
    });
    expect(press.defaultPrevented).toBe(true);
    expect(view.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('unfills the single Current thread without navigating; beside, its chip is disabled', async () => {
    const client = testMatrixClient();
    link(addTestRoom(client, ROOM), '$Current thread');
    mocks.shown = '$Current thread';
    const setLayout = vi.fn();
    const filled = await render(<Surface toolbar />, client, {
      frame: { layout: 'filled', label: 'PR', setLayout },
    });
    await click(filled.getByRole('button', { name: 'Linked thread: Current thread' }));
    expect(setLayout).toHaveBeenCalledExactlyOnceWith('beside');
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.closePanel).not.toHaveBeenCalled();
    filled.unmount();
    const beside = await render(<Surface chips />, client, {
      frame: { layout: 'beside', label: 'PR', setLayout },
    });
    expect(
      (beside.getByRole('button', { name: 'Current thread Current' }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it('on mobile omits the destination panel and closes the source panel only for local navigation', async () => {
    const client = testMatrixClient();
    link(addTestRoom(client, ROOM), '$Local');
    const other = addTestRoom(client, OTHER);
    other.name = 'Design room';
    link(other, '$Remote');
    const setLayout = vi.fn();
    const view = await render(<Surface chips />, client, {
      screenSize: 'Mobile',
      frame: { layout: 'filled', label: 'PR', setLayout },
    });
    expect(view.getByText('This room')).toBeTruthy();
    expect(view.getByText('Other rooms')).toBeTruthy();
    await click(view.getByRole('button', { name: 'Remote Design room' }));
    expect(mocks.navigate).toHaveBeenLastCalledWith(OTHER, '$Remote');
    expect(mocks.closePanel).not.toHaveBeenCalled();
    expect(setLayout).not.toHaveBeenCalled();
    await click(view.getByRole('button', { name: 'Local' }));
    expect(mocks.navigate).toHaveBeenLastCalledWith(ROOM, '$Local');
    const [, navigatedAt] = mocks.navigate.mock.invocationCallOrder;
    if (navigatedAt === undefined) throw new Error('Missing second navigation');
    expect(mocks.closePanel.mock.invocationCallOrder[0]).toBeLessThan(navigatedAt);
    expect(setLayout).not.toHaveBeenCalled();
  });

  it('on mobile reveals the current thread without adding a navigation entry', async () => {
    const client = testMatrixClient();
    link(addTestRoom(client, ROOM), '$Current thread');
    mocks.shown = '$Current thread';
    const view = await render(<Surface chips />, client, { screenSize: 'Mobile' });
    await click(view.getByRole('button', { name: 'Current thread Current' }));
    expect(mocks.closePanel).toHaveBeenCalledOnce();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it.each(['menu', 'chips'])(
    'shows all six resolved threads without a fold in %s',
    async (mode) => {
      const client = testMatrixClient();
      const room = addTestRoom(client, ROOM);
      const titles = Array.from({ length: 6 }, (_, i) => `Review ${i + 1}`);
      for (const title of titles) {
        link(room, `$${title}`);
        resolveTestThread(room, `$${title}`);
      }
      const chips = mode === 'chips';
      const view = await render(<Surface chips={chips} menu={!chips} />, client);
      const role = chips ? 'button' : 'menuitem';
      expect(view.queryByRole(role, { name: chips ? '+6 resolved' : 'Resolved (6)' })).toBeNull();
      for (const title of titles) expect(view.getByRole(role, { name: title })).toBeTruthy();
    }
  );

  it('loads no folded titles until expansion, and searches resolved titles and room names', async () => {
    const client = testMatrixClient();
    const local = addTestRoom(client, ROOM);
    const other = addTestRoom(client, OTHER);
    other.name = 'Special project';
    ['One', 'Two', 'Three', 'Four', 'Five'].forEach((title) => link(local, `$${title}`));
    link(other, '$Cold root');
    link(other, '$Another remote');
    resolveTestThread(other, '$Cold root');
    resolveTestThread(other, '$Another remote');
    const view = await render(<Surface chips />, client);
    const folded = view.getByRole('button', { name: '+2 resolved' });
    expect(folded.getAttribute('aria-expanded')).toBe('false');
    expect(mocks.title).not.toHaveBeenCalledWith(other, '$Cold root');
    const filter = view.getByRole('searchbox', { name: 'Filter 7 threads...' });
    await search(filter, 'COLD');
    expect(view.getByRole('button', { name: 'Cold root Special project' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Another remote Special project' })).toBeNull();
    expect(view.queryByRole('button', { name: 'One' })).toBeNull();
    await search(filter, 'Special Project');
    expect(view.getByRole('button', { name: 'Another remote Special project' })).toBeTruthy();
    await click(view.getByRole('button', { name: 'Clear search' }));
    expect(document.activeElement).toBe(filter);
    expect(view.queryByRole('button', { name: 'Cold root Special project' })).toBeNull();
    await click(folded);
    expect(view.getByRole('button', { name: 'Cold root Special project' })).toBeTruthy();
  });
});
