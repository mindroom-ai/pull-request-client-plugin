// @vitest-environment jsdom
import {
  activeRoom,
  click,
  fill,
  fixture,
  navigate,
  press,
  prReads,
  root,
  setup,
  storageKey,
} from './testing/pullRequestsPage';
import { describe, expect, it, vi } from 'vitest';
import { THREAD_PULL_REQUEST_EVENT_TYPE } from './threadPullRequests';
import { act } from './testing/act';
import { writeTestState } from './testing/matrixClient';

describe('Pull Requests page persistence and navigation', () => {
  it('restores the root PR when browser Back returns from an explicit detail route', async () => {
    const { view } = await setup();
    expect(
      (await view.findByRole('button', { name: /widgets #42/ })).getAttribute('aria-current')
    ).toBe('true');
    await click(view.getByRole('button', { name: /widgets #43/ }));
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(view.getByRole('button', { name: 'Browser Back' }));
    expect(view.getByLabelText('Current route').textContent).toBe(root);
    expect(view.getByRole('button', { name: /widgets #42/ }).getAttribute('aria-current')).toBe(
      'true'
    );
    expect(await view.findByRole('heading', { name: 'Tune the motor controller' })).toBeTruthy();
  });

  it('restores the root fallback on Back after a remount, but keeps the chosen PR for the rail', async () => {
    const { view } = await setup();
    const back = view.getByRole('button', { name: 'Browser Back' });
    const home = view.getByRole('link', { name: 'Home rail' });
    await view.findByRole('heading', { name: 'Tune the motor controller' });
    await click(view.getByRole('button', { name: /widgets #43/ }));
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(home);
    await click(back);
    expect(view.getByLabelText('Current route').textContent).toBe(`${root}/acme/widgets/43`);
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(back);
    expect(view.getByLabelText('Current route').textContent).toBe(root);
    expect(await view.findByRole('heading', { name: 'Tune the motor controller' })).toBeTruthy();

    await click(home);
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    expect(await view.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
  });

  it('restores selection, filters and scroll after leaving; restores the saved PR after initial sync', async () => {
    const data = fixture();
    data.link(data.nursery, '$Upgrade the jig', 44, undefined, 'acme/gadgets');
    const { view } = await setup(data);
    await click(await view.findByRole('button', { name: /widgets #43/ }));
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(view.getByRole('button', { name: 'Draft' }));
    await click(view.getByRole('button', { name: 'Active' }));
    await fill(view.getByRole('searchbox', { name: 'Search pull requests' }), '#42');
    await click(view.getByRole('button', { name: 'Filter repositories' }));
    expect(view.queryByRole('checkbox', { name: /^acme$/i })).toBeNull();
    await click(view.getByRole('checkbox', { name: /widgets/ }));
    await press(view.getByRole('searchbox', { name: 'Filter repositories...' }), 'Escape');
    const list = view.getByRole('region', { name: 'Pull Requests' });
    await act(async () => {
      list.scrollTop = 120;
      list.dispatchEvent(new Event('scroll'));
    });

    await click(view.getByRole('link', { name: 'Home rail' }));
    expect(view.queryByRole('region', { name: 'Pull Requests' })).toBeNull();
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    expect(view.getByRole('region', { name: 'Pull Requests' }).scrollTop).toBe(120);
    expect(await view.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
    view.unmount();

    const syncing = fixture({ linked: false });
    const { view: reloaded } = await setup(syncing);
    expect(reloaded.getByDisplayValue('#42')).toBeTruthy();
    expect(reloaded.getByRole('button', { name: 'Draft', pressed: true })).toBeTruthy();
    expect(reloaded.getByRole('button', { name: 'Active', pressed: true })).toBeTruthy();
    expect(reloaded.getByRole('button', { name: 'Filter repositories: widgets' })).toBeTruthy();
    expect(reloaded.getByText('0 / 0')).toBeTruthy();
    await act(async () => {
      syncing.link(syncing.workshop, '$Tune the motor', 42);
      syncing.link(syncing.nursery, '$Inspect the bearings', 43);
    });
    expect(await reloaded.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
    expect(reloaded.getByText('1 / 2')).toBeTruthy();
  });

  it('reloads an anonymous title search without having clicked a PR row', async () => {
    const { view } = await setup();
    await view.findByRole('heading', { name: 'Tune the motor controller' });
    await fill(view.getByRole('searchbox'), 'controller');
    expect(view.getByLabelText('Current route').textContent).toBe(root);
    view.unmount();

    // setup makes a new Matrix client and QueryClient, with no authenticated metadata reads.
    const { view: reloaded } = await setup();
    expect(reloaded.getByDisplayValue('controller')).toBeTruthy();
    expect(
      await reloaded.findByRole('heading', { name: 'Tune the motor controller' })
    ).toBeTruthy();
    expect(
      await reloaded.findByRole('button', { name: /widgets #42.*Tune the motor controller/ })
    ).toBeTruthy();
    expect(reloaded.getByText('1 of 2 pull requests')).toBeTruthy();
  });

  it('uses a singular filtered count label when there is one linked PR', async () => {
    const data = fixture({ linked: false });
    data.link(data.workshop, '$Tune the motor', 42);
    const { view } = await setup(data);
    await fill(view.getByRole('searchbox'), '#42');
    expect(view.getByText('1 of 1 pull request')).toBeTruthy();
  });

  it('keeps the fallback PR and its draft when a previously saved PR is relinked', async () => {
    const data = fixture();
    const { view } = await setup(data);
    await click(await view.findByRole('button', { name: /widgets #43/ }));
    await view.findByRole('heading', { name: 'Inspect the bearings' });
    await click(view.getByRole('link', { name: 'Home rail' }));
    await act(async () =>
      writeTestState(
        data.nursery,
        THREAD_PULL_REQUEST_EVENT_TYPE,
        JSON.stringify(['$Inspect the bearings', 'acme/widgets#43']),
        {}
      )
    );

    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    const fallback = await view.findByRole('heading', { name: 'Tune the motor controller' });
    expect(view.queryByRole('button', { name: /widgets #43/ })).toBeNull();
    await click(view.getByRole('button', { name: '+ New session' }));
    const prompt = view.getByRole('textbox', { name: 'Prompt' });
    await fill(prompt, 'Keep the draft.');

    await act(async () => data.link(data.nursery, '$Inspect the bearings', 43));
    expect(view.getByRole('button', { name: /widgets #43/ })).toBeTruthy();
    expect(view.getByRole('heading', { name: 'Tune the motor controller' })).toBe(fallback);
    expect(view.getByRole('textbox', { name: 'Prompt' })).toBe(prompt);
    expect((prompt as HTMLTextAreaElement).value).toBe('Keep the draft.');
  });

  it('retries restoring scroll when a title search needs metadata to render its rows', async () => {
    const { view } = await setup();
    await view.findByRole('heading', { name: 'Tune the motor controller' });
    await fill(view.getByRole('searchbox'), 'motor controller');
    const list = view.getByRole('region', { name: 'Pull Requests' });
    await act(async () => {
      list.scrollTop = 120;
      list.dispatchEvent(new Event('scroll'));
    });
    await click(view.getByRole('link', { name: 'Home rail' }));

    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    const attempts: number[] = [];
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (
      this: Element,
      value: number
    ) {
      // jsdom has no layout; model the browser clamping the scroll offset without list rows.
      const applied = this.querySelector('.mrpr-pr-row') ? value : 0;
      scrollTop.set!.call(this, applied);
      attempts.push(applied);
      if (applied !== value) this.dispatchEvent(new Event('scroll'));
    });
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    await view.findByRole('button', { name: /widgets #42.*Tune the motor controller/ });
    expect(attempts).toEqual([0, 120]);
    expect(view.getByRole('region', { name: 'Pull Requests' }).scrollTop).toBe(120);
  });

  it('does not retry a clamped scroll restoration after a keyboard filter change', async () => {
    const { view } = await setup();
    await view.findByRole('heading', { name: 'Tune the motor controller' });
    const list = view.getByRole('region', { name: 'Pull Requests' });
    await act(async () => {
      list.scrollTop = 120;
      list.dispatchEvent(new Event('scroll'));
    });
    await click(view.getByRole('link', { name: 'Home rail' }));

    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    let clamp = true;
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (
      this: Element,
      value: number
    ) {
      scrollTop.set!.call(this, clamp ? 0 : value);
    });
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    clamp = false;
    await fill(view.getByRole('searchbox'), '#42');
    expect(view.getByText('1 / 2')).toBeTruthy();
    expect(view.getByRole('region', { name: 'Pull Requests' }).scrollTop).toBe(0);
  });

  it('remembers keyboard scrolling after a clamped scroll restoration', async () => {
    const { view } = await setup();
    const home = view.getByRole('link', { name: 'Home rail' });
    const rail = view.getByRole('link', { name: 'Pull Requests rail' });
    const list = () => view.getByRole('region', { name: 'Pull Requests' });
    const scroll = (top: number) =>
      act(async () => {
        const master = list();
        master.scrollTop = top;
        master.dispatchEvent(new Event('scroll'));
      });
    await scroll(2000);
    await click(home);

    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (
      this: Element,
      value: number
    ) {
      scrollTop.set!.call(this, Math.min(value, 1500));
    });
    await click(rail);
    expect(list().scrollTop).toBe(1500);

    const row = view.getByRole('button', { name: /widgets #42/ });
    row.focus();
    await press(row, 'PageUp');
    await scroll(1000); // Simulate PageUp's default browser scroll in jsdom.
    await click(home);
    await click(rail);
    expect(list().scrollTop).toBe(1000);
  });

  it('reads changes from another tab and keeps unlinked repository filters clearable', async () => {
    const { view, client } = await setup(fixture(), root, 'Mobile');
    const key = storageKey(client);
    const receive = (newValue: string) =>
      act(async () => {
        localStorage.setItem(key, newValue);
        window.dispatchEvent(
          new StorageEvent('storage', { key, newValue, storageArea: localStorage })
        );
      });
    await receive('{broken json');
    expect(view.getByRole('button', { name: 'All', pressed: true })).toBeTruthy();
    await receive(
      JSON.stringify({
        search: 3,
        state: 'invalid',
        active: 'true',
        owners: [null, 'NORTHWIND', 'northwind'],
        repos: ['ACME/Gadgets', 3, 'acme/gadgets'],
      })
    );
    expect(view.getByText('0 / 2')).toBeTruthy();
    const trigger = view.getByRole('button', { name: 'Filter repositories: 2 repos' });
    await click(trigger);
    expect(view.getByRole('checkbox', { name: 'northwind', checked: true })).toBeTruthy();
    expect(view.getByRole('checkbox', { name: 'acme/gadgets', checked: true })).toBeTruthy();
    await click(view.getByRole('button', { name: 'Clear' }));
    expect(view.getByRole('dialog')).toBeTruthy();
    await press(view.getByRole('searchbox', { name: 'Filter repositories...' }), 'Escape');
    expect(view.queryByRole('button', { name: /^Filter repositories/ })).toBeNull();
    expect(document.activeElement).toBe(
      view.getByRole('searchbox', { name: 'Search pull requests' })
    );
    expect(view.getByRole('button', { name: /widgets #42/ })).toBeTruthy();
  });

  it('keeps state for the current Matrix client when storage is full', async () => {
    const { view } = await setup();
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key.endsWith('/prPage:state')) throw new DOMException('Full', 'QuotaExceededError');
      write.call(this, key, value);
    });
    await click(await view.findByRole('button', { name: /widgets #43/ }));
    await fill(view.getByRole('searchbox'), '#43');
    await act(async () => {
      localStorage.setItem('example:sidebar', 'collapsed');
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'example:sidebar',
          newValue: 'collapsed',
          storageArea: localStorage,
        })
      );
    });
    expect(view.getByDisplayValue('#43')).toBeTruthy();
    await click(view.getByRole('link', { name: 'Home rail' }));
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    expect(await view.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
    expect(view.getByDisplayValue('#43')).toBeTruthy();
    view.unmount();
    const fresh = await setup();
    expect(
      await fresh.view.findByRole('heading', { name: 'Tune the motor controller' })
    ).toBeTruthy();
    expect(fresh.view.queryByDisplayValue('#43')).toBeNull();
  });

  it.each(['mounted', 'unmounted'])(
    'replaces a failed local write when another tab updates the %s page’s state',
    async (page) => {
      const { view, client } = await setup(fixture(), root, 'Mobile');
      const key = storageKey(client);
      const write = Storage.prototype.setItem;
      const failed = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        name,
        value
      ) {
        if (name === key) throw new DOMException('Full', 'QuotaExceededError');
        write.call(this, name, value);
      });
      await fill(view.getByRole('searchbox'), '#42');
      expect(view.getByDisplayValue('#42')).toBeTruthy();
      expect(localStorage.getItem(key)).toBeNull();
      failed.mockRestore();

      if (page === 'unmounted') await click(view.getByRole('link', { name: 'Home rail' }));
      const newValue = JSON.stringify({ search: '#43', state: 'merged' });
      await act(async () => {
        localStorage.setItem(key, newValue);
        window.dispatchEvent(
          new StorageEvent('storage', { key, newValue, storageArea: localStorage })
        );
      });
      if (page === 'unmounted') await click(view.getByRole('link', { name: 'Pull Requests rail' }));
      expect(view.getByDisplayValue('#43')).toBeTruthy();
      await click(view.getByRole('button', { name: 'Active' }));
      expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
        search: '#43',
        state: 'merged',
        active: true,
      });
    }
  );

  it('does not save a detail URL carried over from another account', async () => {
    const account = fixture();
    const key = storageKey(account.client);
    const saved = JSON.stringify({ selectedKey: 'acme/widgets#43' });
    localStorage.setItem(key, saved);

    // The active account has switched, but the router has not left the previous account's PR.
    const { view } = await setup(account, `${root}/northwind/harbor/42`);
    await view.findByRole('heading', { name: 'Tune the motor controller' });
    expect(localStorage.getItem(key)).toBe(saved);
    await click(view.getByRole('link', { name: 'Home rail' }));
    await click(view.getByRole('link', { name: 'Pull Requests rail' }));
    expect(await view.findByRole('heading', { name: 'Inspect the bearings' })).toBeTruthy();
  });

  it('keeps the replacement root PR open when a filter hides it after unlinking the saved PR', async () => {
    const data = fixture();
    data.link(data.nursery, '$Retire the fixture', 44);
    localStorage.setItem(
      storageKey(data.client),
      JSON.stringify({ selectedKey: 'acme/widgets#42' })
    );
    const { view } = await setup(data);
    await view.findByRole('heading', { name: 'Tune the motor controller' });

    await act(async () =>
      writeTestState(
        data.workshop,
        THREAD_PULL_REQUEST_EVENT_TYPE,
        JSON.stringify(['$Tune the motor', 'acme/widgets#42']),
        {}
      )
    );
    const replacement = await view.findByRole('heading', { name: 'Inspect the bearings' });
    await fill(view.getByRole('searchbox'), '#44');
    expect(view.getByRole('button', { name: /widgets #44/ })).toBeTruthy();
    expect(view.queryByRole('button', { name: /widgets #43/ })).toBeNull();
    expect(view.getByRole('heading', { name: 'Inspect the bearings' })).toBe(replacement);
  });

  it('keeps mobile list and detail separate, navigates back, and jumps without a side panel', async () => {
    const { view } = await setup(fixture(), root, 'Mobile');
    expect(await view.findByRole('heading', { name: 'Pull Requests' })).toBeTruthy();
    expect(view.queryByRole('region', { name: 'Linked sessions' })).toBeNull();
    expect(prReads()).toEqual([]);
    await fill(view.getByRole('searchbox'), '#42');
    await act(async () => {
      const list = view.getByRole('region', { name: 'Pull Requests' });
      list.scrollTop = 96;
      list.dispatchEvent(new Event('scroll'));
    });
    await click(view.getByRole('button', { name: /widgets #42/ }));
    expect(view.queryByRole('heading', { name: 'Pull Requests' })).toBeNull();
    await click(view.getByRole('button', { name: /Tune the motor.*Working/ }));
    expect(navigate).toHaveBeenCalledWith(activeRoom, '$Tune the motor', undefined);
    await click(view.getByRole('button', { name: 'Back to Pull Requests' }));
    expect(view.getByLabelText('Current route').textContent).toBe(root);
    expect(view.getByLabelText('Current route').getAttribute('data-navigation-type')).toBe('POP');
    expect(view.getByRole('heading', { name: 'Pull Requests' })).toBeTruthy();
    expect(view.getByDisplayValue('#42')).toBeTruthy();
    expect(view.getByRole('region', { name: 'Pull Requests' }).scrollTop).toBe(96);
    expect(view.queryByRole('region', { name: 'Linked sessions' })).toBeNull();
  });

  it('replaces a directly opened mobile detail route with the list', async () => {
    const { view } = await setup(fixture(), `${root}/acme/widgets/42`, 'Mobile');
    await click(await view.findByRole('button', { name: 'Back to Pull Requests' }));
    expect(view.getByLabelText('Current route').textContent).toBe(root);
    expect(view.getByLabelText('Current route').getAttribute('data-navigation-type')).toBe(
      'REPLACE'
    );
  });
});
