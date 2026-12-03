import { describe, expect, it } from 'vitest';
import { parsePullRequestUrl } from './github';
import plugin from './index';

describe('plugin', () => {
  it('opens the pull requests page and its details from one rail tab', () => {
    expect(plugin.railTabs).toMatchObject([
      {
        id: 'pull-requests',
        label: 'railLabel',
        description: 'railDescription',
        path: '',
        useState: expect.any(Function),
      },
    ]);
    expect(plugin.translations?.en?.railDescription).toBe(
      'Show a Pull Requests button in the sidebar for linked pull requests and their sessions. When hidden, open it from the ⋮ menu in Home.'
    );
    expect(plugin.pages?.map(({ path }) => path)).toEqual(['', ':owner/:repo/:number']);
  });

  it("a pull request link opens the pull-request panel with the card's request", () => {
    const sidePanel = plugin.messageLinks?.[0]?.sidePanel;
    expect(sidePanel?.id).toBe('pull-request');
    const url = new URL('https://github.com/mindroom-ai/mindroom-chat/pull/490');
    const request = sidePanel?.request(url);
    // The value PullRequestCard passes to panel.open, so a second click follows the link.
    expect(request).toEqual(parsePullRequestUrl(url));
    expect(JSON.stringify(request)).toBe(JSON.stringify(parsePullRequestUrl(url)));
    expect(request).toEqual({ owner: 'mindroom-ai', repo: 'mindroom-chat', number: 490 });
  });

  it('keeps only the header menu and card chips on threads, and enables interactive link hover', () => {
    expect(plugin.threadDetails).toBeUndefined();
    expect(plugin.threadCardBadges).toHaveLength(1);
    expect(plugin.threadHeaderSlot).toHaveLength(1);
    expect(plugin.messageLinks?.[0]?.hoverCardInteractive).toBe(true);
  });

  it('hides the pull-request side panel from the room header and room menu', () => {
    expect(plugin.sidePanels?.[0]).toMatchObject({ id: 'pull-request', placement: 'none' });
  });
});
