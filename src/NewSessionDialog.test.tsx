// @vitest-environment jsdom
import { useState, type ComponentProps } from 'react';
import type { FocusTrap } from 'focus-trap-react';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import type { MatrixClient } from 'matrix-js-sdk';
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
const key = (element: HTMLElement, key: string, ctrlKey = false) =>
  act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true }));
  });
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
  await click(trigger);
  return { view, trigger, send, state, prompt: view.getByRole('textbox', { name: 'Prompt' }) };
}

beforeEach(() => navigate.mockClear());

describe('New session dialog', () => {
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
    const { view, prompt } = await setup(client);
    expect(
      view.getByRole('dialog', { name: 'New session on acme/widgets #42' }).textContent
    ).toContain('Tune the controller');
    expect(view.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Zephyr (linked)',
      'Oak (linked)',
      'Willow',
      'Aspen',
      'Birch',
    ]);
    expect((view.getByRole('combobox') as HTMLSelectElement).value).toBe(recent.roomId);
    await vi.waitFor(() => expect(document.activeElement).toBe(prompt));
  });

  it('sends a trimmed prompt with the PR link, records the Matrix link and opens the desktop thread', async () => {
    const client = testMatrixClient();
    const target = room(client, 'zephyr', 'Zephyr');
    const { view, send, state, prompt } = await setup(client);
    expect(
      (view.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled
    ).toBe(true);
    await type(prompt, '  Check the controller.  ');
    await key(prompt, 'Enter', true);
    expect(send).toHaveBeenCalledExactlyOnceWith(target.roomId, `${url}\n\nCheck the controller.`);
    expect(state).toHaveBeenCalledExactlyOnceWith(
      target.roomId,
      THREAD_PULL_REQUEST_EVENT_TYPE,
      {
        url,
        set_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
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
    const body = `What changed in ${url}?`;
    await type(prompt, body);
    await click(view.getByRole('button', { name: 'Start session' }));
    expect(send).toHaveBeenCalledExactlyOnceWith(target.roomId, body);
    expect(state).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(target.roomId, ROOT_ID, undefined);
  });

  it('keeps the submitted session when link state fails', async () => {
    const client = testMatrixClient();
    const target = room(client, 'zephyr', 'Zephyr');
    const { view, send, state, prompt } = await setup(client);
    state.mockRejectedValueOnce(new Error('State rejected'));
    await type(prompt, `Compare with ${url}0`);
    await click(view.getByRole('button', { name: 'Start session' }));
    expect(send).toHaveBeenCalledExactlyOnceWith(target.roomId, `${url}\n\nCompare with ${url}0`);
    expect(view.queryByRole('dialog')).toBeNull();
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('keeps the prompt on send failure, then lets the user retry', async () => {
    const client = testMatrixClient();
    room(client, 'zephyr', 'Zephyr');
    const { view, send, state, prompt } = await setup(client);
    let fail!: (error: Error) => void;
    send.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        })
    );
    await type(prompt, 'Try the new gear');
    const submit = view.getByRole('button', { name: 'Start session' });
    await click(submit);
    expect((prompt as HTMLTextAreaElement).disabled).toBe(true);
    await key(prompt, 'Escape');
    expect(view.getByRole('dialog')).toBeTruthy();
    await act(async () => fail(new Error('Server offline')));
    expect(view.getByRole('alert').textContent).toContain('Could not start the session');
    expect((prompt as HTMLTextAreaElement).value).toBe('Try the new gear');
    expect(state).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    await click(submit);
    expect(send).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('explains why sending is disabled and restores launcher focus after Escape', async () => {
    const { view, trigger } = await setup();
    expect(view.getByText('No joined rooms where you can send messages.')).toBeTruthy();
    expect(
      (view.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled
    ).toBe(true);
    await key(view.getByRole('button', { name: 'Close' }), 'Escape');
    expect(view.queryByRole('dialog')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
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
