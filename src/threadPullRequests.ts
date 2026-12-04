// Reads which pull requests belong to a thread from the room's state, where the backend
// plugin records them: one state event per thread and pull request, empty once unlinked. Reads
// too the worktree a thread's agent works in, which the `thread-worktree` backend plugin records:
// one state event per thread, empty while it has none.

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useMatrixClient } from '@mindroom/client-sdk/matrix';
import { getResolvedThreadIds, useShownThread } from '@mindroom/client-sdk/room';
import {
  ClientEvent,
  EventType,
  RoomEvent,
  RoomStateEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import { parsePullRequestUrl, type PullRequestRef } from './github';

export const THREAD_PULL_REQUEST_EVENT_TYPE = 'com.mindroom.thread.pull_request';
export const THREAD_WORKTREE_EVENT_TYPE = 'com.mindroom.thread.worktree';

declare module 'matrix-js-sdk/lib/@types/event' {
  interface StateEvents {
    [THREAD_PULL_REQUEST_EVENT_TYPE]: { url: string; set_at: string; set_by: string };
  }
}

export type ThreadPullRequestLink = {
  threadId: string;
  pullRequest: PullRequestRef;
  setAt: string;
};

/**
 * A directory relative to the agent's workspace, or the absolute path of one outside it, with its
 * branch and its repository's name: each empty when the worktree's event has none.
 */
export type ThreadWorktree = { path: string; branch: string; repo: string };

/**
 * A room's links by thread, each thread's in the order they were set, and its worktrees by thread;
 * the same object until a link or a worktree changes. `repositories` counts the repositories of
 * the links, and `worktreeRepositories` those the worktrees name.
 */
export type RoomPullRequests = {
  byThread: ReadonlyMap<string, readonly PullRequestRef[]>;
  worktrees: ReadonlyMap<string, ThreadWorktree>;
  repositories: number;
  worktreeRepositories: number;
};

const NO_PULL_REQUESTS: readonly PullRequestRef[] = [];

export const keyOf = (ref: PullRequestRef) =>
  `${ref.owner}/${ref.repo}#${ref.number}`.toLowerCase();

/** The link one state event records, or undefined for an unlinked or malformed event. */
export function parseThreadPullRequestLink(
  stateKey: string,
  content: unknown
): ThreadPullRequestLink | undefined {
  let key: unknown;
  try {
    key = JSON.parse(stateKey);
  } catch {
    return undefined;
  }
  if (!Array.isArray(key) || key.length !== 2) return undefined;
  const [threadId, refKey] = key as unknown[];
  if (typeof threadId !== 'string' || typeof refKey !== 'string') return undefined;
  // Only the compact form the backend writes: another form of the same key would show a pull request twice.
  if (JSON.stringify([threadId, refKey]) !== stateKey) return undefined;
  if (typeof content !== 'object' || content === null) return undefined;
  const { url, set_at: setAt } = content as { url?: unknown; set_at?: unknown };
  if (typeof url !== 'string') return undefined;
  let parsed: PullRequestRef | undefined;
  try {
    parsed = parsePullRequestUrl(new URL(url));
  } catch {
    return undefined;
  }
  if (!parsed || keyOf(parsed) !== refKey) return undefined;
  return { threadId, pullRequest: parsed, setAt: typeof setAt === 'string' ? setAt : '' };
}

// What the backend plugin stores, and reads back, in a worktree's path, branch and repository:
// plain path characters, in a path at most 200 of them and in a name at most 100.
const PLAIN = /^[A-Za-z0-9._/-]+$/;
const plainName = (value: unknown) =>
  typeof value === 'string' && value.length <= 100 && PLAIN.test(value) ? value : '';

/**
 * The worktree one state event records, whose state key is the thread's root ID, or undefined for
 * a cleared or malformed event. It reads an event as the backend plugin does: a path the backend
 * takes for no worktree shows none here, and a branch or repository it takes for none is empty.
 */
export function parseThreadWorktree(
  stateKey: string,
  content: unknown
): ({ threadId: string } & ThreadWorktree) | undefined {
  if (typeof content !== 'object' || content === null) return undefined;
  const { path, branch, repo } = content as { path?: unknown; branch?: unknown; repo?: unknown };
  if (typeof path !== 'string' || path.length > 200 || !PLAIN.test(path)) return undefined;
  // One leading slash makes the path absolute; no part of it is empty, `.` or `..`.
  const parts = path.replace(/^\//, '').split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return undefined;
  return { threadId: stateKey, path, branch: plainName(branch), repo: plainName(repo) };
}

/** The room's state events the snapshot is built from: the links', then the worktrees'. */
const eventsOf = (room: Room) => [
  ...room.currentState.getStateEvents(THREAD_PULL_REQUEST_EVENT_TYPE),
  ...room.currentState.getStateEvents(THREAD_WORKTREE_EVENT_TYPE),
];

function readRoom(room: Room): RoomPullRequests {
  const links: ThreadPullRequestLink[] = [];
  for (const event of room.currentState.getStateEvents(THREAD_PULL_REQUEST_EVENT_TYPE)) {
    const link = parseThreadPullRequestLink(event.getStateKey() ?? '', event.getContent());
    if (link) {
      // Keep per-thread references canonical; the PR page's index uses the link's display casing.
      const { owner, repo, number } = link.pullRequest;
      links.push({
        ...link,
        pullRequest: { owner: owner.toLowerCase(), repo: repo.toLowerCase(), number },
      });
    }
  }
  links.sort((a, b) => (a.setAt < b.setAt ? -1 : a.setAt > b.setAt ? 1 : 0));
  const byThread = new Map<string, PullRequestRef[]>();
  const repositories = new Set<string>();
  for (const { threadId, pullRequest } of links) {
    const list = byThread.get(threadId);
    if (list === undefined) byThread.set(threadId, [pullRequest]);
    else list.push(pullRequest);
    repositories.add(`${pullRequest.owner}/${pullRequest.repo}`);
  }
  const worktrees = new Map<string, ThreadWorktree>();
  const worktreeRepositories = new Set<string>();
  for (const event of room.currentState.getStateEvents(THREAD_WORKTREE_EVENT_TYPE)) {
    const parsed = parseThreadWorktree(event.getStateKey() ?? '', event.getContent());
    if (parsed !== undefined) {
      const { threadId, ...worktree } = parsed;
      worktrees.set(threadId, worktree);
      if (worktree.repo) worktreeRepositories.add(worktree.repo);
    }
  }
  return {
    byThread,
    worktrees,
    repositories: repositories.size,
    worktreeRepositories: worktreeRepositories.size,
  };
}

/**
 * A room's links and worktrees for React: the snapshot last read, the components that read them,
 * and, while any does, the removal of the one listener on the room's state that tells them all of
 * a link or worktree event.
 * The SDK's emitters warn past ten listeners for an event, and a room has a card for each thread.
 */
type RoomStore = {
  snapshot?: { events: readonly unknown[]; pullRequests: RoomPullRequests };
  listeners: Set<() => void>;
  stop?: () => void;
};

const stores = new WeakMap<Room, RoomStore>();

function storeOf(room: Room): RoomStore {
  let store = stores.get(room);
  if (store === undefined) {
    store = { listeners: new Set() };
    stores.set(room, store);
  }
  return store;
}

/** The room's snapshot, rebuilt when its events are no longer the ones it was built from. */
function snapshotOf(room: Room): RoomPullRequests {
  const store = storeOf(room);
  const events = eventsOf(room);
  const cached = store.snapshot;
  if (
    cached !== undefined &&
    cached.events.length === events.length &&
    cached.events.every((event, index) => event === events[index])
  ) {
    return cached.pullRequests;
  }
  const pullRequests = readRoom(room);
  store.snapshot = { events, pullRequests };
  return pullRequests;
}

/** The subscription only tells React to read again; the read checks the room's state itself. */
function subscribeTo(room: Room, notify: () => void): () => void {
  const store = storeOf(room);
  if (store.listeners.size === 0) {
    // A redaction since the first render read the room went unheard; React reads again after this.
    store.snapshot = undefined;
    const state = room.currentState;
    const onEvent = (event: { getType(): string }) => {
      const type = event.getType();
      if (type !== THREAD_PULL_REQUEST_EVENT_TYPE && type !== THREAD_WORKTREE_EVENT_TYPE) return;
      // The SDK redacts a state event in place, so the snapshot's events can be the same objects
      // with other content.
      store.snapshot = undefined;
      store.listeners.forEach((listener) => listener());
    };
    state.on(RoomStateEvent.Events, onEvent);
    store.stop = () => {
      state.off(RoomStateEvent.Events, onEvent);
    };
  }
  store.listeners.add(notify);
  return () => {
    store.listeners.delete(notify);
    if (store.listeners.size > 0) return;
    store.stop?.();
    // Unheard, a redaction would leave the snapshot as it was; the next reader reads the room anew.
    store.snapshot = undefined;
  };
}

/** Every pull request link and worktree of a room, updated when one of their events arrives. */
export function useRoomPullRequests(room: Room): RoomPullRequests {
  const subscribe = useCallback((notify: () => void) => subscribeTo(room, notify), [room]);
  return useSyncExternalStore(subscribe, () => snapshotOf(room));
}

/**
 * A thread's pull requests and worktree, how many repositories the links of its room span, and
 * whether its worktree's chip draws the repository's name.
 */
export type ThreadPullRequests = {
  /** In the order they were set; the same empty array when the thread has none. */
  pullRequests: readonly PullRequestRef[];
  repositories: number;
  worktree: ThreadWorktree | undefined;
  /** Whether the room's links, or its worktrees, span several repositories. */
  showWorktreeRepository: boolean;
};

/**
 * The pull requests and the worktree of one thread, the room's count of repositories and whether
 * a worktree's repository is drawn, from one subscription.
 */
export function useThreadPullRequests(
  room: Room,
  threadId: string | undefined
): ThreadPullRequests {
  const { byThread, worktrees, repositories, worktreeRepositories } = useRoomPullRequests(room);
  const showWorktreeRepository = repositories > 1 || worktreeRepositories > 1;
  if (threadId === undefined) {
    return {
      pullRequests: NO_PULL_REQUESTS,
      repositories,
      worktree: undefined,
      showWorktreeRepository,
    };
  }
  const pullRequests = byThread.get(threadId) ?? NO_PULL_REQUESTS;
  return { pullRequests, repositories, worktree: worktrees.get(threadId), showWorktreeRepository };
}

export type LinkedThread = Omit<ThreadPullRequestLink, 'pullRequest'> & {
  room: Room;
  roomId: string;
  resolved: boolean;
};

export type PullRequestLinkedThread = LinkedThread & { isCurrentRoom: boolean };

export type LinkedPullRequestGroup = {
  key: string;
  pullRequest: PullRequestRef;
  threads: readonly LinkedThread[];
};

function readLinkedThreads(client: MatrixClient) {
  const index = new Map<string, LinkedPullRequestGroup & { threads: LinkedThread[] }>();
  for (const room of client.getRooms()) {
    if (room.getMyMembership() !== 'join') continue;
    const events = room.currentState.getStateEvents(THREAD_PULL_REQUEST_EVENT_TYPE);
    let resolved: ReadonlySet<string> | undefined;
    for (const event of events) {
      const link = parseThreadPullRequestLink(event.getStateKey() ?? '', event.getContent());
      if (!link) continue;
      const { pullRequest, threadId, setAt } = link;
      const key = keyOf(pullRequest);
      const entry = {
        room,
        roomId: room.roomId,
        threadId,
        setAt,
        resolved: (resolved ??= getResolvedThreadIds(room)).has(threadId),
      };
      const group = index.get(key);
      if (group) group.threads.push(entry);
      else index.set(key, { key, pullRequest, threads: [entry] });
    }
  }
  return { index, groups: [...index.values()] };
}

export const isWritableSessionRoom = (room: Room) =>
  room.getMyMembership() === 'join' &&
  !room.isSpaceRoom() &&
  !room.currentState.getStateEvents(EventType.RoomTombstone, '') &&
  // MindRoom publishes 'room' when its agents only reply in the main timeline.
  room.currentState.getStateEvents('io.mindroom.thread_mode', '')?.getContent().mode !== 'room' &&
  room.maySendMessage();

// The client re-emits these events from its rooms, so all surfaces share just one subscription.
function linkedThreadStore(client: MatrixClient) {
  let snapshot: ReturnType<typeof readLinkedThreads> | undefined;
  let writableRooms: readonly Room[] | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const invalidate = () => {
    snapshot = undefined;
    notify();
  };
  const onRoom = () => {
    writableRooms = undefined;
    invalidate();
  };
  const onState = (event: MatrixEvent) => {
    if (linkedThreadStateEvents.has(event.getType())) invalidate();
  };
  // Unlike Events, Update fires after the SDK applies room state to member power levels.
  const onStateUpdate = () => {
    if (!writableRooms) return;
    writableRooms = undefined;
    notify();
  };
  return {
    getSnapshot: () => (snapshot ??= readLinkedThreads(client)),
    getWritableRooms: () => (writableRooms ??= client.getRooms().filter(isWritableSessionRoom)),
    subscribe(notify: () => void) {
      if (!listeners.size) {
        // Catch state changes between the initial render and subscription, including redactions.
        snapshot = undefined;
        writableRooms = undefined;
        client.on(RoomStateEvent.Events, onState);
        client.on(RoomStateEvent.Update, onStateUpdate);
        client.on(ClientEvent.Room, onRoom);
        client.on(RoomEvent.MyMembership, onRoom);
        client.on(RoomEvent.Name, onRoom);
      }
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
        if (listeners.size) return;
        client.off(RoomStateEvent.Events, onState);
        client.off(RoomStateEvent.Update, onStateUpdate);
        client.off(ClientEvent.Room, onRoom);
        client.off(RoomEvent.MyMembership, onRoom);
        client.off(RoomEvent.Name, onRoom);
        snapshot = undefined;
        writableRooms = undefined;
      };
    },
  };
}

const linkedThreadStateEvents = new Set([
  THREAD_PULL_REQUEST_EVENT_TYPE,
  'com.mindroom.thread.tags',
  'm.room.pinned_events',
]);
const linkedThreadStores = new WeakMap<MatrixClient, ReturnType<typeof linkedThreadStore>>();
function storeFor(client: MatrixClient) {
  let store = linkedThreadStores.get(client);
  if (!store) {
    store = linkedThreadStore(client);
    linkedThreadStores.set(client, store);
  }
  return store;
}

/** All PRs with at least one thread linked in a joined room. */
export function useAllLinkedPullRequests(): readonly LinkedPullRequestGroup[] {
  const { subscribe, getSnapshot } = storeFor(useMatrixClient());
  return useSyncExternalStore(subscribe, getSnapshot).groups;
}

/** Eligible rooms and their current state-event permissions share the link index's listeners. */
export function useWritableSessionRooms(): readonly Room[] {
  const { subscribe, getWritableRooms } = storeFor(useMatrixClient());
  return useSyncExternalStore(subscribe, getWritableRooms);
}

const noLinks: readonly PullRequestLinkedThread[] = [];
const emptyLinkedThreadStore = { getSnapshot: () => undefined, subscribe: () => () => {} };

/** The joined rooms' Matrix links to this PR, independent of any GitHub request. */
export function usePullRequestLinkedThreads(
  pullRequest: PullRequestRef | undefined,
  currentRoomId: string
): readonly PullRequestLinkedThread[] {
  const client = useMatrixClient();
  const shownThreadId = useShownThread();
  const key = pullRequest && keyOf(pullRequest);
  const { subscribe, getSnapshot } = key ? storeFor(client) : emptyLinkedThreadStore;
  const index = useSyncExternalStore(subscribe, getSnapshot)?.index;
  return useMemo(() => {
    const links = key ? index?.get(key)?.threads : undefined;
    if (!links) return noLinks;
    const rank = ({ isCurrentRoom, threadId, resolved }: PullRequestLinkedThread) =>
      isCurrentRoom && threadId === shownThreadId ? 0 : resolved ? 3 : isCurrentRoom ? 1 : 2;
    return links
      .map((entry) => ({ ...entry, isCurrentRoom: entry.roomId === currentRoomId }))
      .sort(
        (a, b) =>
          rank(a) - rank(b) ||
          b.setAt.localeCompare(a.setAt) ||
          a.roomId.localeCompare(b.roomId) ||
          a.threadId.localeCompare(b.threadId)
      );
  }, [index, key, currentRoomId, shownThreadId]);
}
