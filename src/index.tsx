import { lazy } from 'react';
import { Icons } from 'folds';
import type { ClientPlugin } from '@mindroom/client-sdk/core';
import { parsePullRequestUrl } from './github';
import { PullRequestCard, PullRequestLinkHoverCard } from './PullRequestCard';
import { en } from './strings';
import { ThreadCardPullRequests } from './ThreadCardPullRequests';
import { ThreadPullRequestsButton } from './ThreadPullRequestsButton';
import './styles.css';

// The panel loads when it first opens: it carries the diff libraries, which the card does not need.
const PullRequestPanel = lazy(() => import('./PullRequestPanel'));

const plugin: ClientPlugin = {
  messageLinks: [
    {
      match: (url) => parsePullRequestUrl(url) !== undefined,
      Component: PullRequestCard,
      // The card's request, so a click while the panel shows this pull request opens it on GitHub.
      sidePanel: { id: 'pull-request', request: (url) => parsePullRequestUrl(url) },
      hoverCard: PullRequestLinkHoverCard,
      hoverCardInteractive: true,
    },
  ],
  sidePanels: [
    {
      id: 'pull-request',
      label: 'panelLabel',
      icon: Icons.Code,
      // Opened from pull request links, cards, chips, and the thread PR button, not an empty menu entry.
      placement: 'none',
      remember: true,
      Component: PullRequestPanel,
      // Its top row shows the pull request and its own floating control pill (Fill, Fold, Close),
      // replacing both the room's title row and its open frame strip.
      title: 'own',
      frameControls: 'own',
    },
  ],
  threadCardBadges: [{ Component: ThreadCardPullRequests, hoverCard: true }],
  threadHeaderSlot: [ThreadPullRequestsButton],
  translations: { en },
};

export default plugin;
