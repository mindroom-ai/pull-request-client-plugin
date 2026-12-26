// @vitest-environment jsdom
import { parsePatchFiles } from '@pierre/diffs';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { expect, it, vi } from 'vitest';
import plugin from '../index';
import { act } from '../testing/act';
import { DiffNoteEditor, type DiffNoteEditorState } from './DiffNoteAnnotation';

const draft: DiffNoteEditorState = {
  focusRange: true,
  file: parsePatchFiles(
    'diff --git a/nursery.ts b/nursery.ts\n--- a/nursery.ts\n+++ b/nursery.ts\n@@ -5,2 +5,2 @@\n-old\n+new\n context\n'
  )[0]!.files[0]!,
  note: {
    id: 'nursery-note',
    path: 'nursery.ts',
    side: 'RIGHT',
    startLine: 5,
    endLine: 5,
    commitSha: 'd'.repeat(40),
    viewKind: 'commit',
    body: '',
    codeExcerpt: '',
  },
};

const valueOf = (element: HTMLElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set?.call(
      element,
      value
    );
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })
    );
  });

it('focuses the editable range, validates it on the chosen side, and keeps text after storage failure', async () => {
  const save = vi
    .fn<React.ComponentProps<typeof DiffNoteEditor>['onSave']>()
    .mockResolvedValueOnce('storageError')
    .mockResolvedValueOnce('saved');
  const close = vi.fn();
  const view = await renderPluginComponent(
    <DiffNoteEditor draft={draft} onSave={save} onClose={close} />,
    { id: 'pull-requests', plugin }
  );
  const start = view.getByRole('textbox', { name: 'Start line' });
  const end = view.getByRole('textbox', { name: 'End line' });
  const textarea = view.getByRole('textbox', { name: /^Note$/ }) as HTMLTextAreaElement;
  const submit = view.getByRole('button', { name: 'Save local note' });
  expect(document.activeElement).toBe(start);
  await valueOf(textarea, ' Retain the old option. ');
  await valueOf(end, '20');
  await act(async () => submit.click());
  expect(view.getByRole('alert').textContent).toContain('continuous range');
  expect(save).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(start);
  await valueOf(view.getByRole('combobox', { name: 'Side' }), 'LEFT');
  await valueOf(end, '6');
  await act(async () => submit.click());
  expect(view.getByRole('alert').textContent).toContain('storage');
  expect(textarea.value).toBe(' Retain the old option. ');
  expect(close).not.toHaveBeenCalled();
  expect(save).toHaveBeenNthCalledWith(
    1,
    {
      ...draft.note,
      side: 'LEFT',
      endLine: 6,
      body: 'Retain the old option.',
      codeExcerpt: 'old\ncontext',
    },
    undefined
  );
  await act(async () => submit.click());
  expect(close).toHaveBeenCalledOnce();
});
