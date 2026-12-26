// @vitest-environment jsdom
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import plugin from '../index';
import { act } from '../testing/act';
import { DiffNotesBar } from './DiffNotesBar';
import { createDiffNoteStore, formatDiffNotes, parseDiffNotes, type DiffNote } from './diffNotes';
import { useState } from 'react';

const host = vi.hoisted(() => ({ append: undefined as ((text: string) => boolean) | undefined }));
vi.mock('@mindroom/client-sdk/room', async (original) => ({
  ...(await original<typeof import('@mindroom/client-sdk/room')>()),
  useAppendToShownThread: () => host.append,
}));

const oldNote: DiffNote = {
  id: 'orchard-note',
  path: 'doc/orchard.md',
  side: 'LEFT',
  startLine: 6,
  endLine: 6,
  commitSha: 'b'.repeat(40),
  viewKind: 'pull-request',
  codeExcerpt: 'Water on Tuesday.',
  body: 'Keep the watering schedule.',
};
const batch = formatDiffNotes([oldNote]);
const clipboard = { writeText: vi.fn(async (_text: string) => {}) };

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: async (_: string, callback: () => unknown) => callback() },
  });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  clipboard.writeText.mockClear();
});
afterEach(() => {
  host.append = undefined;
  Reflect.deleteProperty(navigator, 'locks');
  Reflect.deleteProperty(navigator, 'clipboard');
});

async function show() {
  let raw = JSON.stringify([oldNote]);
  let replace: (note: DiffNote) => void;
  const read = () => parseDiffNotes(raw);
  function Holder() {
    const [notes, setNotes] = useState(read);
    const [pending, setPending] = useState(false);
    const store = createDiffNoteStore(
      {
        getItem: () => raw,
        setItem: (_, text) => {
          raw = text;
          setNotes(read());
          return true;
        },
        removeItem: () => {
          throw new Error('Use checked setItem');
        },
      },
      'orchard'
    );
    replace = (note) => {
      store.save(note, oldNote);
    };
    return (
      <DiffNotesBar
        notes={notes}
        offDiff={notes}
        store={store}
        editing={false}
        editDisabled={pending}
        pending={pending}
        onPendingChange={setPending}
        hasLinkedThreads
        onEdit={() => {}}
        onRemove={() => {}}
      />
    );
  }
  const view = await renderPluginComponent(<Holder />, { id: 'pull-requests', plugin });
  const add = view.getByRole('button', { name: 'Add 1 note to composer' }) as HTMLButtonElement;
  const copy = () => act(async () => view.getByRole('button', { name: 'Copy notes' }).click());
  return { view, add, copy, read, replace: (note: DiffNote) => act(async () => replace(note)) };
}

it('explains the unavailable composer, displays original code and commit, and copies without clearing', async () => {
  const { view, add, copy, read } = await show();
  expect(add.disabled).toBe(true);
  expect(view.getByText(/requires an open, writable main thread composer/)).toBeTruthy();
  expect(view.getByText(/linked threads control/)).toBeTruthy();
  expect(view.getByText(oldNote.commitSha)).toBeTruthy();
  expect(view.getByText(oldNote.codeExcerpt)).toBeTruthy();
  await copy();
  expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(batch);
  expect(read()).toEqual([oldNote]);
});

it('does not clear a refused batch, still copies it, and clears it only after a true result', async () => {
  host.append = vi
    .fn<NonNullable<typeof host.append>>()
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  const { view, add, copy, read } = await show();
  await act(async () => add.click());
  expect(view.getByRole('status').textContent).toContain('did not accept');
  expect(read()).toEqual([oldNote]);
  await copy();
  expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(batch);
  await act(async () => add.click());
  expect(host.append).toHaveBeenNthCalledWith(1, batch);
  expect(host.append).toHaveBeenNthCalledWith(2, batch);
  expect(read()).toEqual([]);
  expect(view.queryByRole('region', { name: 'Local diff notes' })).toBeNull();
});

it.each([false, true])(
  'clears copy feedback when the copied batch changes (clipboard failure: %s)',
  async (fails) => {
    if (fails) clipboard.writeText.mockRejectedValueOnce(new Error('No clipboard'));
    const { view, copy, replace } = await show();
    await copy();
    expect(view.getByRole('status').textContent).toContain(
      fails ? 'clipboard is unavailable' : 'Notes copied'
    );
    if (fails)
      expect((view.getByRole('textbox', { name: 'Copy notes' }) as HTMLTextAreaElement).value).toBe(
        batch
      );
    await replace({ ...oldNote, body: 'Water only after checking the soil.' });
    expect(view.queryByRole('status')).toBeNull();
    expect(view.queryByRole('textbox', { name: 'Copy notes' })).toBeNull();
  }
);
