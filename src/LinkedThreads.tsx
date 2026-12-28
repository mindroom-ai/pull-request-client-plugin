import { useEffect, useRef, useState, type RefObject } from 'react';
import FocusTrap from 'focus-trap-react';
import { IconButton, type RectCords } from 'folds';
import { MessageSquare, Search } from 'lucide-react';
import { usePanelFrame, usePluginTranslation, useRoomSidePanel } from '@mindroom/client-sdk/core';
import { useRoomNavigate, useShownThread, useThreadTitle } from '@mindroom/client-sdk/room';
import { IconTooltip, Menu, PopOut, TextField, useScreenSize } from '@mindroom/client-sdk/ui';
import type { PullRequestRef } from './github';
import { pullRequestPanelOptions } from './pullRequestSessions';
import { pluginRootStyle } from './theme';
import type { PullRequestLinkedThread } from './threadPullRequests';

type NavigationOptions = { fromPanel?: PullRequestRef; close?: () => void };

function useLinkedThreadNavigation({ fromPanel, close }: NavigationOptions) {
  const { navigateRoomThread } = useRoomNavigate();
  const shown = useShownThread();
  const frame = usePanelFrame();
  const panel = useRoomSidePanel('pull-requests', 'pull-request');
  const mobile = useScreenSize() === 'Mobile';
  const current = (entry: PullRequestLinkedThread) =>
    entry.isCurrentRoom && entry.threadId === shown;
  const disabled = (entry: PullRequestLinkedThread) =>
    Boolean(fromPanel && current(entry) && !mobile && frame?.layout !== 'filled');
  return {
    current,
    disabled,
    open(entry: PullRequestLinkedThread) {
      if (disabled(entry)) return;
      close?.();
      if (fromPanel && entry.isCurrentRoom && mobile) panel?.close();
      if (current(entry)) {
        if (fromPanel && !mobile && frame?.layout === 'filled') frame.setLayout('beside');
      } else if (fromPanel && !mobile) {
        navigateRoomThread(entry.roomId, entry.threadId, pullRequestPanelOptions(fromPanel));
      } else {
        navigateRoomThread(entry.roomId, entry.threadId);
      }
    },
  };
}

function ThreadRow({
  entry,
  filter,
  role,
  navigation,
}: {
  entry: PullRequestLinkedThread;
  filter: string;
  role?: 'menuitem';
  navigation: ReturnType<typeof useLinkedThreadNavigation>;
}) {
  const t = usePluginTranslation('pull-requests');
  const title = useThreadTitle(entry.room, entry.threadId);
  const roomName = entry.room.name || entry.roomId;
  if (filter && ![title, roomName].some((text) => text.toLowerCase().includes(filter))) return null;
  const badge = entry.isCurrentRoom
    ? navigation.current(entry) && t('linkedThreads.current')
    : roomName;
  return (
    <button
      type="button"
      role={role}
      className="mrpr-linked-row mrpr-button"
      title={title}
      disabled={navigation.disabled(entry)}
      onClick={() => navigation.open(entry)}
    >
      <span className="mrpr-truncate">{title}</span>
      {badge && (
        <>
          {' '}
          <span className="mrpr-linked-badge mrpr-truncate" title={badge}>
            {badge}
          </span>
        </>
      )}
    </button>
  );
}

type LinkedThreadsProps = NavigationOptions & {
  threads: readonly PullRequestLinkedThread[];
  chips?: boolean;
  menu?: boolean;
};

export function LinkedThreads(props: LinkedThreadsProps) {
  const t = usePluginTranslation('pull-requests');
  return props.threads.length ? (
    <LinkedThreadList {...props} />
  ) : (
    <p className="mrpr-status">{t('linkedThreads.none')}</p>
  );
}

function LinkedThreadList({ threads, chips, menu, ...options }: LinkedThreadsProps) {
  const t = usePluginTranslation('pull-requests');
  const navigation = useLinkedThreadNavigation(options);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(false);
  const filter = threads.length > 6 ? search.trim().toLowerCase() : '';
  const resolved =
    threads.length > 5 && threads.some((entry) => !entry.resolved)
      ? threads.filter((entry) => entry.resolved)
      : [];
  const active = resolved.length ? threads.filter((entry) => !entry.resolved) : threads;
  const mixed =
    threads.some((entry) => entry.isCurrentRoom) && threads.some((entry) => !entry.isCurrentRoom);
  const role = menu ? 'menuitem' : undefined;
  const rows = (entries: readonly PullRequestLinkedThread[]) =>
    entries.map((entry) => (
      <ThreadRow
        key={JSON.stringify([entry.roomId, entry.threadId])}
        entry={entry}
        filter={filter}
        role={role}
        navigation={navigation}
      />
    ));
  const groups = (entries: readonly PullRequestLinkedThread[]) =>
    mixed
      ? [true, false].map((local) => (
          <div className="mrpr-linked-group" key={String(local)}>
            <span className="mrpr-linked-label">
              {t(local ? 'linkedThreads.thisRoom' : 'linkedThreads.otherRooms')}
            </span>
            {rows(entries.filter((entry) => entry.isCurrentRoom === local))}
          </div>
        ))
      : rows(entries);
  const placeholder = t('linkedThreads.filter', { count: threads.length });
  return (
    <div className={`mrpr-linked${chips ? ' mrpr-linked-chips' : ''}`}>
      {threads.length > 6 && (
        <div className="mrpr-compact-search">
          <TextField
            type="search"
            ariaLabel={placeholder}
            placeholder={placeholder}
            before={<Search size={14} aria-hidden />}
            clear={search ? { label: t('clearSearch'), onClear: () => setSearch('') } : undefined}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </div>
      )}
      <div className="mrpr-linked-scroll">
        {groups(active)}
        {resolved.length > 0 && (
          <div className="mrpr-linked-resolved">
            <button
              type="button"
              role={role}
              className="mrpr-button"
              aria-expanded={expanded || Boolean(filter)}
              disabled={Boolean(filter)}
              onClick={() => setExpanded(!expanded)}
            >
              {t(chips ? 'linkedThreads.moreResolved' : 'linkedThreads.resolved', {
                count: resolved.length,
              })}
            </button>
            {/* Search mounts folded rows too: the SDK supplies their titles as they load. */}
            {(expanded || filter) && groups(resolved)}
          </div>
        )}
        {filter && (
          <p className="mrpr-status mrpr-linked-no-matches">{t('linkedThreads.noMatches')}</p>
        )}
      </div>
    </div>
  );
}

function SingleThreadButton({
  entry,
  pullRequest,
  buttonRef,
}: {
  entry: PullRequestLinkedThread;
  pullRequest: PullRequestRef;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const t = usePluginTranslation('pull-requests');
  const title = useThreadTitle(entry.room, entry.threadId);
  const navigation = useLinkedThreadNavigation({ fromPanel: pullRequest });
  return (
    <ThreadButton
      buttonRef={buttonRef}
      label={t('linkedThreads.singleLabel', { title })}
      count={1}
      disabled={navigation.disabled(entry)}
      onClick={() => navigation.open(entry)}
    />
  );
}

function ThreadButton({
  label,
  count,
  disabled,
  open,
  onClick,
  buttonRef,
}: {
  label: string;
  count: number;
  disabled?: boolean;
  open?: boolean;
  onClick?: (anchor: RectCords) => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <IconTooltip label={label} align="End" hidden={open}>
      {(triggerRef) => (
        <IconButton
          ref={(node: HTMLButtonElement | null) => {
            triggerRef(node);
            buttonRef.current = node;
          }}
          size="300"
          radii="300"
          fill="None"
          variant="Surface"
          className="mrpr-header-more mrpr-linked-trigger"
          aria-label={label}
          aria-disabled={disabled}
          aria-haspopup={count > 1 ? 'dialog' : undefined}
          aria-expanded={open}
          onClick={(event) => {
            if (!disabled) onClick?.(event.currentTarget.getBoundingClientRect());
          }}
        >
          <MessageSquare aria-hidden className="mrpr-button-icon" />
          {count}
        </IconButton>
      )}
    </IconTooltip>
  );
}

export function PanelLinkedThreadsButton({
  threads,
  pullRequest,
}: Pick<LinkedThreadsProps, 'threads'> & { pullRequest: PullRequestRef }) {
  const t = usePluginTranslation('pull-requests');
  const [anchor, setAnchor] = useState<RectCords>();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!anchor && refocus.current) {
      refocus.current = false;
      buttonRef.current?.focus({ preventScroll: true });
    }
  }, [anchor]);
  const count = threads.length;
  const [onlyThread] = threads;
  if (!anchor && count === 1 && onlyThread)
    return (
      <SingleThreadButton entry={onlyThread} pullRequest={pullRequest} buttonRef={buttonRef} />
    );
  if (!anchor && count === 0)
    return (
      <ThreadButton
        buttonRef={buttonRef}
        count={0}
        label={t('linkedThreads.noneInRooms')}
        disabled
      />
    );
  const label = t('linkedThreads.count', { count });
  const close = () => setAnchor(undefined);
  const closeOutside = (event: Event) => {
    // The pop-out layer covers the trigger, so test the press against its bounds.
    const box = buttonRef.current?.getBoundingClientRect();
    refocus.current =
      event instanceof globalThis.MouseEvent &&
      !!box &&
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    if (refocus.current) event.preventDefault();
    close();
    return true;
  };
  return (
    <>
      <ThreadButton
        label={label}
        count={count}
        open={Boolean(anchor)}
        buttonRef={buttonRef}
        onClick={setAnchor}
      />
      <PopOut
        anchor={anchor}
        position="Bottom"
        align="End"
        offset={4}
        content={
          anchor && (
            <FocusTrap
              focusTrapOptions={{
                initialFocus: false,
                fallbackFocus: () => menuRef.current!,
                returnFocusOnDeactivate: false,
                clickOutsideDeactivates: closeOutside,
                escapeDeactivates: () => {
                  refocus.current = true;
                  close();
                  return true;
                },
              }}
            >
              <Menu
                ref={menuRef}
                role="dialog"
                aria-label={label}
                tabIndex={-1}
                className="mrpr-root mrpr-linked-menu"
                style={pluginRootStyle()}
              >
                <LinkedThreads threads={threads} fromPanel={pullRequest} close={close} />
              </Menu>
            </FocusTrap>
          )
        }
      />
    </>
  );
}
