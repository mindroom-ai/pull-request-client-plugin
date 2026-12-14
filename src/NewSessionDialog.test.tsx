// @vitest-environment jsdom
import { useState, type ComponentProps } from 'react';
import type { FocusTrap } from 'focus-trap-react';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { EventStatus, MatrixEvent, type MatrixClient } from 'matrix-js-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import plugin from './index';
import { NewSessionDialog } from './NewSessionDialog';
import { THREAD_PULL_REQUEST_EVENT_TYPE } from './threadPullRequests';
import { act } from './testing/act';
import { addTestRoom, testMatrixClient, writeTestState } from './testing/matrixClient';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('@mindroom/client-sdk/room', async (original) => ({
  ...(await original<typeof import('@mindroom/client-sdk/room')>()),
  useRoomNavigate: () => ({ navigateRoomThread: navigate }),
}));
// Use the real trap, but jsdom has no layout boxes for tabbable's visibility check.
vi.mock('focus-trap-react', async (original) => {
  const { FocusTrap: RealTrap } = await original<{ FocusTrap: typeof FocusTrap }>();
  return {
    FocusTrap: ({ focusTrapOptions, ...props }: ComponentProps<typeof FocusTrap>) => (
      <RealTrap
        {...props}
        focusTrapOptions={{ ...focusTrapOptions, tabbableOptions: { displayCheck: 'none' } }}
      />
    ),
  };
});

const ref = { owner: 'acme', repo: 'widgets', number: 42 };
const url = 'https://github.com/acme/widgets/pull/42';
const ROOT_ID = '$root:example.org';
const click = (element: HTMLElement) => act(async () => element.click());
const type = (element: HTMLElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      element,
      text
    );
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (element: HTMLElement, key: string, modifiers?: KeyboardEventInit) =>
  act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...modifiers }));
  });
const openRooms = async (picker: HTMLElement, opener = picker) => {
  // The anchored picker closes if its trigger has no layout box (always true in jsdom).
  const rect = new DOMRect(8, 8, 180, 34);
  vi.spyOn(picker, 'getClientRects').mockReturnValue(
    Object.assign([rect], { item: (index: number) => (index === 0 ? rect : null) })
  );
  await click(opener);
};
function room(
  client: MatrixClient,
  slug: string,
  name: string,
  { joined = true, space = false, canSend = true, canLink = true } = {}
) {
  const r = addTestRoom(client, `!${slug}:example.org`, joined);
  r.name = name;
  vi.spyOn(r, 'isSpaceRoom').mockReturnValue(space);
  vi.spyOn(r, 'maySendMessage').mockReturnValue(canSend);
  vi.spyOn(r.currentState, 'maySendStateEvent').mockReturnValue(canLink);
  return r;
}
function link(
  room: ReturnType<typeof addTestRoom>,
  number: number,
  thread: string,
  day: string,
  repo = 'widgets'
) {
  writeTestState(
    room,
    THREAD_PULL_REQUEST_EVENT_TYPE,
    JSON.stringify([thread, `acme/${repo}#${number}`]),
    {
      url: `https://github.com/acme/${repo}/pull/${number}`,
      set_at: `2026-10-${day}T00:00:00Z`,
    }
  );
}
async function setup(client = testMatrixClient(), screenSize: 'Desktop' | 'Mobile' = 'Desktop') {
  const send = vi.spyOn(client, 'sendTextMessage').mockResolvedValue({ event_id: ROOT_ID });
  const state = vi
    .spyOn(client, 'sendStateEvent')
    .mockResolvedValue({ event_id: '$link:example.org' });
  function Launch() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Launch
        </button>
        {open && (
          <NewSessionDialog
            pullRequest={ref}
            title="Tune the controller"
            onClose={() => setOpen(false)}
          />
        )}
      </>
    );
  }
  const view = await renderPluginComponent(<Launch />, {
    id: 'pull-requests',
    plugin,
    client,
    screenSize,
  });
  const trigger = view.getByRole('button', { name: 'Launch' });
  trigger.focus();
  const focusHistory: (EventTarget | null)[] = [];
  const recordFocus = (event: FocusEvent) => focusHistory.push(event.target);
  document.addEventListener('focusin', recordFocus);
  try {
    await click(trigger);
  } finally {
    document.removeEventListener('focusin', recordFocus);
  }
  return {
    view,
    trigger,
    focusHistory,
    send,
    state,
    prompt: view.getByRole('textbox', { name: 'Prompt' }),
    picker: view.getByRole('button', { name: 'Room' }),
  };
}

beforeEach(() => navigate.mockClear());

describe('New session dialog', () => {
  it.each(['Desktop', 'Mobile'] as const)(
    'renders the heading, close button and footer actions on %s',
    async (screenSize) => {
      const client = testMatrixClient();
      room(client, 'workshop', 'Workshop');
      const { view, prompt, focusHistory } = await setup(client, screenSize);
      const name = 'New session on acme/widgets #42';
      const dialog = view.getByRole('dialog', { name });
      const heading = view.getByRole('heading', { name, level: 2 });
      expect(dialog.contains(heading)).toBe(true);
      expect(heading.classList.contains('mrpr-session-title')).toBe(true);
      const close = view.getByRole('button', { name: 'Close' });
      const form = prompt.closest('form');
      const submit = view.getByRole('button', { name: 'Start session' });
      expect(submit.closest('form')).toBeNull();
      expect(submit).toHaveProperty('form', form);
      expect(view.getByRole('button', { name: 'Cancel' }).closest('form')).toBeNull();
      if (screenSize === 'Desktop') {
        expect(document.activeElement).toBe(prompt);
        expect(focusHistory).toContain(prompt);
        expect(focusHistory).not.toContain(close);
      } else {
        await vi.waitFor(() => expect(document.activeElement).toBe(dialog));
      }
      await click(close);
      expect(view.queryByRole('dialog')).toBeNull();
    }
  );

  it('opens the room picker when its visible label is clicked', async () => {
    const client = testMatrixClient();
    room(client, 'workshop', 'Workshop');
    const { view, prompt, picker } = await setup(client);
    await vi.waitFor(() => expect(document.activeElement).toBe(prompt));
    const label = view.getByText('Room', { selector: '.mrpr-session-room-label' });
    expect(label.closest('label')?.control).toBe(picker);
    await openRooms(picker, label);
    expect(view.getByRole('menuitemradio', { name: 'Workshop' })).toBeTruthy();
    await key(view.getByRole('menu', { name: 'Room' }), 'Escape');
    await vi.waitFor(() => expect(document.activeElement).toBe(picker));
  });

  it('prefers the most recently linked writable room, then same-repo rooms, then other rooms by name', async () => {
    const client = testMatrixClient();
    const recent = room(client, 'zephyr', 'Zephyr');
    const older = room(client, 'oak', 'Oak');
    const sameRepo = room(client, 'willow', 'Willow');
    const wrongRepo = room(client, 'aspen', 'Aspen');
    room(client, 'birch', 'Birch');
    room(client, 'space', 'Space', { space: true });
    room(client, 'invite', 'Invite', { joined: false });
    const readOnly = room(client, 'readonly', 'Read only', { canSend: false });
    link(recent, 42, '$a', '02');
    link(older, 42, '$b', '01');
    link(sameRepo, 43, '$c', '04');
    link(wrongRepo, 43, '$d', '05', 'gadgets');
    link(readOnly, 42, '$e', '06');
    const { view, prompt, picker } = await setup(client);
    expect(
      view.getByRole('dialog', { name: 'New session on acme/widgets #42' }).textContent
    ).toContain('Tune the controller');
    await vi.waitFor(() => expect(document.activeElement).toBe(prompt));
    await openRooms(picker);
    expect(view.getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual([
      'Zephyr (linked)',
      'Oak (linked)',
      'Willow',
      'Aspen',
      'Birch',
    ]);
    expect(view.getByRole('menuitemradio', { checked: true }).textContent).toBe('Zephyr (linked)');
  });

  it('excludes tombstoned rooms and room-only reply rooms, but keeps mixed-mode rooms', async () => {
    const client = testMatrixClient();
    const retired = room(client, 'old-workshop', 'Old workshop');
    writeTestState(retired, 'm.room.tombstone', '', {
      replacement_room: '!new-workshop:example.org',
    });
    const timeline = room(client, 'bulletin', 'Bulletin');
    writeTestState(timeline, 'io.mindroom.thread_mode', '', { mode: 'room' });
    const mixed = room(client, 'workshop', 'Workshop');
    writeTestState(mixed, 'io.mindroom.thread_mode', '', { mode: 'mixed' });
    const { view, picker } = await setup(client);
    await openRooms(picker);
    expect(view.getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual([
      'Workshop',
    ]);
  });

  it('disambiguates duplicate room names with the canonical alias or room ID and keeps the linked hint', async () => {
    const client = testMatrixClient();
    const aliased = room(client, 'east', 'Workshop');
    const unaliased = room(client, 'west', 'Workshop');
    writeTestState(aliased, 'm.room.canonical_alias', '', { alias: '#east:example.org' });
    link(aliased, 42, '$existing', '02');
    const { view, picker } = await setup(client);
    await openRooms(picker);
    expect(view.getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual([
      'Workshop (#east:example.org) (linked)',
      `Workshop (${unaliased.roomId})`,
    ]);
  });

  it('sends the trimmed prompt first, appends the PR URL and opens the linked desktop thread', async () => {
    const client = testMatrixClient();
    const target = room(client, 'zephyr', 'Zephyr');
    const { view, send, state, prompt } = await setup(client);
    expect(
      (view.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled
    ).toBe(true);
    await type(prompt, '  Check the controller.  ');
    await key(prompt, 'Enter', { ctrlKey: true, isComposing: true });
    expect(send).not.toHaveBeenCalled();
    await key(prompt, 'Enter', { ctrlKey: true });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      target.roomId,
      null,
      `Check the controller.\n\n${url}`,
      expect.any(String)
    );
    expect(state).toHaveBeenCalledExactlyOnceWith(
      target.roomId,
      THREAD_PULL_REQUEST_EVENT_TYPE,
      {
        url,
        set_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        set_by: client.getSafeUserId(),
      },
      JSON.stringify([ROOT_ID, 'acme/widgets#42'])
    );
    expect(navigate).toHaveBeenCalledExactlyOnceWith(target.roomId, ROOT_ID, {
      sidePanel: { pluginId: 'pull-requests', panelId: 'pull-request', request: ref },
    });
    expect(view.queryByRole('dialog')).toBeNull();
  });

  it('keeps a URL already in the prompt and navigates on mobile without state permission', async () => {
    const client = testMatrixClient();
    const target = room(client, 'zephyr', 'Zephyr', { canLink: false });
    const { view, send, state, prompt } = await setup(client, 'Mobile');
    const start = view.getByRole('button', { name: 'Start session' });
    expect(view.getByText('The PR link will be shared in the message.')).toBeTruthy();
    const body = `What changed in ${url}?`;
    await type(prompt, body);
    await click(start);
    expect(send).toHaveBeenCalledExactlyOnceWith(target.roomId, null, body, expect.any(String));
    expect(state).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(target.roomId, ROOT_ID, undefined);
  });

  it.each(['room state', 'crypto store', 'crypto failure'])(
    'sends the message without writing link state in the %s case',
    async (source) => {
      const client = testMatrixClient();
      const target = room(client, 'workshop', 'Workshop');
      type Crypto = NonNullable<ReturnType<MatrixClient['getCrypto']>>;
      const isEncryptionEnabledInRoom = vi
        .fn<Crypto['isEncryptionEnabledInRoom']>()
        .mockResolvedValue(true);
      if (source === 'room state') {
        writeTestState(target, 'm.room.encryption', '', { algorithm: 'm.megolm.v1.aes-sha2' });
      } else {
        if (source === 'crypto failure') {
          isEncryptionEnabledInRoom.mockRejectedValue(new Error('Crypto store unavailable'));
        }
        const crypto: Pick<Crypto, 'isEncryptionEnabledInRoom'> = {
          isEncryptionEnabledInRoom,
        };
        vi.spyOn(client, 'getCrypto').mockReturnValue(crypto as Crypto);
      }
      const { view, send, state, prompt } = await setup(client);
      if (source === 'room state') {
        expect(view.getByText('The PR link will be shared in the message.')).toBeTruthy();
      }
      await type(prompt, 'Review the fixture.');
      await click(view.getByRole('button', { name: 'Start session' }));
      expect(send).toHaveBeenCalledExactlyOnceWith(
        target.roomId,
        null,
        `Review the fixture.\n\n${url}`,
        expect.any(String)
      );
      expect(state).not.toHaveBeenCalled();
      if (source !== 'room state') {
        expect(isEncryptionEnabledInRoom).toHaveBeenCalledWith(target.roomId);
      }
      expect(navigate).toHaveBeenCalledOnce();
    }
  );

  it('sends a dollar-prefixed prompt with an existing PR URL as a new root', async () => {
    const client = testMatrixClient();
    const target = room(client, 'zephyr', 'Zephyr');
    const { view, send, prompt } = await setup(client);
    send.mockRestore(); // Exercise the real SDK's sendTextMessage overload resolution.
    const message = vi.spyOn(client, 'sendMessage').mockResolvedValue({ event_id: ROOT_ID });
    const body = `$5 fixture budget for ${url}`;
    await type(prompt, body);
    await click(view.getByRole('button', { name: 'Start session' }));
    expect(message).toHaveBeenCalledExactlyOnceWith(
      target.roomId,
      null,
      { msgtype: 'm.text', body },
      expect.any(String)
    );
  });

  it('closes and opens the session without waiting for a best-effort link write that fails', async () => {
    const client = testMatrixClient();
    const target = room(client, 'zephyr', 'Zephyr');
    const { view, send, state, prompt } = await setup(client);
    let fail!: (reason: Error) => void;
    state.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    await type(prompt, `Compare with ${url}0`);
    await click(view.getByRole('button', { name: 'Start session' }));
    expect(send).toHaveBeenCalledExactlyOnceWith(
      target.roomId,
      null,
      `Compare with ${url}0\n\n${url}`,
      expect.any(String)
    );
    expect(view.queryByRole('dialog')).toBeNull();
    expect(navigate).toHaveBeenCalledOnce();
    expect(state).toHaveBeenCalledOnce();
    await act(async () => fail(new Error('State rejected')));
  });

  it('does not retarget a draft after leaving a room', async () => {
    const client = testMatrixClient();
    const first = room(client, 'aspen', 'Aspen');
    const other = room(client, 'birch', 'Birch');
    const { view, send, prompt, picker } = await setup(client);
    expect(picker.textContent).toBe('Aspen');
    await type(prompt, 'Keep my draft.');
    await act(async () => first.updateMyMembership('leave'));
    expect(view.getByRole('alert').textContent).toMatch(/Choose another room/);
    expect(picker.textContent).toBe('Choose a room');
    expect(
      (view.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled
    ).toBe(true);
    await key(prompt, 'Enter', { ctrlKey: true });
    expect(send).not.toHaveBeenCalled();
    await openRooms(picker);
    await click(view.getByRole('menuitemradio', { name: 'Birch' }));
    await click(view.getByRole('button', { name: 'Start session' }));
    expect(send).toHaveBeenCalledExactlyOnceWith(
      other.roomId,
      null,
      `Keep my draft.\n\n${url}`,
      expect.any(String)
    );
  });

  it('updates room options when the Matrix SDK applies grants and revocations to the member', async () => {
    const client = testMatrixClient();
    const target = addTestRoom(client, '!zephyr:example.org');
    target.name = 'Zephyr';
    const userId = client.getSafeUserId();
    writeTestState(target, 'm.room.create', '', {
      room_version: '10',
      creator: '@admin:example.org',
    });
    writeTestState(target, 'm.room.member', userId, { membership: 'join' });
    const setPower = (level: number) =>
      writeTestState(target, 'm.room.power_levels', '', {
        events_default: 50,
        users: { [userId]: level },
      });
    setPower(0);
    const { view, prompt, picker } = await setup(client);
    expect(picker).toHaveProperty('disabled', true);
    await act(async () => setPower(50));
    await openRooms(picker);
    await click(view.getByRole('menuitemradio', { name: 'Zephyr' }));
    await type(prompt, 'Keep the draft.');
    const submit = view.getByRole('button', { name: 'Start session' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    await act(async () => setPower(0));
    expect(picker).toHaveProperty('disabled', true);
    expect(view.getByRole('alert').textContent).toMatch(/Choose another room/);
    expect(submit.disabled).toBe(true);
    expect((prompt as HTMLTextAreaElement).value).toBe('Keep the draft.');
  });

  it('cancels only this failed local echo and keeps the prompt for retry', async () => {
    const client = testMatrixClient();
    const target = room(client, 'zephyr', 'Zephyr');
    const { view, send, state, prompt } = await setup(client);
    const pendingEvent = (txn: string) => {
      const event = new MatrixEvent({
        type: 'm.room.message',
        event_id: `~${target.roomId}:${txn}`,
        room_id: target.roomId,
        sender: client.getSafeUserId(),
        content: { msgtype: 'm.text', body: 'Pending message' },
      });
      event.setStatus(EventStatus.SENDING);
      target.addPendingEvent(event, txn);
      return event;
    };
    const other = pendingEvent('unrelated');
    let fail!: () => void;
    let localEcho!: MatrixEvent;
    send.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise((_, reject) => {
          const txnId = args[3];
          if (typeof txnId !== 'string') {
            fail = () => reject(new Error('Missing transaction ID'));
            return;
          }
          localEcho = pendingEvent(txnId);
          fail = () => {
            target.updatePendingEvent(localEcho, EventStatus.NOT_SENT);
            reject(new Error('Server offline'));
          };
        })
    );
    await type(prompt, 'Try the new gear');
    const submit = view.getByRole('button', { name: 'Start session' });
    await click(submit);
    expect((prompt as HTMLTextAreaElement).disabled).toBe(true);
    await key(prompt, 'Escape');
    expect(view.getByRole('dialog')).toBeTruthy();
    await act(async () => fail());
    expect(document.activeElement).toBe(prompt);
    expect(localEcho.status).toBe(EventStatus.CANCELLED);
    expect(other.status).toBe(EventStatus.SENDING);
    expect(view.getByRole('alert').textContent).toContain('Could not start the session');
    expect((prompt as HTMLTextAreaElement).value).toBe('Try the new gear');
    expect(state).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    await click(submit);
    expect(send).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('focuses the dialog when sending is disabled, keeps Close in the tab loop and restores focus', async () => {
    const { view, trigger, focusHistory } = await setup();
    expect(view.getByText('No joined rooms where you can send messages.')).toBeTruthy();
    expect(
      (view.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled
    ).toBe(true);
    const dialog = view.getByRole('dialog');
    expect(document.activeElement).toBe(dialog);
    const close = view.getByRole('button', { name: 'Close' });
    expect(focusHistory).toContain(dialog);
    expect(focusHistory).not.toContain(close);
    // jsdom has no native Tab behavior; verify the trap wraps from the last control.
    const cancel = view.getByRole('button', { name: 'Cancel' });
    cancel.focus();
    await key(cancel, 'Tab', { cancelable: true });
    expect(document.activeElement).toBe(close);
    await key(close, 'Escape');
    expect(view.queryByRole('dialog')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('searches a long room list and closes just the picker on Escape', async () => {
    const client = testMatrixClient();
    for (let i = 1; i <= 7; i += 1) room(client, `room-${i}`, `Workshop ${i}`);
    const { view, picker } = await setup(client);
    await openRooms(picker);
    const search = view.getByRole('searchbox');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, '7');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(view.getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual([
      'Workshop 7',
    ]);
    await key(search, 'Escape');
    expect(view.queryByRole('menu')).toBeNull();
    expect(view.getByRole('dialog')).toBeTruthy();
    await vi.waitFor(() => expect(document.activeElement).toBe(picker));
  });

  it('closes on backdrop click', async () => {
    const { view, trigger } = await setup();
    await act(async () => {
      view
        .getByRole('dialog')
        .parentElement!.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        );
    });
    expect(view.queryByRole('dialog')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
