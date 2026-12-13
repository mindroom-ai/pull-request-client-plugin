// @vitest-environment jsdom
import { useRef, useState } from 'react';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import plugin from './index';
import { buildRepositoryGroups, type PullRequestsPageState } from './pullRequestsPageState';
import { RepositoryFilter } from './RepositoryFilter';
import { act } from './testing/act';

type Selection = Pick<PullRequestsPageState, 'owners' | 'repos'>;
const linked = (
  [
    ['acme', 'widgets', 42],
    ['acme', 'widgets', 43],
    ['acme', 'gadgets', 44],
    ['northwind', 'widgets', 45],
  ] as const
).map(([owner, repo, number]) => ({ pullRequest: { owner, repo, number } }));

function setup(
  groups = linked,
  initial: Selection = { owners: [], repos: [] },
  screenSize: 'Desktop' | 'Mobile' = 'Desktop'
) {
  function Filter() {
    const [selection, setSelection] = useState(initial);
    const fallbackFocusRef = useRef<HTMLInputElement>(null);
    return (
      <>
        <input ref={fallbackFocusRef} type="search" aria-label="Search pull requests" />
        <RepositoryFilter
          groups={buildRepositoryGroups(groups, selection.owners, selection.repos)}
          selection={selection}
          onChange={setSelection}
          fallbackFocusRef={fallbackFocusRef}
        />
      </>
    );
  }
  return renderPluginComponent(<Filter />, { id: 'pull-requests', plugin, screenSize });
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

describe('Repository filter', () => {
  it('searches and navigates the grouped checklist, narrows an org, and clears its selection', async () => {
    const view = await setup();
    const trigger = view.getByRole('button', { name: 'Filter repositories' });
    expect(trigger.textContent).toBe('Repositories');
    await click(trigger);
    const dialog = view.getByRole('dialog', { name: 'Filter repositories' });
    const field = view.getByRole('searchbox', { name: 'Filter repositories...' });
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
    await search(field, 'absent');
    expect(view.getByText('No matching repositories')).toBeTruthy();
    await search(field, 'ACME');
    const checkbox = (name: string, description: string) =>
      view.getByRole('checkbox', { name, description });
    const acme = checkbox('acme', '3 pull requests');
    const widgets = checkbox('acme/widgets', '2 pull requests');
    const gadgets = checkbox('acme/gadgets', '1 pull request');
    expect(view.getAllByRole('checkbox')).toEqual([acme, widgets, gadgets]);
    await press(field, 'ArrowDown');
    expect(document.activeElement).toBe(acme);
    await click(acme);
    expect(trigger.textContent).toBe('acme');
    expect(widgets.getAttribute('aria-checked')).toBe('true');
    expect(gadgets.getAttribute('aria-checked')).toBe('true');
    await press(acme, 'ArrowDown');
    expect(document.activeElement).toBe(widgets);
    await click(widgets);
    expect(acme.getAttribute('aria-checked')).toBe('mixed');
    expect(widgets.getAttribute('aria-checked')).toBe('false');
    expect(gadgets.getAttribute('aria-checked')).toBe('true');
    await press(widgets, 'Escape');
    expect((field as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(field);
    expect(view.getByRole('dialog')).toBe(dialog);
    const northwind = view.getByRole('checkbox', { name: 'northwind' });
    await click(northwind);
    expect(trigger.textContent).toBe('2 repos');
    await click(acme);
    expect(trigger.textContent).toBe('2 orgs');
    await search(field, 'widgets');
    const otherWidgets = view.getByRole('checkbox', { name: 'northwind/widgets' });
    expect(view.getAllByRole('checkbox')).toEqual([acme, widgets, northwind, otherWidgets]);
    await press(field, 'ArrowUp');
    const clear = view.getByRole('button', { name: 'Clear' });
    expect(document.activeElement).toBe(clear);
    await click(clear);
    expect(document.activeElement).toBe(field);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await click(otherWidgets);
    expect(trigger.textContent).toBe('northwind/widgets');
    expect(trigger.title).toBe('northwind/widgets');
    await press(field, 'Escape');
    await press(field, 'Escape');
    expect(view.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('shows a lone stale organization so it can be unchecked', async () => {
    const view = await setup([], { owners: ['northwind'], repos: [] });
    await click(view.getByRole('button', { name: 'Filter repositories: northwind' }));
    await click(view.getByRole('checkbox', { name: 'northwind', checked: true }));
    expect(view.getByText('No matching repositories')).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('closes and refocuses the trigger when the overlay intercepts a press over it', async () => {
    const view = await setup();
    const trigger = view.getByRole('button', { name: 'Filter repositories' });
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 100, 30));
    await click(trigger);
    const field = view.getByRole('searchbox', { name: 'Filter repositories...' });
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
    await search(field, 'widgets');

    const outside = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      clientX: 30,
      clientY: 40,
    });
    await act(async () => document.body.dispatchEvent(outside));
    expect(outside.defaultPrevented).toBe(true);
    expect(view.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await click(trigger);
    expect(
      (view.getByRole('searchbox', { name: 'Filter repositories...' }) as HTMLInputElement).value
    ).toBe('');
  });

  it('closes and clears search when the trigger itself is clicked again', async () => {
    const view = await setup();
    const trigger = view.getByRole('button', { name: 'Filter repositories' });
    await click(trigger);
    await search(view.getByRole('searchbox', { name: 'Filter repositories...' }), 'widgets');
    await click(trigger);
    expect(view.queryByRole('dialog')).toBeNull();

    await click(trigger);
    expect(
      (view.getByRole('searchbox', { name: 'Filter repositories...' }) as HTMLInputElement).value
    ).toBe('');
  });

  it('opens on mobile without focusing search and returns focus to the trigger on Escape', async () => {
    const view = await setup(linked, undefined, 'Mobile');
    const trigger = view.getByRole('button', { name: 'Filter repositories' });
    await click(trigger);
    const field = view.getByRole('searchbox', { name: 'Filter repositories...' });
    // Let the focus trap's deferred initial-focus callback run.
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 0)));
    expect(document.activeElement).not.toBe(field);

    await press(document.activeElement!, 'Escape');
    expect(view.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
