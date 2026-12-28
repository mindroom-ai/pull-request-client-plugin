import { useRoomNavigate, type ThreadStatus } from '@mindroom/client-sdk/room';
import { useScreenSize } from '@mindroom/client-sdk/ui';
import type { PullRequestRef } from './github';
import type { LinkedThread } from './threadPullRequests';

export function describeSession(entry: LinkedThread, status: ThreadStatus | undefined) {
  const resolved = status?.isResolved ?? entry.resolved;
  return {
    entry,
    resolved,
    state: status?.state ?? (resolved ? ('done' as const) : ('open' as const)),
    preview: status?.preview,
    activity: new Date(status?.lastActivityTs ?? entry.setAt).getTime() || 0,
  };
}

export type PullRequestSession = ReturnType<typeof describeSession>;

export const newestSessionFirst = (a: PullRequestSession, b: PullRequestSession) =>
  b.activity - a.activity ||
  a.entry.roomId.localeCompare(b.entry.roomId) ||
  a.entry.threadId.localeCompare(b.entry.threadId);

export const pullRequestPanelOptions = (request: PullRequestRef) => ({
  sidePanel: { pluginId: 'pull-requests', panelId: 'pull-request', request },
});

export function useOpenPullRequestSession(request?: PullRequestRef) {
  const { navigateRoomThread } = useRoomNavigate();
  const mobile = useScreenSize() === 'Mobile';
  return (roomId: string, threadId: string) =>
    navigateRoomThread(
      roomId,
      threadId,
      mobile || !request ? undefined : pullRequestPanelOptions(request)
    );
}
