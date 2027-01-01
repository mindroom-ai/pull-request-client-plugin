import { join } from 'node:path';
import { greenhouseAfter, greenhousePatch, greenhousePath } from '../src/testing/greenhouseDiff';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginWithPassword } from '@mindroom/e2e/auth';
import { createRoom } from '@mindroom/e2e/createRoom';
import {
  DISPOSABLE_HOMESERVER as HOMESERVER,
  disposableHomeserverIsUp,
  registerDisposableUser,
  type DisposableUser,
} from '@mindroom/e2e/disposableAccounts';
import {
  joinRoom,
  matrixFetch,
  registerAgentAccount,
  sendRoomMessage,
  sendStateEvent,
  type MatrixSession,
} from '@mindroom/e2e/matrix';
import { touch } from '@mindroom/e2e/touch';

// A thread's pull requests in a production build with this plugin, against the disposable
// homeserver, with GitHub's API answered by the page (no request leaves the test). The links are
// the room state events MindRoom's backend plugin writes; here the room's creator writes them. A
// thread's card in the Compact view shows up to two chips (one on a phone) in the pull requests
// menu's order and the count of the rest; a click on a chip opens the thread and the pull request
// in the side panel; the open thread's banner has one button for its pull requests, in the color
// of their state together (open, merged or closed), whose menu lists them and
// opens each in the panel, the panel's marked current; a mouse that rests on a chip on a card
// opens its hover card beside it;
// a link written or cleared while the room is open shows on its card at once, also after a gap in
// the room's sync; the room's seven threads leave the SDK's emitters within their listener limit; and
// a thread's worktree, which MindRoom's `thread-worktree` backend plugin writes, shows as its
// branch on its card and in the open thread's pull requests menu until it is cleared; a PR in a
// filled Code panel can jump to a linked thread without closing the panel; and a viewer
// who can write merges a pull request from the panel's header with two clicks (and is asked before
// its branch goes), sees GitHub's reason for a refused merge, chooses the merge method that the
// next pull request and the next page load keep, closes and reopens a pull request, and updates a
// branch behind its base from the base branch's warning (and is told only that the update was
// requested when GitHub has not made it yet), with the header's controls on a phone, where the header
// scrolls away under a bar that brings it back; and without
// a token, with the GitHub account connected in the room's MindRoom server (which the page also
// answers), the chips, the panel and a merge go through that server, and the page asks GitHub
// nothing itself; and at a page zoom of 150 % the panel's text, its diffs and its file tree are
// half again as large as at 100 %, where they keep their sizes.
// Set MRPR_SHOTS=<directory> to save the screenshots of the pull request.

const LINK_EVENT = 'com.mindroom.thread.pull_request';
const WORKTREE_EVENT = 'com.mindroom.thread.worktree';
const PASSWORD = 'thread-pull-requests-password';
const RUN = Date.now().toString(36);
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const PHONE_CONTEXT = {
  viewport: PHONE,
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
  serviceWorkers: 'block',
} as const;

test.use({ viewport: DESKTOP, deviceScaleFactor: 2, serviceWorkers: 'block' });

// GitHub's side: the pull requests the threads link to.

type Checks = 'running' | 'passing' | 'failing' | 'none';
type Pull = {
  repo: 'webapp' | 'api';
  number: number;
  title: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  checks: Checks;
  branch: string;
  /** The base branch; `main` when absent. */
  base?: string;
  /** The lines it adds and deletes, and the files it changes. */
  size: [number, number, number];
  author: string;
  body: string;
  labels?: string[];
  approvedBy?: string;
  /** Asked for a review that has not come yet. */
  reviewers?: string[];
  comment?: { author: string; body: string };
  /** Minutes since its last activity on GitHub; 42 when absent. */
  updated?: number;
};

const PULLS = {
  sessionStore: {
    repo: 'webapp',
    number: 412,
    title: 'Store sessions in Redis',
    state: 'open',
    checks: 'running',
    branch: 'redis-sessions',
    size: [184, 37, 7],
    author: 'acme-builder',
    body: 'Moves the session store from Postgres to Redis behind the `SessionStore` interface.',
    labels: ['backend', 'performance'],
    reviewers: ['platform-lead'],
    comment: {
      author: 'platform-lead',
      body: 'Keep the Postgres fallback until the cache is warm after a deploy.',
    },
  },
  tokenEndpoint: {
    repo: 'api',
    number: 87,
    title: 'Read sessions from Redis in the token endpoint',
    state: 'open',
    checks: 'passing',
    branch: 'redis-sessions',
    size: [42, 9, 3],
    author: 'acme-builder',
    body: 'The token endpoint reads the session through the new store, with the same expiry.',
    labels: ['backend'],
    approvedBy: 'api-reviewer',
  },
  darkMode: {
    repo: 'webapp',
    number: 418,
    title: 'Dark mode tokens and toggle for the settings page',
    state: 'draft',
    checks: 'none',
    branch: 'settings-dark-mode',
    size: [326, 58, 12],
    author: 'acme-builder',
    body: 'Adds the dark colour tokens and the toggle. Tests for the toggle follow.',
    labels: ['frontend'],
  },
  checkoutClock: {
    repo: 'webapp',
    number: 405,
    title: "Pin the payment mock's clock in the checkout test",
    state: 'open',
    checks: 'failing',
    branch: 'checkout-test-clock',
    size: [11, 4, 1],
    author: 'acme-builder',
    body: 'The checkout test read the wall clock, so a slow runner saw an expired card.',
    // Enough reviewers and labels to fill its hover card.
    labels: [
      'tests',
      'payments-and-billing',
      'continuous-integration',
      'flaky-test-investigation',
      'needs-backport-to-release',
    ],
    reviewers: [1, 2, 3, 4, 5].map((index) => `checkout-payments-reviewer-${index}`),
    approvedBy: 'checkout-payments-reviewer-lead',
  },
  rateLimit: {
    repo: 'api',
    number: 79,
    title: 'Rate limit the public API per token',
    state: 'merged',
    checks: 'passing',
    branch: 'rate-limit-per-token',
    size: [268, 15, 9],
    author: 'acme-builder',
    body: 'A token bucket per API token, 600 requests a minute.',
    approvedBy: 'api-reviewer',
  },
  changelog: {
    repo: 'webapp',
    number: 409,
    title: 'Changelog for 2026.11.3',
    state: 'merged',
    checks: 'passing',
    branch: 'changelog-2026-11-3',
    size: [23, 0, 1],
    author: 'platform-lead',
    body: 'Release notes for 2026.11.3.',
    updated: 20,
  },
  ipRateLimit: {
    repo: 'api',
    number: 83,
    title: 'Rate limit the public API per IP address',
    state: 'closed',
    checks: 'none',
    branch: 'rate-limit-per-client-ip-address',
    base: 'release/2026.11-api-hardening',
    size: [96, 41, 4],
    author: 'acme-builder',
    body: 'Superseded by the limit per token.',
  },
  webhookRetries: {
    repo: 'webapp',
    number: 421,
    title: 'Retry failed webhook deliveries with backoff',
    state: 'open',
    checks: 'passing',
    branch: 'webhook-retries',
    size: [151, 22, 5],
    author: 'acme-builder',
    body: 'Retries a failed delivery five times with exponential backoff and logs each attempt.',
    labels: ['backend'],
  },
  // Three more, so that a thread can link eleven, as a long program does.
  auditLog: {
    repo: 'api',
    number: 91,
    title: 'Write an audit log entry for each admin action',
    state: 'open',
    checks: 'passing',
    branch: 'admin-audit-log',
    size: [204, 12, 8],
    author: 'acme-builder',
    body: 'Each admin action writes who, what and when to the audit log table.',
    updated: 300,
  },
  avatarCache: {
    repo: 'webapp',
    number: 425,
    title: 'Cache avatars in the service worker',
    state: 'open',
    checks: 'running',
    branch: 'avatar-cache',
    size: [58, 6, 2],
    author: 'acme-builder',
    body: 'Avatars load from the cache first and refresh in the background.',
  },
  exportCsv: {
    repo: 'api',
    number: 94,
    title: 'Export a workspace as CSV',
    state: 'draft',
    checks: 'none',
    branch: 'export-csv',
    size: [133, 0, 4],
    author: 'acme-builder',
    body: 'A first export of the messages as CSV, behind a flag.',
    updated: 10,
  },
} satisfies Record<string, Pull>;
const ALL_PULLS: Pull[] = Object.values(PULLS);
/** `ALL_PULLS` as the details list them: open, draft, closed, merged, each newest activity first. */
const MENU_ORDER: Pull[] = [
  PULLS.sessionStore,
  PULLS.tokenEndpoint,
  PULLS.checkoutClock,
  PULLS.webhookRetries,
  PULLS.avatarCache,
  PULLS.auditLog,
  PULLS.exportCsv,
  PULLS.darkMode,
  PULLS.ipRateLimit,
  PULLS.changelog,
  PULLS.rateLimit,
];

const ACTIVE_MENU_ORDER = MENU_ORDER.filter(
  (pull) => pull.state === 'open' || pull.state === 'draft'
);
const CLOSED_COUNT = MENU_ORDER.filter((pull) => pull.state === 'closed').length;
const MERGED_COUNT = MENU_ORDER.length - ACTIVE_MENU_ORDER.length - CLOSED_COUNT;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
// The last activity, from one moment, so that answers sent apart tie and keep their link order.
const STARTED = Date.now();
const COMMENT_AVATAR = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#6351a5"/><circle cx="8" cy="6" r="2.5" fill="white"/><circle cx="8" cy="15" r="5" fill="white"/></svg>'
)}`;
const headSha = (pull: Pull) =>
  `${pull.repo === 'api' ? 'a' : 'b'}${String(pull.number).padStart(39, '0')}`;
// The head after an update of the branch, which the checks and the comparison know as well.
const updatedSha = (pull: Pull) => `c${headSha(pull).slice(1)}`;
const hasHead = (pull: Pull, sha: string) => sha === headSha(pull) || sha === updatedSha(pull);
const repositoryId = (pull: Pull) => `R_${pull.repo}`;
const pullId = (pull: Pull) => `PR_${pull.repo}_${pull.number}`;
const pullPath = (pull: Pull) => `/repos/acme/${pull.repo}/pulls/${pull.number}`;
const gitHubUser = (login: string) => ({
  login,
  avatar_url: null,
  html_url: `https://github.com/${login}`,
  type: 'User',
});

const apiPull = (pull: Pull, head: string = headSha(pull)) => {
  const repo = { full_name: `acme/${pull.repo}`, node_id: repositoryId(pull) };
  const done = pull.state === 'merged' || pull.state === 'closed';
  return {
    node_id: pullId(pull),
    number: pull.number,
    title: pull.title,
    state: done ? 'closed' : 'open',
    draft: pull.state === 'draft',
    body: pull.body,
    user: gitHubUser(pull.author),
    labels: (pull.labels ?? []).map((name) => ({ name, color: '0e8a16' })),
    requested_reviewers: (pull.reviewers ?? []).map(gitHubUser),
    requested_teams: [],
    mergeable: done ? null : true,
    // A required check that runs or fails keeps GitHub from merging at once.
    mergeable_state: done
      ? null
      : pull.checks === 'running' || pull.checks === 'failing'
        ? 'blocked'
        : 'clean',
    auto_merge: null,
    head: { sha: head, ref: pull.branch, repo },
    base: { ref: pull.base ?? 'main', repo },
    merged_at: pull.state === 'merged' ? ago(95) : null,
    closed_at: done ? ago(95) : null,
    comments: pull.comment ? 1 : 0,
    review_comments: 0,
    commits: 3,
    created_at: ago(26 * 60),
    updated_at: new Date(STARTED - (pull.updated ?? 42) * 60_000).toISOString(),
    additions: pull.size[0],
    deletions: pull.size[1],
    changed_files: pull.size[2],
    html_url: `https://github.com/acme/${pull.repo}/pull/${pull.number}`,
  };
};

const checkRun = (pull: Pull, name: string, conclusion: 'success' | 'failure' | null) => ({
  name,
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
  started_at: ago(30),
  completed_at: conclusion === null ? null : ago(24),
  html_url: `https://github.com/acme/${pull.repo}/actions/runs/${pull.number}01`,
  output: { title: null },
});

const CHECK_RUNS: Record<Checks, [string, 'success' | 'failure' | null][]> = {
  running: [
    ['build', 'success'],
    ['unit tests', 'success'],
    ['e2e', null],
  ],
  passing: [
    ['build', 'success'],
    ['unit tests', 'success'],
    ['e2e', 'success'],
  ],
  failing: [
    ['build', 'success'],
    ['e2e (chromium)', 'failure'],
    ['e2e (safari)', 'failure'],
  ],
  none: [],
};

/**
 * GitHub's answer to a GET of `pathname`, or undefined for a path these pull requests lack; the
 * pull requests in `moved` (by path) have been merged, closed or reopened in the page since it
 * loaded, those in `behind` (by path) are that many commits behind their base, and those in
 * `heads` (by path) have that head since their branch was updated.
 */
const gitHubAnswer = (
  pathname: string,
  moved: ReadonlyMap<string, Pull['state']>,
  behind: Readonly<Record<string, number>>,
  heads: ReadonlyMap<string, string>
): unknown => {
  const [, repo, kind, id, part] =
    /^\/repos\/acme\/([^/]+)\/([a-z]+)\/([^/]+)(?:\/([a-z-]+))?$/.exec(pathname) ?? [];
  if (kind === 'compare') {
    const pull = ALL_PULLS.find(
      (candidate) => candidate.repo === repo && hasHead(candidate, id.split('...')[1] ?? '')
    );
    const by = pull ? (behind[pullPath(pull)] ?? 0) : 0;
    return { behind_by: by, ahead_by: 3 };
  }
  if (kind === 'commits') {
    const pull = ALL_PULLS.find((candidate) => candidate.repo === repo && hasHead(candidate, id));
    if (!pull) return undefined;
    const runs = CHECK_RUNS[pull.checks].map(([name, conclusion]) =>
      checkRun(pull, name, conclusion)
    );
    if (part === 'check-runs') return { total_count: runs.length, check_runs: runs };
    if (part === 'status') return { state: 'pending', total_count: 0, statuses: [] };
    return undefined;
  }
  const pull = ALL_PULLS.find(
    (candidate) => candidate.repo === repo && String(candidate.number) === id
  );
  if (!pull) return undefined;
  if (kind === 'pulls' && part === undefined) {
    const state = moved.get(pathname);
    return apiPull(state ? { ...pull, state } : pull, heads.get(pathname));
  }
  if (kind === 'pulls' && part === 'reviews') {
    return pull.approvedBy
      ? [
          {
            id: pull.number * 10,
            state: 'APPROVED',
            user: gitHubUser(pull.approvedBy),
            body: '',
            commit_id: headSha(pull),
            submitted_at: ago(50),
            html_url: `https://github.com/acme/${pull.repo}/pull/${pull.number}#review`,
          },
        ]
      : [];
  }
  if (kind === 'issues' && part === 'comments') {
    return pull.comment
      ? [
          {
            id: pull.number * 100,
            user: { ...gitHubUser(pull.comment.author), avatar_url: COMMENT_AVATAR },
            body: pull.comment.body,
            created_at: ago(60),
            html_url: `https://github.com/acme/${pull.repo}/pull/${pull.number}#comment`,
          },
        ]
      : [];
  }
  if (kind === 'pulls' && ['comments', 'files', 'commits'].includes(part ?? '')) return [];
  return undefined;
};

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'accept, authorization, content-type, x-github-api-version',
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE',
};

// The repository's settings as GraphQL gives them: the lead may write, with every merge method.
const REPOSITORY = {
  viewerPermission: 'WRITE',
  mergeCommitAllowed: true,
  squashMergeAllowed: true,
  rebaseMergeAllowed: true,
  autoMergeAllowed: true,
  defaultBranchRef: { name: 'main' },
};

type Write = { method: string; pathname: string; body: unknown };
type Answer = { status: number; json: unknown };

// The room's MindRoom server, which the page reaches at `mindroom.computers.apiUrl`.
const MINDROOM = 'http://127.0.0.1:29597';
// The GitHub account the lead connected in MindRoom.
const CONNECTED_LOGIN = 'platform-lead';

/**
 * Answers the routes of the room's MindRoom server at `origin` that the page uses with the lead
 * connected to GitHub there: the sign-in (`POST /api/client-sessions`), the connection's status
 * and GitHub's requests, which `answer` answers as GitHub, as MindRoom passes them on.
 */
const stubMindroom = async (
  page: Page,
  origin: string,
  answer: (method: string, pathname: string, body: unknown) => Answer
) => {
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const { pathname } = new URL(request.url());
    if (pathname === '/api/client-sessions' && request.method() === 'POST') {
      const expires = Math.floor(Date.now() / 1000) + 3600;
      await route.fulfill({
        headers: CORS,
        json: { session_token: 'mindroom-session', expires_at: expires },
      });
    } else if (pathname === '/api/github/status') {
      await route.fulfill({ headers: CORS, json: { connected: true, login: CONNECTED_LOGIN } });
    } else if (pathname === '/api/github/request') {
      const sent = request.postDataJSON() as { method: string; path: string; body?: unknown };
      const github = new URL(`https://api.github.com${sent.path}`);
      const { status, json } = answer(sent.method, github.pathname, sent.body ?? null);
      await route.fulfill({ headers: CORS, json: { status, body: json, headers: {} } });
    } else {
      await route.fulfill({ status: 404, headers: CORS, json: { error: 'not_found' } });
    }
  });
};

/**
 * Answers GitHub's API in the page; the returned list collects the paths it had no answer for.
 * It answers the repository's GraphQL query, GraphQL's read of where a branch points (at its
 * pull request's head, until the branch is deleted, with that pull request's state) and the
 * writes, which `writes` collects: a merge, after which the pull request reads as merged; a
 * close or a reopen, after which it reads so; GraphQL's update of a branch, whose answer names
 * the pull request's new head, behind no more; and GraphQL's deletion of a branch, after which
 * it is gone. A write in `refuse` (by method and path) GitHub refuses with 405 and its message;
 * a pull request in `behind` (by path) starts that many commits behind its base. With
 * `lateUpdate` GitHub makes an update of a branch after it answers: its answer names the old
 * head, the first read of the pull request after it still has that head, and the next one has
 * the new head.
 */
const stubGitHub = async (
  page: Page,
  writes: Write[] = [],
  {
    refuse = {},
    behind = {},
    lateUpdate = false,
    mindroom,
  }: {
    refuse?: Record<string, string>;
    behind?: Record<string, number>;
    lateUpdate?: boolean;
    mindroom?: string;
  } = {}
): Promise<string[]> => {
  const unanswered: string[] = [];
  const moved = new Map<string, Pull['state']>();
  const behindNow = { ...behind };
  // The branches deleted in the page, as `refs/heads/<name>` after the repository's id.
  const deleted = new Set<string>();
  // The heads of the branches updated in the page, by the pull request's path, and the updates
  // GitHub has taken but not made yet, with the reads that still show the old head.
  const heads = new Map<string, string>();
  const updating = new Map<string, { reads: number; sha: string }>();
  // GitHub's answer to `method` on `pathname`, with the request's `body`.
  const answer = (method: string, pathname: string, body: unknown): Answer => {
    if (method !== 'GET') {
      const query = (body as { query?: unknown } | null)?.query;
      if (
        pathname === '/graphql' &&
        typeof query === 'string' &&
        query.includes('viewerPermission')
      ) {
        return { status: 200, json: { data: { repository: REPOSITORY } } };
      }
      const graphql = pathname === '/graphql' && typeof query === 'string' ? query : '';
      const variables = (body as { variables?: Record<string, unknown> } | null)?.variables ?? {};
      if (graphql.includes('ref(qualifiedName')) {
        const branch = ALL_PULLS.find(
          (candidate) =>
            repositoryId(candidate) === variables.repositoryId &&
            `refs/heads/${candidate.branch}` === variables.ref
        );
        const gone =
          !branch || deleted.has(`${String(variables.repositoryId)} ${String(variables.ref)}`);
        const ref = gone
          ? null
          : { target: { oid: heads.get(pullPath(branch)) ?? headSha(branch) } };
        // With the state of the pull request it asks about, as GitHub has it now.
        const asked = ALL_PULLS.find(
          (candidate) => candidate.repo === variables.repo && candidate.number === variables.number
        );
        const now = asked ? (moved.get(pullPath(asked)) ?? asked.state) : undefined;
        const state = now === 'merged' ? 'MERGED' : now === 'closed' ? 'CLOSED' : 'OPEN';
        const repository = { pullRequest: asked ? { state } : null };
        return { status: 200, json: { data: { node: { ref }, repository } } };
      }
      if (graphql.includes('updateRefs')) {
        writes.push({ method, pathname, body });
        const { repositoryId: repository, refUpdates } = variables.input as {
          repositoryId: string;
          refUpdates: { name: string }[];
        };
        refUpdates.forEach(({ name }) => deleted.add(`${repository} ${name}`));
        return { status: 200, json: { data: { updateRefs: { clientMutationId: null } } } };
      }
      if (graphql.includes('updatePullRequestBranch')) {
        writes.push({ method, pathname, body });
        const branch = ALL_PULLS.find((candidate) => pullId(candidate) === variables.pullRequestId);
        // The head GitHub's answer names: the one it was sent while the update is still to come.
        let headRefOid = String(variables.expectedHeadOid);
        if (branch && lateUpdate) {
          updating.set(pullPath(branch), { reads: 1, sha: updatedSha(branch) });
        } else if (branch) {
          headRefOid = updatedSha(branch);
          heads.set(pullPath(branch), headRefOid);
          delete behindNow[pullPath(branch)];
        }
        return {
          status: 200,
          json: { data: { updatePullRequestBranch: { pullRequest: { headRefOid } } } },
        };
      }
      const write = `${method} ${pathname}`;
      const [, pull, part] =
        /^(\/repos\/acme\/[^/]+\/pulls\/\d+)(?:\/(merge))?$/.exec(pathname) ?? [];
      const known = (method === 'PUT' && pull && part) || (method === 'PATCH' && pull && !part);
      if (known) {
        writes.push({ method, pathname, body });
        if (write in refuse) return { status: 405, json: { message: refuse[write] } };
        if (part === 'merge') moved.set(pull!, 'merged');
        if (method === 'PATCH') {
          const { state } = body as { state: 'open' | 'closed' };
          moved.set(pull!, state);
        }
        // What GitHub answers; the panel reads only the status.
        return { status: 200, json: part === 'merge' ? { merged: true, message: 'Merged' } : body };
      }
      unanswered.push(write);
      return { status: 404, json: { message: 'Not Found' } };
    }
    const update = updating.get(pathname);
    if (update && update.reads > 0) {
      update.reads -= 1;
    } else if (update) {
      updating.delete(pathname);
      heads.set(pathname, update.sha);
      delete behindNow[pathname];
    }
    const read = gitHubAnswer(pathname, moved, behindNow, heads);
    if (read === undefined) unanswered.push(pathname);
    return read === undefined
      ? { status: 404, json: { message: 'Not Found' } }
      : { status: 200, json: read };
  };
  await page.route('https://api.github.com/**', async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const { pathname } = new URL(request.url());
    const body: unknown = method === 'GET' ? undefined : request.postDataJSON();
    await route.fulfill({ headers: CORS, ...answer(method, pathname, body) });
  });
  if (mindroom) await stubMindroom(page, mindroom, answer);
  return unanswered;
};

// The room: a team lead, an agent, and threads about their work.

type Thread = {
  topic: string;
  /** The thread's messages after its root, from the lead (`lead`) or the agent (`agent`). */
  replies: ['lead' | 'agent', string][];
  pulls: Pull[];
};

const THREADS = {
  // First, so its card is the oldest and leaves the others where they were: a long program with
  // every pull request linked, for the open thread's pull requests menu.
  program: {
    topic: 'Platform hardening program',
    replies: [
      ['agent', 'Eleven pull requests so far, across the webapp and the API.'],
      ['lead', 'Keep them in one thread so I can review them in order.'],
    ],
    // The oldest link is merged, but the card shows the open ones first.
    pulls: [PULLS.rateLimit, ...ALL_PULLS.filter((pull) => pull !== PULLS.rateLimit)],
  },
  search: {
    topic: 'Search is slow in large workspaces',
    replies: [
      ['agent', 'The query scans every message of the workspace; an index would avoid that.'],
      ['lead', 'Measure it on the staging copy before we add one.'],
    ],
    pulls: [],
  },
  webhooks: {
    topic: 'Webhook deliveries fail silently',
    replies: [
      ['agent', 'The worker drops a delivery after its first timeout. I will add retries.'],
      ['lead', 'Please log each failed attempt too, with the response status.'],
    ],
    pulls: [],
  },
  release: {
    topic: 'Release 2026.11.3',
    replies: [
      ['agent', 'Merged the rate limit per token and the changelog; closed the limit per IP.'],
      ['lead', 'Thanks. I will tag the release after lunch.'],
    ],
    // The closed pull request and the more recently updated merged one show on the card.
    pulls: [PULLS.rateLimit, PULLS.ipRateLimit, PULLS.changelog],
  },
  checkout: {
    topic: 'Checkout test fails on CI since Tuesday',
    replies: [
      ['agent', "The fix pins the payment mock's clock. Both e2e jobs still fail on it."],
      ['lead', 'Then it is the runner image again. Can you compare the two jobs?'],
    ],
    pulls: [PULLS.checkoutClock],
  },
  darkMode: {
    topic: 'Dark mode for the settings page',
    replies: [
      ['agent', 'The draft has the colour tokens; the toggle still needs tests.'],
      ['lead', 'Keep it a draft until design signs off on the contrast.'],
    ],
    pulls: [PULLS.darkMode],
  },
  sessions: {
    topic: 'Move session storage from Postgres to Redis',
    replies: [
      ['agent', 'One pull request for the session store and one for the token endpoint.'],
      ['lead', 'I will review the API side first.'],
      ['agent', 'The webapp checks are still running; the API ones passed.'],
    ],
    pulls: [PULLS.sessionStore, PULLS.tokenEndpoint],
  },
} satisfies Record<string, Thread>;

let lead: DisposableUser;
let agent: MatrixSession;
let roomId = '';
/** The root event ID of each thread. */
const roots = {} as Record<keyof typeof THREADS, string>;

const setDisplayName = (session: MatrixSession, displayname: string) =>
  matrixFetch(HOMESERVER, `/profile/${encodeURIComponent(session.userId)}/displayname`, {
    method: 'PUT',
    accessToken: session.accessToken,
    body: JSON.stringify({ displayname }),
  });

let linksWritten = 0;
/** Links (or with `{}` unlinks) `pull` to the thread of `root`, as the backend plugin does. */
const writeLink = (root: string, pull: Pull, content?: Record<string, unknown>) =>
  sendStateEvent(
    HOMESERVER,
    lead.accessToken,
    roomId,
    LINK_EVENT,
    JSON.stringify([root, `acme/${pull.repo}#${pull.number}`]),
    content ?? {
      url: `https://github.com/acme/${pull.repo}/pull/${pull.number}`,
      set_by: agent.userId,
      // A millisecond apart at least, so `set_at` orders the links as they were written.
      set_at: new Date(Date.now() + (linksWritten += 1)).toISOString(),
    }
  );

/** Gives the thread of `root` the worktree `content`, `{}` for none, as the backend plugin does. */
const writeWorktree = (root: string, content: Record<string, unknown>) =>
  sendStateEvent(HOMESERVER, lead.accessToken, roomId, WORKTREE_EVENT, root, content);

const requireHomeserver = async () => {
  if (await disposableHomeserverIsUp()) return;
  const message = `No homeserver at ${HOMESERVER}`;
  if (process.env.CI) throw new Error(message);
  test.skip(true, message);
};

test.beforeAll(async () => {
  await requireHomeserver();
  test.setTimeout(3 * 60_000);
  lead = await registerDisposableUser(`prchips_${RUN}`, PASSWORD);
  agent = await registerAgentAccount(HOMESERVER, 'builder');
  await setDisplayName(lead, 'Platform lead');
  await setDisplayName(agent, 'Builder');
  roomId = await createRoom(HOMESERVER, lead.accessToken, {
    name: 'Web platform',
    invite: [agent.userId],
  });
  await joinRoom(HOMESERVER, agent.accessToken, roomId);
  for (const [key, thread] of Object.entries(THREADS) as [keyof typeof THREADS, Thread][]) {
    const root = await sendRoomMessage(HOMESERVER, lead.accessToken, roomId, {
      msgtype: 'm.text',
      body: thread.topic,
    });
    roots[key] = root;
    for (const [who, body] of thread.replies) {
      await sendRoomMessage(HOMESERVER, (who === 'lead' ? lead : agent).accessToken, roomId, {
        msgtype: 'm.text',
        body,
        'm.relates_to': { rel_type: 'm.thread', event_id: root },
      });
    }
    for (const pull of thread.pulls) await writeLink(root, pull);
  }
});

test.beforeEach(requireHomeserver);

// The page.

/**
 * Collects the warnings the page prints when one of the SDK's emitters has more than ten listeners
 * for an event, as a room's state would with a listener for each of its cards.
 */
const listenerWarnings = (page: Page): string[] => {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('MaxListenersExceededWarning')) warnings.push(message.text());
  });
  return warnings;
};

const STATE_LABEL = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };
const STATE_TONE = {
  open: 'mrpr-tone-open',
  draft: 'mrpr-tone-draft',
  merged: 'mrpr-tone-merged',
  closed: 'mrpr-tone-closed',
};
const CHECKS_TONE = {
  running: 'mrpr-tone-warning',
  passing: 'mrpr-tone-success',
  failing: 'mrpr-tone-failure',
};

/** A chip's accessible name once GitHub sent its pull request: repository, number, state, title. */
const chipName = (pull: Pull) =>
  `Pull request acme/${pull.repo} #${pull.number}: ${STATE_LABEL[pull.state]}\n${pull.title}`;

const card = (page: Page, root: string) =>
  page.locator(`[data-compact-room-view] [data-thread-root-id="${root}"]`);
const cardChips = (page: Page, root: string, pull?: Pull) =>
  pull
    ? card(page, root).getByRole('img', {
        name: new RegExp(`^Pull request acme/${pull.repo} #${pull.number}(?::|$)`),
      })
    : card(page, root).locator('.mrpr-chip');
const cardMore = (page: Page, root: string) => card(page, root).locator('.mrpr-chip-more');
const panel = (page: Page) => page.getByRole('region', { name: 'Pull request', exact: true });
const banner = (page: Page) => page.locator('[data-thread-context-banner]');
/** The open thread's pull requests button, in its banner, and the menu it opens. */
const prButton = (page: Page) => banner(page).locator('.mrpr-thread-button');
const prMenu = (page: Page) => page.getByRole('menu', { name: /^(Pull requests?|Worktree)\b/ });
const prItems = (page: Page) =>
  prMenu(page).getByRole('menuitem').and(page.locator('.mrpr-thread-menu-item'));
/** Opens the menu of the open thread's pull requests and gives its items. */
const openPrMenu = async (page: Page) => {
  await prButton(page).click();
  await expect(prMenu(page)).toBeVisible();
  return prItems(page);
};
/** Expects `items` to name `pulls` in order, by their repository and number, as the details do. */
const expectItems = async (items: Locator, pulls: Pull[]) => {
  for (const [index, pull] of pulls.entries()) {
    await expect(items.nth(index).locator('.mrpr-truncate').first()).toHaveText(
      `${pull.repo} #${pull.number}`
    );
  }
};

/**
 * Expects `chips` to be the chips of `pulls`, in order, each with its repository's name, its
 * number, the state GitHub sent and, for an open pull request with checks, the checks' mark. A
 * chip asks GitHub once it has been on screen, so each is scrolled into view first.
 */
const expectChips = async (chips: Locator, pulls: Pull[]) => {
  await expect(chips).toHaveCount(pulls.length);
  for (const [index, pull] of pulls.entries()) {
    const chip = chips.nth(index);
    await chip.scrollIntoViewIfNeeded();
    await expect(chip).toHaveAttribute('aria-label', chipName(pull), { timeout: 30_000 });
    await expect(chip).toHaveText(`${pull.repo}#${pull.number}`);
    await expect(chip.locator(`svg.${STATE_TONE[pull.state]}`)).toHaveCount(1);
    const checks = chip.locator('svg.mrpr-chip-checks');
    if (pull.checks === 'none' || pull.state === 'merged' || pull.state === 'closed') {
      await expect(checks).toHaveCount(0);
    } else {
      await expect(checks).toHaveClass(new RegExp(CHECKS_TONE[pull.checks]), { timeout: 30_000 });
    }
  }
};

/**
 * Signs the lead in, with a GitHub token in the plugin's storage so that the chips ask for checks,
 * and opens the room, whose agent makes it open in the Compact view.
 */
const openRoom = async (page: Page) => {
  await loginWithPassword(page, { homeserver: HOMESERVER, ...lead });
  const tokenKey = `mindroom.plugin:${encodeURIComponent(lead.userId)}/pull-requests/githubToken`;
  await page.evaluate((key) => localStorage.setItem(key, 'ghp_e2e'), tokenKey);
  await page.goto(`/home/${encodeURIComponent(roomId)}`);
  await expect(card(page, roots.sessions)).toBeVisible({ timeout: 120_000 });
};

/** Saves a screenshot; `keepPointer` leaves the pointer where it is, as a hover card needs. */
const shot = async (page: Page, name: string, { keepPointer = false } = {}) => {
  const directory = process.env.MRPR_SHOTS;
  if (!directory) return;
  // A new session's "Catching up..." pill over the room goes with its next sync; no hover or
  // tooltip either, unless the shot is of one.
  await expect(page.getByText(/^Catching up/)).toHaveCount(0, { timeout: 60_000 });
  if (!keepPointer) await page.mouse.move(0, 0);
  await page.screenshot({ path: join(directory, `${name}.png`) });
};

test("each thread's card shows the chips of its pull requests", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  const warnings = listenerWarnings(page);
  await openRoom(page);

  await expectChips(cardChips(page, roots.sessions), THREADS.sessions.pulls);
  await expect(cardMore(page, roots.sessions)).toHaveCount(0);
  await expectChips(cardChips(page, roots.darkMode), THREADS.darkMode.pulls);
  await expectChips(cardChips(page, roots.checkout), THREADS.checkout.pulls);
  await expectChips(cardChips(page, roots.program), [PULLS.sessionStore, PULLS.tokenEndpoint]);
  // Three pull requests: the closed one, the more recently updated merged one, and the count.
  await expectChips(cardChips(page, roots.release), [PULLS.ipRateLimit, PULLS.changelog]);
  await expect(cardMore(page, roots.release)).toHaveText('+1');
  await expect(cardMore(page, roots.release)).toHaveAttribute('aria-label', '1 more pull request');
  // A thread without a link has no chips at all.
  await expect(card(page, roots.webhooks)).toBeVisible();
  await expect(card(page, roots.webhooks).locator('.mrpr-thread-card-chips')).toHaveCount(0);

  await shot(page, 'compact-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme-kind', 'dark');
  await shot(page, 'compact-dark');
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test("a chip on a card opens the thread and its pull request; the banner's menu switches between them @pr-panel-smoke", async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  const warnings = listenerWarnings(page);
  await openRoom(page);
  const [sessionStore, tokenEndpoint] = THREADS.sessions.pulls;
  await expectChips(cardChips(page, roots.sessions), [sessionStore, tokenEndpoint]);

  await cardChips(page, roots.sessions, PULLS.sessionStore).click();
  // The banner's title gives the pull requests button room, so it may show only its start.
  await expect(banner(page)).toContainText('Move session storage', { timeout: 30_000 });
  await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(sessionStore.title, {
    timeout: 30_000,
  });
  await expect(panel(page)).toBeVisible();
  const commentHead = panel(page)
    .locator('.mrpr-comment-card')
    .filter({ hasText: PULLS.sessionStore.comment.body })
    .locator('.mrpr-comment-head');
  await expect(commentHead.locator('img.mrpr-avatar')).toBeVisible();
  await expect
    .poll(() =>
      commentHead.evaluate((head) => {
        const centerY = (selector: string) => {
          const { top, bottom } = head.querySelector(selector)!.getBoundingClientRect();
          return (top + bottom) / 2;
        };
        return Math.abs(centerY('.mrpr-actor-login') - centerY('.mrpr-time-link'));
      })
    )
    .toBeLessThan(1);

  // In the thread's banner, one button whose menu lists its pull requests, the panel's current.
  await expect(prButton(page)).toHaveAttribute('aria-label', 'Pull requests (2): Open');
  await expect(prButton(page)).toHaveText('2');
  let items = await openPrMenu(page);
  await expect(items).toHaveCount(2);
  await expectItems(items, [sessionStore, tokenEndpoint]);
  await expect(items.nth(0)).toHaveAttribute('aria-current', 'true');
  await expect(items.nth(1)).not.toHaveAttribute('aria-current', 'true');

  await items.nth(1).click();
  await expect(prMenu(page)).toHaveCount(0);
  await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(tokenEndpoint.title);
  items = await openPrMenu(page);
  await expect(items.nth(0)).not.toHaveAttribute('aria-current', 'true');
  await expect(items.nth(1)).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Escape');
  await expect(prMenu(page)).toHaveCount(0);
  await expect(
    panel(page).getByRole('button', { name: 'Open checks: All checks have passed' })
  ).toBeVisible();
  await expect(panel(page).getByText(/^Loading/)).toHaveCount(0);
  await expect(page.getByText(THREADS.sessions.replies[2][1], { exact: true })).toBeVisible();
  await shot(page, 'thread-panel');
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test("the header's popovers hold still: the lines tooltip under the pointer, the checks list beside a spinner", async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  await openRoom(page);
  await cardChips(page, roots.sessions, PULLS.sessionStore).click();
  await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(PULLS.sessionStore.title, {
    timeout: 30_000,
  });

  // The lines tooltip lets the pointer through to the stat, so a move over it keeps it open.
  const stat = panel(page).getByRole('button', { name: /^Lines changed/ });
  const box = (await stat.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  const tooltip = page.getByRole('tooltip').filter({ has: page.locator('.mrpr-breakdown') });
  await expect(tooltip).toBeVisible();
  for (const dx of [-3, -1, 1, 3, 0]) {
    await page.mouse.move(x + dx, y);
    await page.waitForTimeout(50);
    expect(
      await page.evaluate(
        ([px, py]) => !!document.elementFromPoint(px, py)?.closest('.mrpr-stat-button'),
        [x + dx, y]
      )
    ).toBe(true);
    await expect(tooltip).toHaveCount(1, { timeout: 0 });
  }
  await stat.click();
  await page.waitForTimeout(100);
  expect(await tooltip.count()).toBe(1);
  await shot(page, 'lines-tooltip', { keepPointer: true });
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);

  // The running check's spinner turns inside its row, so the list never grows a scrollbar.
  await panel(page)
    .getByRole('button', { name: /^Open checks/ })
    .click();
  const list = page.locator('.mrpr-checks');
  await expect(list.locator('.mrpr-spin')).toHaveCount(1);
  // Over one whole turn (1 s), and with the spinner seen turning, so the check can't pass idle.
  const { over, angles } = await list.evaluate(
    (element) =>
      new Promise<{ over: number; angles: number }>((resolve) => {
        // The icon or its drawing, whichever turns.
        const icon = element.querySelector('.mrpr-spin')!;
        const parts = [icon, ...icon.children];
        const seen = new Set<string>();
        let over = 0;
        const start = performance.now();
        const tick = () => {
          if (element.scrollHeight > element.clientHeight) over += 1;
          seen.add(parts.map((part) => getComputedStyle(part).transform).join());
          if (performance.now() - start < 1_100) requestAnimationFrame(tick);
          else resolve({ over, angles: seen.size });
        };
        requestAnimationFrame(tick);
      })
  );
  expect(angles).toBeGreaterThan(10);
  expect(over).toBe(0);
  expect(unanswered).toEqual([]);
});

const linesStat = (page: Page) => panel(page).getByRole('button', { name: /^Lines changed/ });
// Both the old dialog and the tooltip render this surface, so the regression catches either
// unmounting or moving out of the viewport without depending on the role being fixed.
const linesSurface = '.mrpr-popover-fit';

const openLinesPanel = async (page: Page, input: 'tap' | 'click') => {
  await openRoom(page);
  await cardChips(page, roots.sessions, PULLS.sessionStore)[input]();
  const title = panel(page).locator('.mrpr-panel-title');
  await expect(title).toHaveText(PULLS.sessionStore.title, { timeout: 30_000 });
  return title;
};

/** Samples the actual popup from contact, even if Playwright waits before making that contact. */
const sampleLinesPress = (stat: Locator) =>
  stat.evaluateHandle((button, selector) => {
    const done = new Promise<{ visible: number; missingAfterOpen: number } | null>((resolve) => {
      const onContact = () => {
        clearTimeout(contactTimeout);
        const until = performance.now() + 1_500;
        const frames = { visible: 0, missingAfterOpen: 0 };
        const sample = () => {
          const rect = document.querySelector(selector)?.getBoundingClientRect();
          if (
            rect &&
            rect.width > 0 &&
            rect.height > 0 &&
            rect.left >= 0 &&
            rect.top >= 0 &&
            rect.right <= innerWidth &&
            rect.bottom <= innerHeight
          ) {
            frames.visible += 1;
          } else if (frames.visible) {
            frames.missingAfterOpen += 1;
          }
          if (performance.now() < until) requestAnimationFrame(sample);
          else resolve(frames);
        };
        requestAnimationFrame(sample);
      };
      const contactTimeout = window.setTimeout(() => {
        button.removeEventListener('pointerdown', onContact);
        resolve(null);
      }, 5_000);
      button.addEventListener('pointerdown', onContact, { once: true });
    });
    return { done };
  }, linesSurface);

const holdLinesStat = async (page: Page, stat: Locator) => {
  await stat.tap({ trial: true });
  const box = (await stat.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    // A short hold leaves enough time to see what pointerenter did before the finger lifts.
    await page.waitForTimeout(100);
    const openBeforeLift = await page.locator(linesSurface).count();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    return openBeforeLift;
  } finally {
    await cdp.detach();
  }
};

test('lines tooltip closes on Escape without sending focus to the composer', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  await openLinesPanel(page, 'click');
  const stat = linesStat(page);
  const surface = page.locator(linesSurface);
  await stat.focus();
  await expect(surface).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(surface).toHaveCount(0);
  await expect(stat).toBeFocused();

  // A hover has no focus to lose; Escape still closes it.
  await panel(page).getByRole('tab', { name: 'Summary' }).focus();
  await stat.hover();
  await expect(stat).not.toBeFocused();
  await expect(surface).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(surface).toHaveCount(0);
  expect(unanswered).toEqual([]);
});

test.describe('phone lines tooltip', () => {
  test.use(PHONE_CONTEXT);

  for (const press of ['tap', 'hold'] as const) {
    for (const delay of [0, 800]) {
      test(`stays open after a ${press} with a ${delay} ms files response`, async ({
        page,
        browserName,
      }) => {
        test.skip(
          press === 'hold' && browserName !== 'chromium',
          'A separated touch start and end use CDP'
        );
        test.setTimeout(4 * 60_000);
        const unanswered = await stubGitHub(page);
        const pull = PULLS.sessionStore;
        let requests = 0;
        await page.route(
          (url) => url.hostname === 'api.github.com' && url.pathname === `${pullPath(pull)}/files`,
          async (route) => {
            if (route.request().method() === 'OPTIONS') return route.fallback();
            requests += 1;
            if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
            await route.fulfill({
              headers: CORS,
              json: [
                { filename: 'src/store.ts', status: 'modified', additions: 150, deletions: 30 },
                { filename: 'src/store.test.ts', status: 'added', additions: 26, deletions: 0 },
                { filename: 'README.md', status: 'modified', additions: 8, deletions: 7 },
              ],
            });
          }
        );
        await openLinesPanel(page, 'tap');
        const stat = linesStat(page);
        const surface = page.locator(linesSurface);
        expect(requests).toBe(0);
        await expect(surface).toHaveCount(0);
        const sampler = await sampleLinesPress(stat);
        const openBeforeLift = press === 'hold' ? await holdLinesStat(page, stat) : 0;
        if (press === 'tap') await stat.tap();
        const frames = await sampler.evaluate(async ({ done }) => {
          const frames = await done;
          if (!frames) throw new Error('no pointerdown on stat');
          return frames;
        });
        await sampler.dispose();
        const { visible, missingAfterOpen } = frames;
        expect(openBeforeLift, 'a held finger must not open the tooltip before the tap').toBe(0);
        expect(visible).toBeGreaterThan(1);
        expect(missingAfterOpen, 'frames missing after opening').toBe(0);
        await expect(surface).toContainText('Total');
        await shot(page, `after-${browserName}-${press}-${delay}`, { keepPointer: true });
        expect(requests).toBe(1);
        expect(unanswered).toEqual([]);
      });
    }
  }

  for (const dismiss of ['tap outside', 'second tap'] as const) {
    test(`closes on a ${dismiss}`, async ({ page, browserName }) => {
      test.setTimeout(4 * 60_000);
      const unanswered = await stubGitHub(page);
      const title = await openLinesPanel(page, 'tap');
      const stat = linesStat(page);
      const surface = page.locator(linesSurface);
      await stat.tap();
      await expect(surface).toContainText('Total');
      await (dismiss === 'tap outside' ? title : stat).tap();
      await expect(surface).toHaveCount(0);
      if (dismiss === 'tap outside') {
        await expect(title).toBeVisible();
        await shot(page, `after-${browserName}-tap-outside`, { keepPointer: true });
      }
      expect(unanswered).toEqual([]);
    });
  }
});

test('the Code tab hydrates a partial diff on expand and upgrades docstring highlighting', async ({
  page,
}) => {
  test.setTimeout(3 * 60_000);
  const unanswered = await stubGitHub(page);
  const pull = THREADS.sessions.pulls[0]!;
  const api = `https://api.github.com/repos/acme/${pull.repo}`;
  const blob = 'b'.repeat(40);
  await page.route(`https://api.github.com${pullPath(pull)}/files?**`, (route) =>
    route.fulfill({
      headers: CORS,
      json: [
        {
          filename: greenhousePath,
          contents_url: `${api}/contents/${greenhousePath}?ref=${headSha(pull)}`,
          sha: blob,
          status: 'modified',
          additions: 2,
          deletions: 2,
          patch: greenhousePatch,
        },
      ],
    })
  );
  let blobRequests = 0;
  await page.route(`${api}/git/blobs/${blob}`, async (route) => {
    blobRequests += 1;
    await route.fulfill({ headers: CORS, body: greenhouseAfter });
  });
  await openRoom(page);
  await cardChips(page, roots.sessions, PULLS.sessionStore).click();
  const code = panel(page);
  await code.getByRole('tab', { name: 'Code' }).click();
  const lines = code.locator('[data-line]');
  const literal = lines.getByText('"fern"', { exact: true }).first();
  const prose = 'if a leaf is dry, move its pot.';
  const docLine = lines.filter({ hasText: prose }).first();
  const color = (token: Locator) => token.evaluate((element) => getComputedStyle(element).color);
  await expect(docLine.getByText('if', { exact: true })).toBeVisible({ timeout: 30_000 });
  const stringColor = await color(literal);
  const separator = code
    .locator('[data-separator]')
    .filter({ hasText: '6 unmodified lines' })
    .first();
  const expand = separator.locator('[data-expand-button]').first();
  await expect(expand).toBeVisible();
  expect(blobRequests).toBe(0);
  await shot(page, 'after');
  await expand.click();
  await expect(lines.filter({ hasText: 'Guide to the greenhouse.' }).first()).toBeVisible();
  await expect(docLine.getByText(prose, { exact: true })).toHaveCSS('color', stringColor);
  const keyword = lines
    .filter({ hasText: 'return COUNT + 2' })
    .getByText('return', { exact: true });
  await expect(keyword).not.toHaveCSS('color', stringColor);
  expect(blobRequests).toBe(1);
  await shot(page, 'expanded');
  const expandedNumber = code
    .locator('[data-column-number][data-line-type="context-expanded"]')
    .first();
  await expandedNumber.hover();
  await expect(expandedNumber.locator('[data-utility-button]')).toBeHidden();
  await expandedNumber.click();
  await code.getByRole('button', { name: `Add note for ${greenhousePath}` }).click();
  await expect(code.getByRole('textbox', { name: 'Start line' })).not.toHaveValue(
    (await expandedNumber.getAttribute('data-column-number'))!
  );
  await code.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(unanswered).toEqual([]);
});

// One changed file, so that the Code tab has a diff and a file tree.
const ZOOM_FILE = {
  filename: 'src/session/store.ts',
  status: 'modified',
  additions: 2,
  deletions: 1,
  patch:
    "@@ -1,2 +1,3 @@\n import { Redis } from 'ioredis';\n-export const store = new Map();\n+export const store = new Redis();\n+export const ttl = 3600;",
};

/** The font size of `locator`'s element, in px. A redraw can detach it before its style is read. */
const fontSize = async (locator: Locator) => {
  let size = NaN;
  await expect(async () => {
    size = await locator.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(size).not.toBeNaN();
  }).toPass({ timeout: 30_000 });
  return size;
};
/** The height of `locator`'s element, in px to a hundredth. */
const height = (locator: Locator) =>
  locator.evaluate((element) => Math.round(element.getBoundingClientRect().height * 100) / 100);

test('Icicle Net keeps the footer and chart steady on long filename hover', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const unanswered = await stubGitHub(page);
  const pull = PULLS.sessionStore;
  const filename = `src/session/${'reconcile-stale-session-'.repeat(8)}worker.ts`;
  const lines = [
    '+export const retryDelaysMs = [',
    ...Array.from({ length: 100 }, (_, index) => `+  ${(index + 1) * 100},`),
    '+];',
  ];
  const patch = [`@@ -0,0 +1,${lines.length} @@`, ...lines].join('\n');
  await page.route(
    (url) => url.hostname === 'api.github.com' && url.pathname === `${pullPath(pull)}/files`,
    (route) =>
      route.fulfill({
        headers: CORS,
        json: [{ filename, status: 'added', additions: lines.length, deletions: 0, patch }],
      })
  );
  await openRoom(page);
  await cardChips(page, roots.sessions, pull).click();
  const pr = panel(page);
  await pr.getByRole('tab', { name: 'Code' }).click();
  await pr.getByRole('button', { name: 'Line distribution' }).click();
  const distribution = pr.getByRole('region', { name: 'Line distribution' });
  await distribution.getByRole('button', { name: 'Icicle', exact: true }).click();
  await distribution.getByRole('button', { name: 'Net', exact: true }).click();

  const chart = distribution.getByRole('group', { name: 'Line distribution' });
  const file = chart.getByRole('button', { name: filename });
  const footer = distribution.locator('.mrpr-dist-foot');
  const legend = footer.getByText('+ grows', { exact: true });
  const path = footer.getByText(filename, { exact: true });
  const tooltip = page.getByRole('tooltip').filter({ hasText: filename });
  await page.mouse.move(0, 0);
  await file.scrollIntoViewIfNeeded();
  await expect(legend).toBeVisible();
  const footerHeight = await height(footer);
  const chartBox = await chart.boundingBox();

  await file.hover();
  await expect(path).toBeVisible();
  await expect(tooltip).toHaveCount(0);
  expect(await height(footer), 'footer height').toBe(footerHeight);
  expect(await chart.boundingBox(), 'chart bounds').toEqual(chartBox);

  await page.mouse.move(0, 0);
  await expect(legend).toBeVisible();
  expect(await height(footer), 'footer height after leaving').toBe(footerHeight);
  expect(await chart.boundingBox(), 'chart bounds after leaving').toEqual(chartBox);

  const folder = chart.getByRole('button', { name: /^src\/session\/:/ });
  await folder.focus();
  await file.scrollIntoViewIfNeeded();
  const chartBeforeTab = await chart.boundingBox();
  const footerBeforeTab = await footer.boundingBox();
  await page.keyboard.press('Tab');
  await expect(file).toBeFocused();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(filename);
  expect(
    await tooltip.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight
    )
  ).toBe(true);
  const tile = (await file.boundingBox())!;
  const tip = (await tooltip.boundingBox())!;
  expect(tip.y + tip.height < tile.y || tile.y + tile.height < tip.y).toBe(true);
  expect(await chart.boundingBox(), 'chart bounds after Tab').toEqual(chartBeforeTab);
  expect(await footer.boundingBox(), 'footer bounds after Tab').toEqual(footerBeforeTab);

  const diffs = pr.locator('.mrpr-diff-view');
  const top = await diffs.evaluate((el) => el.scrollTop);
  await diffs.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
  await expect(file).not.toBeInViewport();
  await expect(file).toBeFocused();
  await expect(tooltip).toBeHidden();

  await diffs.evaluate((el, top) => el.scrollTo({ top, behavior: 'instant' }), top);
  await expect(file).toBeInViewport();
  await expect(tooltip).toBeVisible();
  await file.blur();
  await expect(tooltip).toHaveCount(0);
  expect(unanswered).toEqual([]);
});

test("Page Zoom scales the panel's text, its diffs and its file tree", async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const unanswered = await stubGitHub(page);
  const [pull] = THREADS.sessions.pulls;
  await page.route(
    (url) => url.hostname === 'api.github.com' && url.pathname === `${pullPath(pull!)}/files`,
    (route) => route.fulfill({ headers: CORS, json: [ZOOM_FILE] })
  );
  await openRoom(page);
  /** The sizes at `pageZoom` percent, which the app sets as the root's font size. */
  const sizes = async (pageZoom: number) => {
    await page.evaluate((zoom) => {
      const settings = JSON.parse(localStorage.getItem('settings') ?? '{}') as object;
      localStorage.setItem('settings', JSON.stringify({ ...settings, pageZoom: zoom }));
    }, pageZoom);
    await page.goto(`/home/${encodeURIComponent(roomId)}`);
    await expect(page.locator('html')).toHaveCSS('font-size', `${(16 * pageZoom) / 100}px`);
    const cardChip = cardChips(page, roots.sessions, PULLS.sessionStore);
    await expect(cardChip).toBeVisible({ timeout: 120_000 });
    const chip = await fontSize(cardChip);
    await cardChip.click();
    const title = panel(page).locator('.mrpr-panel-title');
    await expect(title).toHaveText(pull!.title, { timeout: 30_000 });
    const label = panel(page).locator('.mrpr-label').filter({ hasText: 'backend' });
    await expect(label).toBeVisible({ timeout: 30_000 });
    await shot(page, `zoom-${pageZoom}-summary`);
    const text = {
      cardChip: chip,
      title: await fontSize(title),
      label: await fontSize(label),
    };
    await panel(page).getByRole('tab', { name: 'Code' }).click();
    // Pierre draws the diff and the tree in open shadow roots, which locators enter.
    const line = panel(page).locator('[data-line]').filter({ hasText: 'ttl = 3600' }).first();
    await expect(line).toBeVisible({ timeout: 30_000 });
    // The narrow panel starts with the stacked tree visible and folders collapsed; expand it to measure its rows.
    await panel(page).getByRole('treeitem', { name: 'src / session' }).click();
    const row = panel(page).getByRole('treeitem', { name: 'store.ts' });
    await expect(row).toBeVisible();
    await shot(page, `zoom-${pageZoom}-code`);
    // Pierre may recycle the line after the tree opens; sample both styles on one attached row.
    let diffText = { line: NaN, lineHeight: NaN };
    await expect
      .poll(async () => {
        diffText = await line.evaluate((element) => {
          const { fontSize, lineHeight } = getComputedStyle(element);
          return { line: parseFloat(fontSize), lineHeight: parseFloat(lineHeight) };
        });
        return Object.values(diffText).every(Number.isFinite);
      })
      .toBe(true);
    return {
      ...text,
      ...diffText,
      row: await fontSize(row),
      rowHeight: await height(row),
    };
  };
  const normal = await sizes(100);
  // At 100 % the sizes are those the plugin had in px.
  expect(normal).toEqual({
    cardChip: 10.4,
    title: 16,
    label: 11,
    line: 13,
    lineHeight: 20,
    row: 12,
    rowHeight: 24,
  });
  const zoomed = await sizes(150);
  const scaled = Object.fromEntries(
    Object.entries(normal).map(([name, value]) => [name, Math.round(value * 150) / 100])
  );
  expect(zoomed).toEqual(scaled);
  expect(unanswered).toEqual([]);
});

// Enough files that the tree scrolls far past the rows it draws first, in two folders.
const TREE_FILES = [
  {
    filename: 'docs/sessions.md',
    status: 'added',
    additions: 1,
    deletions: 0,
    patch: '@@ -0,0 +1 @@\n+# Sessions',
  },
  ...Array.from({ length: 60 }, (_, index) => ({
    filename: `src/session/part-${String(index + 1).padStart(2, '0')}.ts`,
    status: 'added',
    additions: 1,
    deletions: 0,
    patch: '@@ -0,0 +1 @@\n+export {};',
  })),
].map((file, index) => ({ ...file, sha: String(index).padStart(40, '0') }));

test('a pinch zoom keeps the file tree as it was: folded folders, selection, focus and scroll', async ({
  page,
}) => {
  test.setTimeout(5 * 60_000);
  // Tall enough that at 150 % the panel leaves the tree above the diffs its whole height.
  await page.setViewportSize({ width: DESKTOP.width, height: 1300 });
  const unanswered = await stubGitHub(page);
  const [pull] = THREADS.sessions.pulls;
  await page.route(
    (url) => url.hostname === 'api.github.com' && url.pathname === `${pullPath(pull!)}/files`,
    (route) => route.fulfill({ headers: CORS, json: TREE_FILES })
  );
  await openRoom(page);
  await cardChips(page, roots.sessions, PULLS.sessionStore).click();
  await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(pull!.title, {
    timeout: 30_000,
  });
  await panel(page).getByRole('tab', { name: 'Code' }).click();
  const tree = panel(page).getByRole('tree');
  /** Scrolls the tree to `top`, and waits until its rows take the pointer again. */
  const scrollTree = async (top: number) => {
    await tree.evaluate((element, to) => {
      const root = element.getRootNode() as ShadowRoot;
      root.querySelector('[data-file-tree-virtualized-scroll="true"]')!.scrollTop = to;
    }, top);
    await expect
      .poll(() =>
        tree.evaluate((element) =>
          (element.getRootNode() as ShadowRoot).querySelector('[data-is-scrolling]')
        )
      )
      .toBeNull();
  };
  // Narrow panel starts with all folders collapsed; expand src / session while keeping docs folded.
  const docs = tree.getByRole('treeitem', { name: 'docs' });
  await expect(docs).toHaveAttribute('aria-expanded', 'false');
  const session = tree.getByRole('treeitem', { name: 'src / session' });
  await expect(session).toHaveAttribute('aria-expanded', 'false');
  await session.click();
  await expect(session).toHaveAttribute('aria-expanded', 'true');
  // Scrolled down to a file the tree draws only there, which a click selects and focuses.
  // Its row is the 52nd, past the 10 the tree shows and the 10 more it draws after them.
  await scrollTree(49 * 24);
  const file = tree.getByRole('treeitem', { name: 'part-50.ts' });
  // With the focus on a row scrolled away, Pierre's first click only moves the focus.
  await expect(async () => {
    await file.click();
    await expect(file).toHaveAttribute('aria-selected', 'true', { timeout: 1_000 });
  }).toPass();
  // Clicking a file reveals its diff, scrolling the stacked tree off-screen; jump back to Files
  // before pinching so the tree is in view with part-50.ts still selected and focused.
  await expect(file).not.toBeInViewport();
  await panel(page).getByRole('button', { name: 'Go to files', exact: true }).click();
  await expect(file).toBeInViewport();
  await expect(file).toHaveAttribute('aria-selected', 'true');
  await expect(file).toBeFocused();

  // The trees Pierre makes from here on.
  await page.evaluate(() => {
    const made = { count: 0 };
    (window as unknown as { treesMade: typeof made }).treesMade = made;
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          made.count += node.matches('file-tree-container')
            ? 1
            : node.querySelectorAll('file-tree-container').length;
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  /** A pinch on a trackpad: Ctrl with the wheel, one event a frame, 50 points of zoom. */
  const pinch = (deltaY: number) =>
    page.evaluate(async (delta) => {
      for (let step = 0; step < 25; step += 1) {
        document.body.dispatchEvent(
          new WheelEvent('wheel', { deltaY: delta, ctrlKey: true, bubbles: true, cancelable: true })
        );
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    }, deltaY);
  const treesMade = () =>
    page.evaluate(() => (window as unknown as { treesMade: { count: number } }).treesMade.count);
  /** How far the tree is scrolled, in rows of `rowHeight`. */
  const scrolledRows = (rowHeight: number) =>
    tree.evaluate((element, height) => {
      const root = element.getRootNode() as ShadowRoot;
      return root.querySelector('[data-file-tree-virtualized-scroll="true"]')!.scrollTop / height;
    }, rowHeight);
  await pinch(-100);
  await expect(page.locator('html')).toHaveCSS('font-size', '24px');
  await expect(file).toHaveCSS('height', '36px');
  // Made once, after the zoom rested, not on each of its frames.
  expect(await treesMade()).toBe(1);
  // Still scrolled to the file, which keeps the selection and the focus, while row 1 stays off-screen.
  await expect(file).toBeInViewport();
  await expect(tree.getByRole('treeitem', { name: 'part-01.ts' })).not.toBeInViewport();
  await expect(file).toHaveAttribute('aria-selected', 'true');
  await expect(file).toBeFocused();
  // And at the top, the folder is still folded.
  await scrollTree(0);
  await expect(docs).toHaveAttribute('aria-expanded', 'false');
  await expect(tree.getByRole('treeitem', { name: 'sessions.md' })).toHaveCount(0);

  // Scrolled up from the focused file, below the rows shown but among those drawn, a pinch back
  // to 100 % keeps the tree where it was scrolled, and the focus on the file.
  await scrollTree(35 * 36);
  await expect(file).not.toBeInViewport();
  await expect(file).toBeFocused();
  await pinch(100);
  await expect(page.locator('html')).toHaveCSS('font-size', '16px');
  await expect.poll(treesMade).toBe(2);
  await expect(tree.getByRole('treeitem', { name: 'part-40.ts' })).toHaveCSS('height', '24px');
  await expect.poll(() => scrolledRows(24)).toBe(35);
  await expect(file).toBeFocused();

  // The header's button keeps the focus too.
  const fold = panel(page).locator('.mrpr-tree-header button');
  await fold.focus();
  await pinch(-100);
  await expect.poll(treesMade).toBe(3);
  await expect(fold).toBeFocused();
  expect(unanswered).toEqual([]);
});

const hoverCard = (page: Page) => page.getByRole('tooltip');

/** Opens the program thread, with all eleven pull requests, from its card. */
const openProgram = async (page: Page) => {
  const programCard = card(page, roots.program);
  await programCard.scrollIntoViewIfNeeded();
  await programCard.getByText(THREADS.program.topic).click();
  // The banner's title gives the button room, so on a phone it shows only its start.
  await expect(banner(page)).toContainText('Platform', { timeout: 30_000 });
  await expect(page.getByText(THREADS.program.replies[1][1], { exact: true })).toBeVisible();
  await expect(prButton(page)).toBeVisible({ timeout: 30_000 });
};

/** Opens the thread `key` from its card in the room, as `openProgram` does. */
const openThread = async (page: Page, key: keyof typeof THREADS) => {
  await page.goto(`/home/${encodeURIComponent(roomId)}`);
  const threadCard = card(page, roots[key]);
  await threadCard.scrollIntoViewIfNeeded({ timeout: 120_000 });
  await threadCard.getByText(THREADS[key].topic).click();
  await expect(banner(page)).toContainText(THREADS[key].topic.split(' ')[0]!, { timeout: 30_000 });
  await expect(prButton(page)).toBeVisible({ timeout: 30_000 });
};

/** The box and look of a banner button and of its icon, to compare the menu's with More's. */
const buttonLook = (button: Locator) =>
  button.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const icon = element.querySelector('svg')?.getBoundingClientRect();
    return {
      width: box.width,
      height: box.height,
      middle: box.top + box.height / 2,
      radius: style.borderRadius,
      background: style.backgroundColor,
      color: style.color,
      icon: icon ? [icon.width, icon.height] : undefined,
    };
  });

/** Expects the open menu inside the window, its items scrolling inside it. */
const expectMenuInWindow = async (page: Page) => {
  const box = await prMenu(page).boundingBox();
  const window = page.viewportSize();
  if (!box || !window) throw new Error('No box for the menu');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(window.width);
  expect(box.y + box.height).toBeLessThanOrEqual(window.height);
  const rows = prMenu(page).locator('.mrpr-thread-menu-rows');
  const { scrolls, before } = await rows.evaluate((element) => ({
    scrolls: element.scrollHeight > element.clientHeight,
    before: element.scrollTop,
  }));
  expect(scrolls).toBe(true);
  await rows.evaluate((element) => element.scrollBy(0, 400));
  expect(await rows.evaluate((element) => element.scrollTop)).toBeGreaterThan(before);
  await rows.evaluate((element) => element.scrollTo(0, 0));
};

test("the open thread's pull requests are one button in its banner, whose menu lists and opens them", async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  const warnings = listenerWarnings(page);
  await openRoom(page);
  await writeWorktree(roots.program, {
    path: 'worktrees/platform-hardening',
    branch: 'platform-hardening',
    set_by: agent.userId,
    set_at: new Date().toISOString(),
  });
  await openProgram(page);
  const button = prButton(page);
  const more = banner(page).getByRole('button', { name: 'Thread options' });
  await expect(button).toHaveAttribute('aria-label', 'Pull requests (11): Open');
  await expect(button).toHaveText('11');
  // No strip under the room header any more.
  await expect(page.locator('.mrpr-thread-strip')).toHaveCount(0);

  // As tall, as round and as tinted as More beside it, on its line, with an icon as large.
  const ours = await buttonLook(button);
  const theirs = await buttonLook(more);
  console.log(`[prmenu] button ${JSON.stringify(ours)} more ${JSON.stringify(theirs)}`);
  expect(ours.height).toBeCloseTo(theirs.height, 1);
  expect(ours.middle).toBeCloseTo(theirs.middle, 1);
  expect(ours.radius).toBe(theirs.radius);
  expect(ours.background).toBe(theirs.background);
  expect(ours.color).toBe(theirs.color);
  expect(ours.icon).toEqual(theirs.icon);
  expect(ours.width).toBeGreaterThanOrEqual(theirs.width);
  await shot(page, 'menu-button');

  // Its tooltip on hover and on keyboard focus.
  const tooltip = page.getByRole('tooltip').filter({ hasText: 'Pull requests (11)' });
  await button.hover();
  await expect(tooltip).toBeVisible();
  await shotBothThemes(page, 'menu-tooltip');
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  await more.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(button).toBeFocused();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(tooltip).toHaveCount(0);

  // The menu: open and draft first, then separate disclosures for closed and merged,
  // then the worktree; inside the window, its items scrolling inside it.
  const items = await openPrMenu(page);
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(tooltip).toHaveCount(0);
  const closed = prMenu(page).getByRole('menuitem', { name: `Closed (${CLOSED_COUNT})` });
  const merged = prMenu(page).getByRole('menuitem', { name: `Merged (${MERGED_COUNT})` });
  await expect(closed).toHaveAttribute('aria-expanded', 'false');
  await expect(merged).toHaveAttribute('aria-expanded', 'false');
  await expect(items).toHaveCount(ACTIVE_MENU_ORDER.length + 1);
  await expectItems(items, ACTIVE_MENU_ORDER);
  await items.nth(ACTIVE_MENU_ORDER.length - 1).focus();
  await page.keyboard.press('ArrowDown');
  await expect(closed).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(closed).toHaveAttribute('aria-expanded', 'true');
  await expect(merged).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(ACTIVE_MENU_ORDER.length)).toBeFocused();
  await items.nth(ACTIVE_MENU_ORDER.length + CLOSED_COUNT - 1).focus();
  await page.keyboard.press('ArrowDown');
  await expect(merged).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(items).toHaveCount(ALL_PULLS.length + 1);
  await expectItems(items, MENU_ORDER);
  await expect(items.last()).toHaveAttribute('aria-disabled', 'true');
  await expect(items.last()).toContainText('worktrees/platform-hardening');
  await expect(items.nth(0)).toContainText(PULLS.sessionStore.title, { timeout: 30_000 });
  await expectMenuInWindow(page);
  await shot(page, 'menu-sorted', { keepPointer: true });
  await shotBothThemes(page, 'menu-open');

  // The pointer on an item highlights it, in a fill and a rim the menu's surface does not have.
  await items.nth(1).hover();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme-kind', scheme);
    const look = await items.nth(1).evaluate((item) => {
      const menu = item.closest('[role="menu"]') as HTMLElement;
      // The plain hover tint the items had before, for comparison.
      const probe = document.createElement('div');
      probe.style.background = 'var(--pr-hover)';
      item.parentElement?.append(probe);
      const plain = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const style = getComputedStyle(item);
      return {
        menu: getComputedStyle(menu).backgroundColor,
        plain,
        hovered: style.backgroundColor,
        rim: style.borderColor,
        title: getComputedStyle(item.querySelector('.mrpr-details-title')!).color,
        meta: style.color,
        state: getComputedStyle(item.querySelector('.mrpr-details-state') ?? item).color,
      };
    });
    console.log(`[prmenu] hover ${scheme} ${JSON.stringify(look)}`);
    expect(look.hovered).not.toBe(look.menu);
    expect(look.hovered).not.toBe('rgba(0, 0, 0, 0)');
    expect(look.rim).not.toBe('rgba(0, 0, 0, 0)');
    await shot(page, `menu-hover-${scheme}`, { keepPointer: true });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme-kind', 'light');

  // The arrow keys move between its items; Escape closes it and gives the button the focus.
  await items.nth(0).focus();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toBeFocused();
  // With the pointer on another item, the focused one stands apart by its outline.
  await items.nth(0).hover();
  await expect(items.nth(1)).toBeFocused();
  const outlines = await items.evaluateAll((all) =>
    all.slice(0, 2).map((item) => {
      const style = getComputedStyle(item);
      return style.outlineStyle === 'none' ? 'none' : `${style.outlineStyle} ${style.outlineWidth}`;
    })
  );
  expect(outlines).toEqual(['none', 'solid 2px']);
  await shot(page, 'menu-focus-and-hover', { keepPointer: true });
  await page.keyboard.press('Escape');
  await expect(prMenu(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  // A press on the button, under the menu's layer, closes it from a focused item for good and
  // gives the button the focus.
  await openPrMenu(page);
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(0)).toBeFocused();
  const box = (await button.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(prMenu(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.waitForTimeout(300);
  await expect(prMenu(page)).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  // A click outside closes it too.
  await openPrMenu(page);
  await page.mouse.click(DESKTOP.width / 2, DESKTOP.height - 120);
  await expect(prMenu(page)).toHaveCount(0);

  // An item opens its pull request in the panel and closes the menu; opened again, the menu marks
  // that item current.
  const { checkoutClock } = PULLS;
  const index = ACTIVE_MENU_ORDER.indexOf(checkoutClock);
  await (await openPrMenu(page)).nth(index).click();
  await expect(prMenu(page)).toHaveCount(0);
  await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(checkoutClock.title, {
    timeout: 30_000,
  });
  await expect(panel(page).getByText(/^Loading/)).toHaveCount(0);
  await shotBothThemes(page, 'menu-panel');
  await openPrMenu(page);
  await expect(items.nth(index)).toHaveAttribute('aria-current', 'true');
  await expect(prMenu(page).locator('[aria-current="true"]')).toHaveCount(1);
  await shot(page, 'menu-current', { keepPointer: true });
  await page.keyboard.press('Escape');
  await writeWorktree(roots.program, {});
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test("the banner's pull requests button has the color of its pull requests' state together", async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  const warnings = listenerWarnings(page);
  await openRoom(page);
  const icon = (state: keyof typeof STATE_TONE) =>
    prButton(page).locator(`svg.${STATE_TONE[state]}`);
  // Open while any is open: the program's eleven, some merged and one closed among them.
  await openProgram(page);
  await expect(icon('open')).toHaveCount(1, { timeout: 30_000 });
  await expect(prButton(page)).toHaveAttribute('aria-label', 'Pull requests (11): Open');
  await shot(page, 'button-open');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme-kind', 'dark');
  await expect(icon('open')).toHaveCount(1);
  await shot(page, 'button-open-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  // Closed when none is open and one was closed without merging: the release's.
  await openThread(page, 'release');
  await expect(icon('closed')).toHaveCount(1, { timeout: 30_000 });
  await expect(prButton(page)).toHaveAttribute('aria-label', 'Pull requests (3): Closed');
  await shot(page, 'button-closed');
  // Merged when every one is: a thread with the merged changelog alone.
  await writeLink(roots.search, PULLS.changelog);
  try {
    await openThread(page, 'search');
    await expect(icon('merged')).toHaveCount(1, { timeout: 30_000 });
    await expect(prButton(page)).toHaveAttribute('aria-label', 'Pull request: Merged');
    await shot(page, 'button-merged');
  } finally {
    await writeLink(roots.search, PULLS.changelog, {});
  }
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test('a menu item keeps the focus when a later answer moves it', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  const warnings = listenerWarnings(page);
  // GitHub answers for the avatar cache, open and linked only in the program past its card's
  // chips, once `release` runs: until then it is last, as one with no answer.
  const { avatarCache, auditLog, exportCsv } = PULLS;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === pullPath(avatarCache),
    async (route) => {
      if (route.request().method() === 'GET') await held;
      await route.fallback();
    }
  );
  await openRoom(page);
  await openProgram(page);
  const items = await openPrMenu(page);
  const closed = prMenu(page).getByRole('menuitem', { name: `Closed (${CLOSED_COUNT})` });
  await expect(closed).toHaveAttribute('aria-expanded', 'false');
  const waiting = ACTIVE_MENU_ORDER.filter((pull) => pull !== avatarCache);
  await expectItems(items, [...waiting, avatarCache]);
  await expect(items.nth(waiting.indexOf(exportCsv))).toContainText(exportCsv.title, {
    timeout: 30_000,
  });
  // The focus on the audit log, which the avatar cache's answer moves down past it.
  const audit = waiting.indexOf(auditLog);
  await items.nth(audit).focus();
  await expect(items.nth(audit)).toBeFocused();
  // React moves the focused item's node itself, which loses a browser's focus: its commit gives the
  // focus back (react-dom's restoreSelection), so the menu keeps it on the same item.
  await items.nth(audit).evaluate((item) => {
    const seen = window as unknown as { mrprMoved?: boolean };
    seen.mrprMoved = false;
    new MutationObserver((records) => {
      if (records.some((record) => [...record.removedNodes].includes(item))) seen.mrprMoved = true;
    }).observe(item.parentElement!, { childList: true });
  });
  release();
  await expect(items.nth(audit)).toContainText(avatarCache.title, { timeout: 30_000 });
  await expectItems(items, ACTIVE_MENU_ORDER);
  expect(await page.evaluate(() => (window as unknown as { mrprMoved?: boolean }).mrprMoved)).toBe(
    true
  );
  await expect(items.nth(ACTIVE_MENU_ORDER.indexOf(auditLog))).toBeFocused();
  // And the arrow keys go on from there.
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(ACTIVE_MENU_ORDER.indexOf(auditLog) + 1)).toBeFocused();
  await items.nth(ACTIVE_MENU_ORDER.length - 1).focus();
  await page.keyboard.press('ArrowDown');
  await expect(closed).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(prButton(page)).toBeFocused();
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

for (const expanded of [true, false]) {
  const group = expanded ? 'expanded' : 'collapsed';
  test(`a loading menu item leaves focus in the menu when it moves into the ${group} Closed group`, async ({
    page,
  }) => {
    test.setTimeout(4 * 60_000);
    const unanswered = await stubGitHub(page);
    const { avatarCache } = PULLS;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`https://api.github.com${pullPath(avatarCache)}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await held;
      await route.fulfill({
        headers: CORS,
        json: apiPull({ ...avatarCache, state: 'closed', updated: 43 }),
      });
    });
    await openRoom(page);
    await openProgram(page);
    const items = await openPrMenu(page);
    const closed = prMenu(page).getByRole('menuitem', { name: /^Closed \(/ });
    await expect(closed).toHaveText(`Closed (${CLOSED_COUNT})`);
    if (expanded) {
      await closed.focus();
      await page.keyboard.press('Enter');
    }
    await expect(closed).toHaveAttribute('aria-expanded', String(expanded));

    const waiting = items.filter({ hasText: `${avatarCache.repo} #${avatarCache.number}` });
    await expect(waiting).not.toContainText(avatarCache.title);
    await waiting.focus();
    await expect(waiting).toBeFocused();
    release();
    await expect(closed).toHaveText(`Closed (${CLOSED_COUNT + 1})`, { timeout: 30_000 });
    await expect(closed).toHaveAttribute('aria-expanded', String(expanded));
    if (expanded) {
      await expect(waiting).toContainText(avatarCache.title);
      await expect(waiting).toBeFocused();
    } else {
      await expect(waiting).toHaveCount(0);
      await expect(closed).toBeFocused();
    }
    await page.keyboard.press('ArrowDown');
    await expect(
      prMenu(page).getByRole('menuitem', { name: `Merged (${MERGED_COUNT})` })
    ).toBeFocused();
    expect(unanswered).toEqual([]);
  });
}

test("on a phone the open thread's pull requests menu fits the window and opens the panel", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(4 * 60_000);
  const context = await browser.newContext({ baseURL, ...PHONE_CONTEXT });
  const page = await context.newPage();
  try {
    const unanswered = await stubGitHub(page);
    const warnings = listenerWarnings(page);
    await openRoom(page);
    await openProgram(page);
    await expect(prButton(page)).toHaveText('11');
    const ours = await buttonLook(prButton(page));
    const theirs = await buttonLook(banner(page).getByRole('button', { name: 'Thread options' }));
    console.log(`[prmenu] phone button ${JSON.stringify(ours)} more ${JSON.stringify(theirs)}`);
    expect(ours.height).toBeCloseTo(theirs.height, 1);
    expect(ours.middle).toBeCloseTo(theirs.middle, 1);
    await shot(page, 'phone-menu-button');
    const items = await openPrMenu(page);
    const closed = prMenu(page).getByRole('menuitem', { name: `Closed (${CLOSED_COUNT})` });
    const merged = prMenu(page).getByRole('menuitem', { name: `Merged (${MERGED_COUNT})` });
    await expect(closed).toHaveAttribute('aria-expanded', 'false');
    await expect(merged).toHaveAttribute('aria-expanded', 'false');
    await expect(items).toHaveCount(ACTIVE_MENU_ORDER.length);
    await closed.tap();
    await expect(items).toHaveCount(ACTIVE_MENU_ORDER.length + CLOSED_COUNT);
    await expect(merged).toHaveAttribute('aria-expanded', 'false');
    await merged.tap();
    await expect(items).toHaveCount(ALL_PULLS.length);
    await expect(items.nth(0)).toContainText(PULLS.sessionStore.title, { timeout: 30_000 });
    await expectItems(items, MENU_ORDER);
    await expectMenuInWindow(page);
    await shot(page, 'phone-menu-open');
    await shot(page, 'phone-menu-sorted', { keepPointer: true });
    await items.nth(1).tap();
    await expect(prMenu(page)).toHaveCount(0);
    await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(PULLS.tokenEndpoint.title, {
      timeout: 30_000,
    });
    await expect(panel(page).getByText(/^Loading/)).toHaveCount(0);
    await shot(page, 'phone-menu-panel');
    expect(unanswered).toEqual([]);
    expect(warnings).toEqual([]);
  } finally {
    await context.close();
  }
});

/**
 * Expects the hover card inside the window and beside `chip`: below a chip in the upper half of
 * the window, above one in the lower half; as tall as its content, which ends where it does (but
 * for its padding); and with its author's login whole.
 */
const expectBeside = async (page: Page, chip: Locator) => {
  const { emptyBelow, loginCut } = await hoverCard(page).evaluate((element) => {
    const last = element.lastElementChild?.getBoundingClientRect().bottom ?? 0;
    const login = element.querySelector('.mrpr-hover-people .mrpr-actor-login');
    return {
      emptyBelow: element.getBoundingClientRect().bottom - last,
      loginCut: login ? login.scrollWidth > login.clientWidth : false,
    };
  });
  expect(emptyBelow).toBeLessThan(16);
  expect(loginCut).toBe(false);
  const card = await hoverCard(page).boundingBox();
  const at = await chip.boundingBox();
  const window = page.viewportSize();
  if (!card || !at || !window) throw new Error('No box for the hover card or its chip');
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.y).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(window.width);
  expect(card.y + card.height).toBeLessThanOrEqual(window.height);
  if (at.y + at.height / 2 <= window.height / 2) {
    expect(card.y).toBeGreaterThanOrEqual(at.y + at.height);
  } else {
    expect(card.y + card.height).toBeLessThanOrEqual(at.y);
  }
};

/** Saves the shot `name` in the light theme and in the dark one, and goes back to the light. */
const shotBothThemes = async (page: Page, name: string) => {
  await shot(page, `${name}-light`, { keepPointer: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme-kind', 'dark');
  await shot(page, `${name}-dark`, { keepPointer: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme-kind', 'light');
};

test('message PR cards open linked threads by mouse and touch', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(5 * 60_000);
  const pull = PULLS.sessionStore;
  const href = `https://github.com/acme/${pull.repo}/pull/${pull.number}`;
  const target = THREADS.program.topic;
  await sendRoomMessage(HOMESERVER, agent.accessToken, roomId, {
    msgtype: 'm.text',
    body: href,
    'm.relates_to': { rel_type: 'm.thread', event_id: roots.sessions },
  });
  const messageLink = async (at: Page) => {
    await openRoom(at);
    await openThread(at, 'sessions');
    const link = at.getByRole('link', { name: href, exact: true });
    await expect(link).toBeVisible({ timeout: 30_000 });
    return link;
  };

  const unanswered = await stubGitHub(page);
  await (await messageLink(page)).hover();
  const hover = page.getByRole('dialog', { name: href });
  await expect(hover.getByText(pull.title)).toBeVisible();
  await expect(hover.getByText('Linked threads', { exact: true })).toBeVisible();
  const hoverThread = hover.getByRole('button', { name: target, exact: true });
  await expect(hoverThread).toBeVisible();
  await shotBothThemes(page, 'link-hover-card');
  await hoverThread.click();
  await expect(hover).toHaveCount(0);
  await expect(banner(page)).toContainText('Platform');
  expect(unanswered).toEqual([]);

  for (const [orientation, viewport] of [
    ['portrait', PHONE],
    ['landscape', { width: 667, height: 375 }],
  ] as const) {
    const context = await browser.newContext({ baseURL, ...PHONE_CONTEXT, viewport });
    try {
      const phone = await context.newPage();
      const unanswered = await stubGitHub(phone);
      if (orientation === 'landscape') {
        // A token form consumes more space, but must not push the linked rows out of reach.
        await phone.route(
          (url) => url.hostname === 'api.github.com' && url.pathname === pullPath(pull),
          (route) =>
            route.request().method() === 'GET'
              ? route.fulfill({ status: 404, headers: CORS, json: { message: 'Not Found' } })
              : route.fallback()
        );
      }
      await (await messageLink(phone)).tap();
      const tap = phone.getByRole('menu').filter({ hasText: 'Linked threads' });
      const tapThread = tap.getByRole('menuitem', { name: target, exact: true });
      if (orientation === 'portrait') {
        for (const text of [
          pull.title,
          'Open in side panel',
          'Linked threads',
          'Open on GitHub',
          'Copy link',
        ]) {
          await expect(tap.getByText(text, { exact: true })).toBeInViewport();
        }
        await shot(phone, 'phone-link-card');

        const prPanel = panel(phone);
        const title = prPanel.locator('.mrpr-panel-title');
        await tap.getByRole('menuitem', { name: 'Open in side panel' }).tap();
        await expect(title).toHaveText(pull.title);
        await prPanel.getByRole('button', { name: target, exact: true }).tap();
        await expect(banner(phone)).toContainText('Platform');
        await expect(prPanel).not.toBeVisible();

        const items = await openPrMenu(phone);
        await items.getByText(pull.title, { exact: true }).tap();
        await expect(title).toHaveText(pull.title);
        const linked = phone.url();
        await prPanel.getByRole('button', { name: THREADS.sessions.topic, exact: true }).tap();
        await expect(
          phone.getByText(THREADS.sessions.replies[2][1], { exact: true })
        ).toBeVisible();
        await expect(prPanel).not.toBeVisible();

        await phone.goBack();
        await expect(phone).toHaveURL(linked);
        await expect(title).toBeVisible();
        await expect(title).toHaveText(pull.title);
      } else {
        await expect(tap.getByLabel('GitHub token')).toBeVisible();
        await expect(tapThread).toBeVisible();
        // A button in a collapsed scrollport can still have a nonzero bounding rectangle.
        expect(
          await tapThread.evaluate(
            (row) =>
              row.closest('.mrpr-linked-scroll')!.clientHeight >= row.getBoundingClientRect().height
          )
        ).toBe(true);
        await tapThread.tap();
        await expect(tap).toHaveCount(0);
        await expect(banner(phone)).toContainText('Platform');
      }
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

test("a chip's hover card shows its pull request on a card", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  const warnings = listenerWarnings(page);
  await openRoom(page);
  const [sessionStore, tokenEndpoint] = THREADS.sessions.pulls;
  await expectChips(cardChips(page, roots.sessions), [sessionStore, tokenEndpoint]);

  // On a card: the pull request, its checks and its reviewer's verdict, which it asks for now.
  const tokenChip = cardChips(page, roots.sessions, tokenEndpoint);
  await tokenChip.hover();
  await expect(hoverCard(page)).toContainText(tokenEndpoint.title);
  await expect(hoverCard(page)).toContainText('All checks have passed');
  await expect(hoverCard(page)).toContainText(PULLS.tokenEndpoint.approvedBy);
  await expect(hoverCard(page)).toContainText('Click to open in the side panel');
  await expectBeside(page, tokenChip);
  // The card's details card, which waits 500 ms, stays closed while the chip shows its own.
  await page.waitForTimeout(1_000);
  await expect(page.locator('[data-thread-card-details]')).toHaveCount(0);
  await shotBothThemes(page, 'hover-card');
  await page.mouse.move(0, 0);
  await expect(hoverCard(page)).toHaveCount(0);

  // A closed pull request lower in the room: its close, and no checks.
  const { ipRateLimit } = PULLS;
  const release = cardChips(page, roots.release, ipRateLimit);
  await card(page, roots.release).scrollIntoViewIfNeeded();
  await expect(release).toHaveAttribute('aria-label', chipName(ipRateLimit), { timeout: 30_000 });
  await release.hover();
  await expect(hoverCard(page)).toContainText(ipRateLimit.title);
  await expect(hoverCard(page)).toContainText('Closed');
  await expect(hoverCard(page)).toContainText(/closed \d+ hours? ago/);
  await expect(hoverCard(page).locator('.mrpr-hover-checks')).toHaveCount(0);
  await expectBeside(page, release);
  await shot(page, 'hover-card-closed', { keepPointer: true });
  await page.mouse.move(0, 0);
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test('a hover card as tall as the room by its chip keeps its rows apart', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openRoom(page);
  const chip = cardChips(page, roots.checkout, PULLS.checkoutClock);
  await expectChips(cardChips(page, roots.checkout), THREADS.checkout.pulls);
  // Near the window's middle, the card has about half the window's height to fill.
  const at = await chip.boundingBox();
  if (!at) throw new Error('No box for the chip');
  expect(Math.abs(at.y + at.height / 2 - 360)).toBeLessThan(72);

  await chip.hover();
  // The sixth reviewer, whose verdict comes last.
  await expect(hoverCard(page).locator('.mrpr-hover-reviews')).toContainText(
    PULLS.checkoutClock.approvedBy
  );
  // Each row as far as it and its parts reach: a row squeezed below its content's height lets its
  // parts reach over the next row.
  const boxes = await hoverCard(page).evaluate((element) => {
    const box = (selector: string) => {
      const found = selector === 'card' ? element : element.querySelector(selector);
      if (!found) throw new Error(`No ${selector} in the hover card`);
      const parts = [found, ...(selector === 'card' ? [] : found.children)].map((part) =>
        part.getBoundingClientRect()
      );
      return {
        selector,
        top: Math.min(...parts.map((part) => part.top)),
        bottom: Math.max(...parts.map((part) => part.bottom)),
        left: Math.min(...parts.map((part) => part.left)),
        right: Math.max(...parts.map((part) => part.right)),
      };
    };
    return {
      card: box('card'),
      rows: [box('.mrpr-hover-reviews'), box('.mrpr-hover-labels'), box('.mrpr-hover-hint')],
    };
  });
  for (const row of boxes.rows) {
    expect(row.top, `${row.selector} starts inside the card`).toBeGreaterThanOrEqual(
      boxes.card.top
    );
    expect(row.bottom, `${row.selector} ends inside the card`).toBeLessThanOrEqual(
      boxes.card.bottom
    );
    expect(row.left).toBeGreaterThanOrEqual(boxes.card.left);
    expect(row.right).toBeLessThanOrEqual(boxes.card.right);
  }
  for (const [above, below] of [
    [boxes.rows[0], boxes.rows[1]],
    [boxes.rows[1], boxes.rows[2]],
  ]) {
    expect(above.bottom, `${above.selector} ends above ${below.selector}`).toBeLessThanOrEqual(
      below.top
    );
  }
  await expectBeside(page, chip);
  await shot(page, 'hover-card-many-reviewers', { keepPointer: true });
  expect(unanswered).toEqual([]);
});

test('a link written or cleared while the room is open shows on its card at once', async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  const warnings = listenerWarnings(page);
  await openRoom(page);
  const chips = cardChips(page, roots.webhooks);
  await expect(card(page, roots.webhooks)).toBeVisible();
  await expect(chips).toHaveCount(0);
  // Marks this page, so that a reload would show.
  await page.evaluate(() => Object.assign(window, { mrprSamePage: true }));

  await writeLink(roots.webhooks, PULLS.webhookRetries);
  await expectChips(chips, [PULLS.webhookRetries]);

  await writeLink(roots.webhooks, PULLS.webhookRetries, {});
  await expect(chips).toHaveCount(0);
  await expect(card(page, roots.webhooks).locator('.mrpr-thread-card-chips')).toHaveCount(0);
  expect(await page.evaluate(() => 'mrprSamePage' in window)).toBe(true);
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test('on a phone a card shows one chip and the count of the rest', async ({ browser, baseURL }) => {
  test.setTimeout(4 * 60_000);
  const context = await browser.newContext({ baseURL, ...PHONE_CONTEXT });
  const page = await context.newPage();
  try {
    const unanswered = await stubGitHub(page);
    const warnings = listenerWarnings(page);
    await openRoom(page);
    await expectChips(cardChips(page, roots.sessions), [PULLS.sessionStore]);
    await expect(cardMore(page, roots.sessions)).toHaveText('+1');
    await expectChips(cardChips(page, roots.darkMode), [PULLS.darkMode]);
    await expect(cardMore(page, roots.darkMode)).toHaveCount(0);
    await expectChips(cardChips(page, roots.checkout), [PULLS.checkoutClock]);
    await expectChips(cardChips(page, roots.program), [PULLS.sessionStore]);
    await expectChips(cardChips(page, roots.release), [PULLS.ipRateLimit]);
    await expect(cardMore(page, roots.release)).toHaveText('+2');
    await expect(cardMore(page, roots.release)).toHaveAttribute(
      'aria-label',
      '2 more pull requests'
    );
    await shot(page, 'phone-compact');

    // A long repository name before a long branch leaves the branch chip as wide as it is without
    // one, and the card's reply count inside the card.
    const worktree = {
      path: '/srv/worktrees/billing-webhook-retries',
      branch: 'webhook-retries-with-exponential-backoff',
      set_by: agent.userId,
      set_at: new Date().toISOString(),
    };
    const branch = card(page, roots.webhooks).locator('.mrpr-branch-chip');
    await writeWorktree(roots.webhooks, worktree);
    await expect(branch).toBeVisible({ timeout: 30_000 });
    const plain = (await branch.boundingBox())?.width ?? 0;
    await writeWorktree(roots.webhooks, { ...worktree, repo: 'billing-and-invoicing-service' });
    await expect(branch.locator('.mrpr-chip-repo')).toBeVisible({ timeout: 30_000 });
    const withRepository = (await branch.boundingBox())?.width ?? 0;
    expect(plain).toBeGreaterThan(0);
    expect(withRepository).toBeLessThanOrEqual(plain + 1);
    const box = await card(page, roots.webhooks).boundingBox();
    const replies = await card(page, roots.webhooks)
      .locator('[data-compact-card-reply-count]')
      .boundingBox();
    expect(replies && box && replies.x + replies.width <= box.x + box.width).toBe(true);
    await shot(page, 'phone-branch-repo');
    await writeWorktree(roots.webhooks, {});
    await expect(branch).toHaveCount(0);
    expect(unanswered).toEqual([]);
    expect(warnings).toEqual([]);
  } finally {
    await context.close();
  }
});

test('switches from a filled Code panel to another linked thread without closing the PR', async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const { unanswered } = await stubNoteDiff(page);
  await openRoom(page);
  await cardChips(page, roots.sessions, PULLS.sessionStore).click();
  const prPanel = panel(page);
  const code = prPanel.getByRole('tab', { name: 'Code' });
  const fill = prPanel.getByRole('button', { name: 'Fill the room with Pull request' });
  await expect(prPanel.locator('.mrpr-panel-title')).toHaveText(PULLS.sessionStore.title, {
    timeout: 30_000,
  });
  const threads = prPanel.locator('.mrpr-meta-row').filter({ hasText: THREADS.program.topic });
  await expect(threads.getByRole('button', { name: THREADS.program.topic })).toBeVisible();
  await fill.click();
  await code.click();
  const draft = 'Check this range after switching threads.';
  const noteInput = prPanel.getByRole('textbox', { name: 'Note', exact: true });
  const composer = page.getByTestId('thread-column').locator('[data-editable-name="RoomInput"]');
  await prPanel.getByRole('button', { name: 'Add note for garden/fern.ts' }).click();
  await noteInput.fill(draft);
  await prPanel.getByRole('button', { name: 'Hide pull request details' }).click();
  const trigger = prPanel.locator('.mrpr-bar').getByRole('button', { name: 'Linked threads (2)' });
  await trigger.click();
  const linked = page.getByRole('dialog', { name: 'Linked threads (2)' });
  await expect(linked.getByText('Current')).toBeVisible();
  await shotBothThemes(page, 'panel-linked-threads');
  const source = page.url();
  await linked.getByRole('button', { name: THREADS.program.topic }).click();
  await expect(linked).toHaveCount(0);
  await expect(banner(page)).toContainText('Platform');
  await expect(code).toHaveAttribute('aria-selected', 'true');
  await expect(fill).toHaveAttribute('aria-pressed', 'false');
  await expect(composer).toBeVisible();
  await expect(composer).not.toContainText(draft);
  await page.goBack();
  await expect(page).toHaveURL(source);
  await expect(prPanel.locator('.mrpr-panel-title')).toHaveText(PULLS.sessionStore.title);
  await expect(code).toHaveAttribute('aria-selected', 'true');
  await expect(fill).toHaveAttribute('aria-pressed', 'true');
  await expect(noteInput).toHaveValue(draft);
  await prPanel.getByRole('button', { name: 'Save local note' }).click();
  await fill.click();
  await expect(banner(page)).toContainText('Move session storage');
  await prPanel.getByRole('button', { name: 'Add 1 note to composer' }).click();
  await expect(composer).toBeFocused();
  await expect(composer).toContainText(`> ${draft}`);
  expect(unanswered).toEqual([]);
});

type SyncGate = {
  /** Holds the page's /sync requests back until the release; one already open goes on. */
  hold(): void;
  /** Lets the held requests reach the server, each with the token it was sent with. */
  release(): void;
  /** Whether an answer after the release said the room's timeline was limited. */
  sawLimited(): boolean;
};

/** The page's /sync, which the test can hold back to make a gap, as a laptop's sleep does. */
const gateSync = async (page: Page): Promise<SyncGate> => {
  let held: Promise<void> | undefined;
  let release = () => undefined as void;
  let released = false;
  let limited = false;
  await page.route(
    (url) => url.pathname.endsWith('/_matrix/client/v3/sync'),
    async (route) => {
      try {
        await held;
        // A long poll takes up to the server's own 30 seconds.
        const response = await route.fetch({ timeout: 0 });
        const body = (await response.json()) as {
          rooms?: { join?: Record<string, { timeline?: { limited?: boolean } }> };
        };
        if (released && body.rooms?.join?.[roomId]?.timeline?.limited) limited = true;
        await route.fulfill({ response });
      } catch {
        // The page closed, or gave the request up, while it was open.
      }
    }
  );
  return {
    hold: () => {
      held = new Promise<void>((resolve) => {
        release = () => {
          held = undefined;
          released = true;
          resolve();
        };
      });
    },
    release: () => release(),
    sawLimited: () => limited,
  };
};

const GAP_STEPS = 40;

test("a link written after a gap in the room's sync still shows on its card", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  const warnings = listenerWarnings(page);
  const sync = await gateSync(page);
  await openRoom(page);
  const chips = cardChips(page, roots.webhooks);
  await expect(card(page, roots.webhooks)).toBeVisible();
  await expect(chips).toHaveCount(0);
  const deployLog = await sendRoomMessage(HOMESERVER, agent.accessToken, roomId, {
    msgtype: 'm.text',
    body: 'Nightly deploy to staging',
  });
  await expect(card(page, deployLog)).toBeVisible({ timeout: 30_000 });

  // The page falls behind by more than a sync answer carries (20 events a room), as after a
  // laptop's sleep: its next answer is limited, and the SDK resets the room's live timeline. The
  // reset keeps the room's `currentState` object (`EventTimeline.forkLive`), so the links' listener
  // on it must keep hearing new links. The long poll open at the hold takes a step or two at most.
  sync.hold();
  for (let step = 1; step <= GAP_STEPS; step += 1) {
    await sendRoomMessage(HOMESERVER, agent.accessToken, roomId, {
      msgtype: 'm.text',
      body: `Deploy step ${step} of ${GAP_STEPS} done.`,
      'm.relates_to': { rel_type: 'm.thread', event_id: deployLog },
    });
  }
  sync.release();
  await expect
    .poll(() => sync.sawLimited(), { timeout: 60_000, message: 'a limited sync' })
    .toBe(true);
  await expect(card(page, deployLog)).toContainText(`Deploy step ${GAP_STEPS} of ${GAP_STEPS}`, {
    timeout: 30_000,
  });

  await writeLink(roots.webhooks, PULLS.webhookRetries);
  await expectChips(chips, [PULLS.webhookRetries]);
  await writeLink(roots.webhooks, PULLS.webhookRetries, {});
  await expect(chips).toHaveCount(0);
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test("a thread's worktree shows as its branch on its card and in the banner's menu until it is cleared", async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const unanswered = await stubGitHub(page);
  const warnings = listenerWarnings(page);
  await openRoom(page);
  const worktree = {
    path: 'worktrees/webhook-retries',
    branch: 'webhook-retries',
    set_by: agent.userId,
    set_at: new Date().toISOString(),
  };
  const label = 'Worktree worktrees/webhook-retries, branch webhook-retries';
  const branch = card(page, roots.webhooks).locator('.mrpr-branch-chip');
  await expect(card(page, roots.webhooks)).toBeVisible();
  await expect(branch).toHaveCount(0);
  // Marks this page, so that a reload would show.
  await page.evaluate(() => Object.assign(window, { mrprSamePage: true }));

  // A thread without links shows its branch on its card, in the place of the chips.
  await writeWorktree(roots.webhooks, worktree);
  await expect(branch).toHaveText(worktree.branch, { timeout: 30_000 });
  await expect(branch).toHaveAttribute('aria-label', label);
  await expect(card(page, roots.webhooks).locator('.mrpr-thread-card-chips')).toHaveCount(0);
  await shot(page, 'branch-card');

  // A worktree outside the workspace, by its absolute path, with its repository's name before
  // the branch's.
  const outside = '/srv/billing-worktrees/webhook-retries';
  await writeWorktree(roots.webhooks, { ...worktree, path: outside, repo: 'billing' });
  await expect(branch.locator('.mrpr-chip-repo')).toHaveText('billing', { timeout: 30_000 });
  await expect(branch.locator('.mrpr-branch-chip-name')).toHaveText(worktree.branch);
  await expect(branch).toHaveAttribute(
    'aria-label',
    `Worktree ${outside}, repository billing, branch webhook-retries`
  );
  await shot(page, 'branch-card-repo');
  await writeWorktree(roots.webhooks, {});
  await expect(branch).toHaveCount(0);

  // A click on the branch opens the thread, as anywhere else on the card; its banner's button,
  // named by the worktree, lists the worktree alone, as an item that does nothing.
  await writeWorktree(roots.webhooks, { ...worktree, set_at: new Date().toISOString() });
  await branch.click();
  await expect(banner(page)).toContainText(THREADS.webhooks.topic, { timeout: 30_000 });
  await expect(prButton(page)).toHaveAttribute('aria-label', 'Worktree');
  await expect(prButton(page)).toHaveText('');
  const items = await openPrMenu(page);
  await expect(items).toHaveCount(1);
  await expect(items.first()).toHaveAttribute('aria-disabled', 'true');
  await expect(items.first()).toContainText(worktree.path);
  await expect(page.getByText(THREADS.webhooks.replies[1][1], { exact: true })).toBeVisible();
  await shot(page, 'branch-menu', { keepPointer: true });
  await page.keyboard.press('Escape');

  await writeWorktree(roots.webhooks, {});
  await expect(prButton(page)).toHaveCount(0);
  expect(await page.evaluate(() => 'mrprSamePage' in window)).toBe(true);
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test("a viewer who can write merges the panel's pull request with two clicks", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const writes: Write[] = [];
  const unanswered = await stubGitHub(page, writes);
  const warnings = listenerWarnings(page);
  await openRoom(page);
  const { tokenEndpoint } = PULLS;
  await expectChips(cardChips(page, roots.sessions), THREADS.sessions.pulls);
  await cardChips(page, roots.sessions, tokenEndpoint).click();
  await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(tokenEndpoint.title, {
    timeout: 30_000,
  });
  const merge = panel(page).getByRole('button', { name: 'Squash and merge', exact: true });
  await expect(merge).toBeVisible({ timeout: 30_000 });
  await expect(
    panel(page).getByRole('button', { name: 'Open checks: All checks have passed' })
  ).toBeVisible();
  await expect(panel(page).getByText(/^Loading/)).toHaveCount(0);
  await shot(page, 'actions-open');

  // The menu: the merge methods, the first chosen, then Close and Refresh.
  await panel(page).getByRole('button', { name: 'More actions' }).click();
  const menu = page.getByRole('menu', { name: 'More actions' });
  await expect(menu.getByRole('menuitemradio')).toHaveText([
    'Squash and merge',
    'Merge',
    'Rebase and merge',
  ]);
  await expect(
    menu.getByRole('menuitemradio', { name: 'Squash and merge', exact: true })
  ).toHaveAttribute('aria-checked', 'true');
  await shot(page, 'actions-menu', { keepPointer: true });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // The first click arms the button, which goes back after 3 s without a second.
  await merge.click();
  const confirm = panel(page).getByRole('button', { name: 'Confirm merge?' });
  await expect(confirm).toBeVisible();
  await shot(page, 'actions-confirm', { keepPointer: true });
  await expect(merge).toBeVisible({ timeout: 10_000 });
  expect(writes).toEqual([]);

  // Two clicks merge, with the head the panel shows, and the refetch shows it merged.
  await merge.click();
  await confirm.click();
  await expect(panel(page).locator('.mrpr-badge-state')).toHaveText('Merged', { timeout: 30_000 });
  expect(writes).toEqual([
    {
      method: 'PUT',
      pathname: `/repos/acme/${tokenEndpoint.repo}/pulls/${tokenEndpoint.number}/merge`,
      body: { merge_method: 'squash', sha: headSha(tokenEndpoint) },
    },
  ]);
  await expect(merge).toHaveCount(0);
  // A screen reader heard the merge, which the line does not show; and the focus, which the
  // button that is gone had, is on More actions, not lost to the page.
  const status = panel(page).getByRole('status');
  await expect(status).toHaveText('Pull request merged');
  await expect(status).toHaveClass('mrpr-sr-only');
  await expect(panel(page).getByRole('button', { name: 'More actions' })).toBeFocused();
  await shot(page, 'actions-merged');

  // The merged pull request's branch goes only after the dialog's own button; Cancel sends nothing.
  await panel(page).getByRole('button', { name: 'More actions' }).click();
  await menu.getByRole('menuitem', { name: 'Delete branch' }).click();
  const dialog = page.getByRole('dialog', { name: `Delete branch ${tokenEndpoint.branch}?` });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    `This deletes ${tokenEndpoint.branch} from acme/${tokenEndpoint.repo} on GitHub.`
  );
  await shot(page, 'actions-delete-dialog');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes.map(({ method }) => method)).toEqual(['PUT']);

  // The dialog's own button deletes the branch, only where the pull request left it, and the
  // menu offers the branch no more once it is gone.
  await panel(page).getByRole('button', { name: 'More actions' }).click();
  await menu.getByRole('menuitem', { name: 'Delete branch' }).click();
  await dialog.getByRole('button', { name: 'Delete branch' }).click();
  await expect(panel(page).getByText('Branch deleted')).toBeVisible({ timeout: 30_000 });
  expect(writes.slice(1).map(({ method, pathname }) => `${method} ${pathname}`)).toEqual([
    'POST /graphql',
  ]);
  expect((writes[1].body as { variables: unknown }).variables).toEqual({
    input: {
      repositoryId: repositoryId(tokenEndpoint),
      refUpdates: [
        {
          name: `refs/heads/${tokenEndpoint.branch}`,
          beforeOid: headSha(tokenEndpoint),
          afterOid: '0'.repeat(40),
        },
      ],
    },
  });
  await panel(page).getByRole('button', { name: 'More actions' }).click();
  await expect(menu.getByRole('menuitem', { name: 'Refresh' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Delete branch' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

/** Opens the side panel on the token endpoint's pull request, from its chip on the thread's card. */
const openTokenEndpoint = async (page: Page) => {
  const { tokenEndpoint } = PULLS;
  await expectChips(cardChips(page, roots.sessions), THREADS.sessions.pulls);
  await cardChips(page, roots.sessions, tokenEndpoint).click();
  await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(tokenEndpoint.title, {
    timeout: 30_000,
  });
  await expect(panel(page).getByRole('button', { name: 'More actions' })).toBeVisible({
    timeout: 30_000,
  });
};

test("a merge GitHub refuses shows GitHub's reason under the header", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const { tokenEndpoint } = PULLS;
  const path = `/repos/acme/${tokenEndpoint.repo}/pulls/${tokenEndpoint.number}/merge`;
  const reason = 'Head branch was modified. Review and try the merge again.';
  const writes: Write[] = [];
  const unanswered = await stubGitHub(page, writes, { refuse: { [`PUT ${path}`]: reason } });
  const warnings = listenerWarnings(page);
  await openRoom(page);
  await openTokenEndpoint(page);
  const merge = panel(page).getByRole('button', { name: 'Squash and merge', exact: true });
  await merge.click();
  await panel(page).getByRole('button', { name: 'Confirm merge?' }).click();
  const result = panel(page).locator('.mrpr-action-result');
  await expect(result).toContainText(reason, { timeout: 30_000 });
  await expect(result).toContainText('Could not merge this pull request');
  await expect(result).toHaveAttribute('role', 'status');
  await shot(page, 'actions-refused');
  expect(writes.map(({ method, pathname }) => `${method} ${pathname}`)).toEqual([`PUT ${path}`]);
  // Still open, so Merge is offered again, with the focus it kept while the merge ran, and the
  // line goes with its Dismiss.
  await expect(merge).toBeEnabled();
  await expect(merge).toBeFocused();
  await result.getByRole('button', { name: 'Dismiss' }).click();
  await expect(result).toHaveCount(0);
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test('the merge method chosen in the menu names Merge, and holds for the next pull request and the next page load', async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const writes: Write[] = [];
  const unanswered = await stubGitHub(page, writes);
  const warnings = listenerWarnings(page);
  await openRoom(page);
  await openTokenEndpoint(page);
  const more = panel(page).getByRole('button', { name: 'More actions' });
  const menu = page.getByRole('menu', { name: 'More actions' });
  await expect(
    panel(page).getByRole('button', { name: 'Squash and merge', exact: true })
  ).toBeVisible();
  await more.click();
  await menu.getByRole('menuitemradio', { name: 'Merge', exact: true }).click();
  await expect(menu).toHaveCount(0);
  const merge = panel(page).getByRole('button', { name: 'Merge', exact: true });
  await expect(merge).toBeVisible();
  await more.click();
  await expect(menu.getByRole('menuitemradio', { name: 'Merge', exact: true })).toHaveAttribute(
    'aria-checked',
    'true'
  );
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // The thread's other pull request, whose checks still run, auto-merges with it.
  await (await openPrMenu(page)).nth(0).click();
  await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(PULLS.sessionStore.title);
  await expect(panel(page).getByRole('button', { name: 'Auto-merge (merge)' })).toBeVisible({
    timeout: 30_000,
  });

  // And after the page loads again.
  await page.goto(`/home/${encodeURIComponent(roomId)}`);
  await expect(card(page, roots.sessions)).toBeVisible({ timeout: 120_000 });
  await openTokenEndpoint(page);
  await expect(merge).toBeVisible();
  expect(writes).toEqual([]);
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test('a pull request closed with two clicks reopens from the menu', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const { tokenEndpoint } = PULLS;
  const writes: Write[] = [];
  const unanswered = await stubGitHub(page, writes);
  const warnings = listenerWarnings(page);
  await openRoom(page);
  await openTokenEndpoint(page);
  const more = panel(page).getByRole('button', { name: 'More actions' });
  const menu = page.getByRole('menu', { name: 'More actions' });
  const badge = panel(page).locator('.mrpr-badge-state');
  const merge = panel(page).getByRole('button', { name: 'Squash and merge', exact: true });
  const pull = `/repos/acme/${tokenEndpoint.repo}/pulls/${tokenEndpoint.number}`;

  await more.click();
  await menu.getByRole('menuitem', { name: 'Close pull request' }).click();
  expect(writes).toEqual([]);
  await menu.getByRole('menuitem', { name: 'Confirm close?' }).click();
  await expect(badge).toHaveText('Closed', { timeout: 30_000 });
  await expect(merge).toHaveCount(0);
  expect(writes).toEqual([{ method: 'PATCH', pathname: pull, body: { state: 'closed' } }]);
  await shot(page, 'actions-closed');

  await more.click();
  await menu.getByRole('menuitem', { name: 'Reopen pull request' }).click();
  // The menu's button has the focus back at once, while the action still runs.
  await expect(more).toBeFocused();
  await expect(badge).toHaveCount(0, { timeout: 30_000 });
  await expect(more).toBeFocused();
  await expect(merge).toBeVisible();
  expect(writes).toEqual([
    { method: 'PATCH', pathname: pull, body: { state: 'closed' } },
    { method: 'PATCH', pathname: pull, body: { state: 'open' } },
  ]);
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test("a branch behind its base updates from the base branch's warning", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const { tokenEndpoint } = PULLS;
  const pull = `/repos/acme/${tokenEndpoint.repo}/pulls/${tokenEndpoint.number}`;
  const writes: Write[] = [];
  const unanswered = await stubGitHub(page, writes, { behind: { [pull]: 2 } });
  const warnings = listenerWarnings(page);
  await openRoom(page);
  await openTokenEndpoint(page);
  const warning = panel(page).getByRole('button', { name: 'Warnings for main' });
  await warning.click();
  await expect(page.getByText(`${tokenEndpoint.branch} is 2 commits behind main`)).toBeVisible();
  await shot(page, 'actions-behind', { keepPointer: true });
  await page.getByRole('button', { name: 'Update branch', exact: true }).click();
  // GitHub's answer names the new head, so the branch is updated.
  await expect(panel(page).getByText('Branch updated')).toBeVisible({ timeout: 30_000 });
  expect(writes.map(({ method, pathname }) => `${method} ${pathname}`)).toEqual(['POST /graphql']);
  expect((writes[0].body as { variables: unknown }).variables).toEqual({
    pullRequestId: pullId(tokenEndpoint),
    expectedHeadOid: headSha(tokenEndpoint),
    updateMethod: 'MERGE',
  });
  // The panel has the new head: the branch is up to date.
  await expect(warning).toHaveCount(0, { timeout: 30_000 });
  await shot(page, 'actions-updated');

  // And a merge sends that new head, not the old one, which GitHub would refuse.
  await panel(page).getByRole('button', { name: 'Squash and merge', exact: true }).click();
  await panel(page).getByRole('button', { name: 'Confirm merge?' }).click();
  await expect(panel(page).locator('.mrpr-badge-state')).toHaveText('Merged', { timeout: 30_000 });
  expect(writes[1]).toEqual({
    method: 'PUT',
    pathname: `${pull}/merge`,
    body: { merge_method: 'squash', sha: updatedSha(tokenEndpoint) },
  });
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test('an update GitHub has not made yet is only requested, and Refresh shows it once made', async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const { tokenEndpoint } = PULLS;
  const pull = `/repos/acme/${tokenEndpoint.repo}/pulls/${tokenEndpoint.number}`;
  const writes: Write[] = [];
  const unanswered = await stubGitHub(page, writes, { behind: { [pull]: 2 }, lateUpdate: true });
  const warnings = listenerWarnings(page);
  await openRoom(page);
  await openTokenEndpoint(page);
  const warning = panel(page).getByRole('button', { name: 'Warnings for main' });
  await warning.click();
  await page.getByRole('button', { name: 'Update with rebase', exact: true }).click();
  // GitHub's answer names the head the panel has, and the read after it still has that head:
  // the line does not claim the branch is rebased, and the branch still shows as behind.
  const result = panel(page).locator('.mrpr-action-result');
  await expect(result).toHaveText('Branch rebase requested', { timeout: 30_000 });
  await expect(panel(page).getByText('Branch rebased')).toHaveCount(0);
  expect((writes[0].body as { variables: unknown }).variables).toEqual({
    pullRequestId: pullId(tokenEndpoint),
    expectedHeadOid: headSha(tokenEndpoint),
    updateMethod: 'REBASE',
  });
  await expect(warning).toBeVisible();
  await shot(page, 'actions-update-requested', { keepPointer: true });
  await page.keyboard.press('Escape');

  // GitHub has made the commit by the next read, which Refresh asks for.
  await panel(page).getByRole('button', { name: 'More actions' }).click();
  await page
    .getByRole('menu', { name: 'More actions' })
    .getByRole('menuitem', { name: 'Refresh' })
    .click();
  await expect(warning).toHaveCount(0, { timeout: 30_000 });
  expect(writes).toHaveLength(1);
  expect(unanswered).toEqual([]);
  expect(warnings).toEqual([]);
});

test("on a phone the panel's header has the controls", async ({ browser, baseURL }) => {
  test.setTimeout(4 * 60_000);
  const context = await browser.newContext({ baseURL, ...PHONE_CONTEXT });
  const page = await context.newPage();
  try {
    const unanswered = await stubGitHub(page);
    const warnings = listenerWarnings(page);
    await openRoom(page);
    await expectChips(cardChips(page, roots.sessions), [PULLS.sessionStore]);
    await cardChips(page, roots.sessions, PULLS.sessionStore).click();
    await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(PULLS.sessionStore.title, {
      timeout: 30_000,
    });
    await expect(panel(page).getByRole('button', { name: 'Auto-merge (squash)' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(panel(page).getByRole('button', { name: 'More actions' })).toBeVisible();
    await expect(panel(page).getByText(/^Loading/)).toHaveCount(0);
    await shot(page, 'actions-phone');
    expect(unanswered).toEqual([]);
    expect(warnings).toEqual([]);
  } finally {
    await context.close();
  }
});

// An invented description long enough to scroll the panel on a phone.
const LONG_BODY = [
  '## Why',
  'A deploy drops every session held in Postgres, so each person signs in again.',
  'The [migration plan](https://example.org/plan) lists the steps.',
  '## What changed',
  ...Array.from({ length: 30 }, (_, index) => `- Step ${index + 1} of the move to the new store.`),
  '## How to test',
  'Run the session tests, then restart the server and check that a session survives it.',
  '## Notes',
  'The fallback stays until the cache is warm after a deploy.',
].join('\n\n');

/** The box that scrolls the panel: `.mrpr-panel-body` below the top bar. */
const scrollPanel = (page: Page, top: number) =>
  panel(page)
    .locator('.mrpr-panel-body')
    .evaluate((body, to) => {
      body.scrollTo({ top: to });
      return body.scrollTop;
    }, top);

test('on a phone the header scrolls away under a bar that brings it back', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(4 * 60_000);
  const context = await browser.newContext({ baseURL, ...PHONE_CONTEXT });
  const page = await context.newPage();
  const body = PULLS.sessionStore.body;
  PULLS.sessionStore.body = LONG_BODY;
  try {
    await stubGitHub(page);
    const phoneExtraPatch = (prefix: string) =>
      `@@ -0,0 +1,45 @@\n${Array.from({ length: 45 }, (_, i) => `+export const ${prefix}${i + 1} = ${i + 1};`).join('\n')}`;
    const phoneFiles = [
      ZOOM_FILE,
      {
        filename: 'worker/queue.ts',
        status: 'added',
        additions: 45,
        deletions: 0,
        patch: phoneExtraPatch('queueStep'),
      },
      {
        filename: 'worker/runner.ts',
        status: 'added',
        additions: 45,
        deletions: 0,
        patch: phoneExtraPatch('runnerStep'),
      },
    ];
    await page.route(
      (url) =>
        url.hostname === 'api.github.com' &&
        url.pathname === `${pullPath(PULLS.sessionStore)}/files`,
      (route) => route.fulfill({ headers: CORS, json: phoneFiles })
    );
    await openRoom(page);
    await cardChips(page, roots.sessions, PULLS.sessionStore).click();
    const title = panel(page).locator('.mrpr-panel-title');
    await expect(title).toHaveText(PULLS.sessionStore.title, { timeout: 30_000 });
    // The room draws no title row: the panel's own top row, with its Close, is its top.
    await expect(panel(page).locator('header')).toHaveCount(0);
    await expect(
      panel(page).getByRole('button', { name: 'Close pull request panel' })
    ).toBeVisible();
    const details = panel(page).getByRole('button', {
      name: `Show details of pull request #${PULLS.sessionStore.number}: ${PULLS.sessionStore.title}`,
    });
    await expect(details).toHaveCount(0);

    expect(await scrollPanel(page, 600)).toBeGreaterThan(0);
    await expect(details).toBeVisible();
    await expect(details).toContainText(`#${PULLS.sessionStore.number}`);
    // The tab bar stays right under the bar.
    const bar = await panel(page).locator('.mrpr-bar').boundingBox();
    const tabs = await panel(page).locator('.mrpr-tabbar').boundingBox();
    expect(Math.abs((tabs?.y ?? 0) - ((bar?.y ?? 0) + (bar?.height ?? 0)))).toBeLessThan(1.5);
    await expect(title).not.toBeInViewport();
    // A finger's target, all inside the box that scrolls: the bar's button, and More actions and
    // Close at the top row's top edge.
    expect(bar?.height).toBeGreaterThanOrEqual(44);
    expect((await details.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    for (const name of ['More actions', 'Close pull request panel']) {
      const box = await panel(page).getByRole('button', { name }).boundingBox();
      const hit = await page.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'),
        { x: (box?.x ?? 0) + (box?.width ?? 0) / 2, y: (bar?.y ?? 0) + 1 }
      );
      expect(hit).toBe(name);
    }

    // A link above what shows, brought into view as a collapsing comment brings itself
    // (`block: 'nearest'`), comes below the rows that stay.
    const plan = panel(page).getByRole('link', { name: 'migration plan' });
    await scrollPanel(page, 5_000);
    await expect(plan).not.toBeInViewport();
    await plan.evaluate((link) => link.scrollIntoView({ block: 'nearest' }));
    const tabsNow = await panel(page).locator('.mrpr-tabbar').boundingBox();
    const planBox = await plan.boundingBox();
    expect(planBox?.y ?? 0).toBeGreaterThanOrEqual((tabsNow?.y ?? 0) + (tabsNow?.height ?? 0) - 1);
    await scrollPanel(page, 600);

    await details.click();
    await expect(title).toBeInViewport({ timeout: 10_000 });
    await expect(details).toHaveCount(0);
    await expect(panel(page).getByRole('link', { name: 'acme/webapp' })).toBeVisible();

    // CI status stays visible in the tab bar across Summary, Timeline, and Code.
    const checks = panel(page)
      .locator('.mrpr-tabbar-end')
      .getByRole('button', { name: /^Open checks:/ });
    await expect(checks).toBeVisible();

    await panel(page).getByRole('tab', { name: 'Timeline' }).click();
    await expect(checks).toBeVisible();
    await expect(panel(page).locator('.mrpr-timeline-bar')).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Newest first' })).toBeVisible();

    // On the Code tab the header starts expanded and the stacked Files tree starts visible
    // inside CodeView's header with all folders collapsed.
    await panel(page).getByRole('tab', { name: 'Code' }).click();
    await expect(checks).toBeVisible();
    await expect(title).toBeVisible();
    await expect(details).toHaveCount(0);
    const hide = panel(page).getByRole('button', { name: 'Hide pull request details' });
    await expect(hide).toBeVisible();
    await expect(hide).toHaveAttribute('aria-expanded', 'true');
    const goToFiles = panel(page).getByRole('button', { name: 'Go to files', exact: true });
    await expect(goToFiles).toBeVisible();
    await expect(goToFiles).not.toHaveAttribute('aria-pressed');
    const sessionFolder = panel(page).getByRole('treeitem', { name: 'src / session' });
    await expect(sessionFolder).toBeVisible();
    await expect(sessionFolder).toHaveAttribute('aria-expanded', 'false');
    await expect(panel(page).getByRole('treeitem', { name: 'store.ts' })).toHaveCount(0);
    await expect(
      panel(page).locator('[data-line]').filter({ hasText: 'ttl = 3600' }).first()
    ).toBeVisible({ timeout: 30_000 });
    await shot(page, 'code-expanded');

    // Manual ^ collapse and expand in place.
    await hide.click();
    await expect(title).toBeHidden();
    await expect(details).toBeVisible();
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await shot(page, 'code-collapsed');

    await details.click();
    await expect(title).toBeVisible();
    await expect(hide).toBeVisible();

    // Expanding a folder reveals its files; choosing a later file scrolls the stacked tree out of
    // view and moves focus to the revealed diff, and Go to files returns focus to the active row.
    await sessionFolder.click();
    await expect(sessionFolder).toHaveAttribute('aria-expanded', 'true');
    await expect(panel(page).getByRole('treeitem', { name: 'store.ts' })).toBeVisible();
    const workerFolder = panel(page).getByRole('treeitem', { name: 'worker' });
    await workerFolder.click();
    await expect(workerFolder).toHaveAttribute('aria-expanded', 'true');
    const runnerRow = panel(page).getByRole('treeitem', { name: 'runner.ts' });
    await expect(runnerRow).toBeVisible();
    await runnerRow.click();
    await expect(sessionFolder).not.toBeInViewport();
    await expect(runnerRow).not.toBeFocused();
    const focusOnDiff = () =>
      panel(page)
        .locator('.mrpr-code-diffs')
        .evaluate(
          (diffs) =>
            diffs.contains(document.activeElement) &&
            !(
              diffs.querySelector('.mrpr-code-tree-stacked')?.contains(document.activeElement) ??
              false
            )
        );
    await expect.poll(focusOnDiff).toBe(true);
    await goToFiles.click();
    await expect(sessionFolder).toBeInViewport();
    await expect(runnerRow).toBeFocused();
    await expect
      .poll(() =>
        panel(page)
          .locator('.mrpr-code-tree-stacked file-tree-container')
          .evaluate((element) => element.shadowRoot?.activeElement?.getAttribute('role'))
      )
      .toBe('treeitem');

    // Keyboard activation (ArrowUp -> Enter) also moves focus out of the off-screen stacked tree
    // to the diff, and Go to files restores focus to that newly activated row.
    const queueRow = panel(page).getByRole('treeitem', { name: 'queue.ts' });
    await page.keyboard.press('ArrowUp');
    await expect(queueRow).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(queueRow).not.toBeFocused();
    await expect.poll(focusOnDiff).toBe(true);
    await goToFiles.click();
    await expect(sessionFolder).toBeInViewport();
    await expect(queueRow).toBeFocused();
  } finally {
    PULLS.sessionStore.body = body;
    await context.close();
  }
});

test("without a token, the GitHub account connected in MindRoom reads and merges through the room's MindRoom server", async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  const writes: Write[] = [];
  const unanswered = await stubGitHub(page, writes, { mindroom: MINDROOM });
  const fromPage: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith('https://api.github.com/')) fromPage.push(request.url());
  });
  // The deployment's MindRoom server, which the room has as it has a MindRoom agent.
  await page.route('**/config.json', async (route) => {
    const config = await (await route.fetch()).json();
    const mindroom = { ...config.mindroom, computers: { apiUrl: MINDROOM } };
    await route.fulfill({ json: { ...config, mindroom } });
  });
  await loginWithPassword(page, { homeserver: HOMESERVER, ...lead });
  await page.goto(`/home/${encodeURIComponent(roomId)}`);
  await expect(card(page, roots.sessions)).toBeVisible({ timeout: 120_000 });

  // The chips have their checks' marks, which need an account.
  const { tokenEndpoint } = PULLS;
  await expectChips(cardChips(page, roots.sessions), THREADS.sessions.pulls);
  await cardChips(page, roots.sessions, tokenEndpoint).click();
  await expect(panel(page).locator('.mrpr-panel-title')).toHaveText(tokenEndpoint.title, {
    timeout: 30_000,
  });
  await expect(panel(page).getByRole('button', { name: 'Forget token' })).toHaveCount(0);
  const merge = panel(page).getByRole('button', { name: 'Squash and merge', exact: true });
  await expect(merge).toBeVisible({ timeout: 30_000 });
  await expect(panel(page).getByText(/^Loading/)).toHaveCount(0);
  // Once it works the panel's body says nothing of it; More actions says as whom it goes.
  await expect(page.getByText(/through MindRoom/)).toHaveCount(0);
  await shot(page, 'mindroom-connected');
  await panel(page).getByRole('button', { name: 'More actions' }).click();
  const menu = page.getByRole('menu', { name: 'More actions' });
  await expect(menu.getByText(`Signed in as ${CONNECTED_LOGIN} through MindRoom`)).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Use a token in this browser' })).toBeVisible();
  await shot(page, 'mindroom-connected-menu');
  await page.keyboard.press('Escape');

  await merge.click();
  await panel(page).getByRole('button', { name: 'Confirm merge?' }).click();
  await expect(panel(page).locator('.mrpr-badge-state')).toHaveText('Merged', { timeout: 30_000 });
  expect(writes).toEqual([
    {
      method: 'PUT',
      pathname: `/repos/acme/${tokenEndpoint.repo}/pulls/${tokenEndpoint.number}/merge`,
      body: { merge_method: 'squash', sha: headSha(tokenEndpoint) },
    },
  ]);
  // Every request went through MindRoom: the page itself asked GitHub nothing.
  expect(fromPage).toEqual([]);
  expect(unanswered).toEqual([]);
});

const noteFiles = (pushed: boolean) => [
  {
    filename: 'garden/fern.ts',
    sha: '1'.repeat(40),
    status: 'modified',
    additions: 2,
    deletions: 1,
    patch: `@@ -4 +4,2 @@\n-oldFern();\n+${pushed ? 'pruneFern' : 'plantFern'}();\n+waterFern();`,
  },
  {
    filename: 'garden/moss.ts',
    sha: '2'.repeat(40),
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: [
      '@@ -8,43 +8,43 @@',
      '-oldMoss();',
      '+plantMoss();',
      ...Array.from({ length: 42 }, (_, i) => ` tendTray(${i + 1});`),
    ].join('\n'),
  },
];

const stubNoteDiff = async (page: Page) => {
  const writes: Write[] = [];
  const unanswered = await stubGitHub(page, writes);
  const pull = PULLS.sessionStore;
  const url = `https://api.github.com${pullPath(pull)}`;
  let pushed = false;
  const pushedTitle = `${pull.title} (updated)`;
  await page.route(url, (route) =>
    route.fulfill({
      headers: CORS,
      json: pushed ? { ...apiPull(pull, updatedSha(pull)), title: pushedTitle } : apiPull(pull),
    })
  );
  let filesReady: Promise<void> | undefined;
  await page.route(`${url}/files?**`, async (route) => {
    await filesReady;
    await route.fulfill({
      headers: CORS,
      json: noteFiles(pushed).map((file) => ({
        ...file,
        contents_url: `https://api.github.com/repos/acme/${pull.repo}/contents/${file.filename}?ref=${pushed ? updatedSha(pull) : headSha(pull)}`,
      })),
    });
  });
  const openCode = async () => {
    await cardChips(page, roots.sessions, pull).click();
    await panel(page).getByRole('tab', { name: 'Code' }).click();
  };
  return {
    writes,
    unanswered,
    openCode,
    push: () => {
      pushed = true;
      let resume!: () => void;
      filesReady = new Promise<void>((resolve) => {
        resume = resolve;
      });
      return resume;
    },
    sha: headSha(pull),
    pushedSha: updatedSha(pull),
    pushedTitle,
  };
};

test('keeps the filename and an accessible Add note action in a narrow diff', async ({ page }) => {
  const { openCode } = await stubNoteDiff(page);
  await openRoom(page);
  await openCode();
  const code = panel(page);
  const resize = page.getByRole('separator', { name: /Resize pull request/i });
  await resize.press('Home');
  await resize.press('ArrowLeft');
  await expect(resize).toHaveAttribute('aria-valuenow', '220');
  const diff = code.locator('.mrpr-diff-view');
  const width = () => diff.evaluate((element) => element.clientWidth);
  await expect.poll(width).toBeLessThanOrEqual(250);
  expect(await width()).toBeGreaterThanOrEqual(190);
  const add = code.getByRole('button', { name: 'Add note for garden/fern.ts' });
  await expect(add).toBeVisible();
  const title = diff.locator('[data-title]').filter({ hasText: 'fern.ts' }).first();
  await expect
    .poll(() =>
      title.evaluate((element) => {
        const text = element.querySelector('bdi')!.firstChild!;
        const end = text.textContent!.length;
        const basename = document.createRange();
        basename.setStart(text, end - 'fern.ts'.length);
        basename.setEnd(text, end);
        const ellipsis = parseFloat(getComputedStyle(element).fontSize);
        return element.clientWidth - basename.getBoundingClientRect().width - ellipsis;
      })
    )
    .toBeGreaterThanOrEqual(0);
  await expect(add.getByText('Add note')).toBeHidden();
  expect((await add.boundingBox())?.width).toBeGreaterThanOrEqual(32);
  await shot(page, 'b2-narrow-panel');
  await add.click();
  await expect(code.getByRole('form', { name: 'Add note' })).toBeVisible();
});

test('persists local diff notes, preserves their quotes after a push, and sends one composer batch', async ({
  page,
}) => {
  test.setTimeout(3 * 60_000);
  const { openCode, push, sha, pushedSha, pushedTitle, writes, unanswered } =
    await stubNoteDiff(page);
  await openRoom(page);
  await openCode();
  const code = panel(page);
  const fernNote = 'Document the fern watering interval.';
  const mossNote = 'Is daily misting enough for moss?';
  const editedMossNote = 'Try misting the moss every other day.';
  const pendingNote = 'Label the planting step.';
  const freshNote = 'Label the pruning step.';
  const fernMeta = code.locator('.mrpr-file-meta').filter({
    has: page.getByRole('button', { name: 'Add note for garden/fern.ts' }),
  });
  const addFern = fernMeta.getByRole('button', { name: 'Add note for garden/fern.ts' });
  await fernMeta.getByRole('checkbox', { name: 'Viewed' }).focus();
  await page.keyboard.press('Tab');
  await expect(addFern).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(code.getByRole('textbox', { name: 'Start line' })).toBeFocused();
  await page.keyboard.press('Tab');
  const end = code.getByRole('textbox', { name: 'End line' });
  await expect(end).toBeFocused();
  await end.fill('5');
  await code.getByRole('textbox', { name: 'Note', exact: true }).fill(fernNote);
  await code.getByRole('button', { name: 'Save local note' }).click();
  await expect(addFern).toBeFocused();

  // Hover a real Pierre line number, then use its shadow-DOM gutter button.
  await code.locator('[data-column-number="8"][data-line-type="change-deletion"]').hover();
  await code.locator('[data-utility-button]').click();
  const noteInput = code.getByRole('textbox', { name: 'Note', exact: true });
  await expect(noteInput).toBeFocused();
  await noteInput.fill(mossNote);
  await code.getByRole('tab', { name: 'Summary' }).click();
  await expect(noteInput).toHaveCount(0);
  await code.getByRole('tab', { name: 'Code' }).click();
  await expect(noteInput).toHaveValue(mossNote);
  await expect(code.locator('.mrpr-annotation').getByText(fernNote)).toBeVisible();
  await shotBothThemes(page, 'b2-desktop-editor');
  await code.getByRole('button', { name: 'Save local note' }).click();
  await expect(code.locator('.mrpr-annotation').getByText(fernNote)).toBeVisible();
  await expect(code.locator('.mrpr-annotation').getByText(mossNote)).toBeVisible();

  await code.getByRole('button', { name: 'Close pull request panel' }).click();
  await page.goto(`/home/${encodeURIComponent(roomId)}`);
  await openCode();
  await expect(code.getByRole('button', { name: 'Add 2 notes to composer' })).toBeEnabled();
  await expect(code.locator('.mrpr-annotation').getByText(fernNote)).toBeVisible();
  await expect(code.locator('.mrpr-annotation').getByText(mossNote)).toBeVisible();

  const editMoss = code
    .locator('.mrpr-annotation')
    .filter({ hasText: mossNote })
    .getByRole('button', { name: 'Edit note' });
  await editMoss.click();
  await noteInput.fill(editedMossNote);
  await code.getByRole('button', { name: 'Save local note' }).click();
  await expect(
    code
      .locator('.mrpr-annotation')
      .filter({ hasText: editedMossNote })
      .getByRole('button', { name: 'Edit note' })
  ).toBeFocused();

  const diff = code.locator('.mrpr-diff-view');
  await diff.evaluate((element) => {
    element.dataset.pushCheck = 'original';
  });
  const folder = code.getByRole('treeitem', { name: 'garden', exact: true });
  // The stacked tree starts collapsed; keep it expanded to distinguish persistence from reset.
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
  await folder.click();
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  const readScroll = () => diff.evaluate((element) => element.scrollTop);
  await diff.evaluate((element) => element.scrollTo({ top: 96, behavior: 'instant' }));
  await expect.poll(readScroll).toBeGreaterThanOrEqual(90);
  const beforePush = await readScroll();
  const expectScrollHeld = async () =>
    expect(Math.abs((await readScroll()) - beforePush)).toBeLessThanOrEqual(3);
  const resume = push();
  await code.getByRole('button', { name: 'More actions' }).click();
  await page
    .getByRole('menu', { name: 'More actions' })
    .getByRole('menuitem', { name: 'Refresh' })
    .click();
  try {
    await expect(code.getByText(pushedTitle, { exact: true })).toBeVisible();
    await expect(addFern).toBeEnabled();
    await expect(diff).toHaveAttribute('data-push-check', 'original');
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
    await expectScrollHeld();
    await addFern.click();
    await expect(
      code.getByRole('form', { name: 'Add note' }).getByText(sha, { exact: true })
    ).toBeVisible();
    await noteInput.fill(pendingNote);
    await code.getByRole('button', { name: 'Save local note' }).click();
    // Note creation can scroll the row; check the refetch from the same nonzero position.
    await diff.evaluate(
      (element, top) => element.scrollTo({ top, behavior: 'instant' }),
      beforePush
    );
    await expectScrollHeld();
  } finally {
    resume();
  }
  await expect(code.locator('[data-line]').filter({ hasText: 'pruneFern();' })).toBeVisible();
  await expect(diff).toHaveAttribute('data-push-check', 'original');
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  await expect(addFern).toBeEnabled();
  await expectScrollHeld();
  const notesBar = code.getByRole('region', { name: 'Local diff notes' });
  await expect(notesBar.getByText(fernNote)).toBeVisible();
  await expect(notesBar.getByText(sha).first()).toBeVisible();
  await expect(notesBar.locator('pre').first()).toHaveText(/plantFern\(\);\s+waterFern\(\);/);
  await expect(code.locator('.mrpr-annotation').getByText(fernNote)).toHaveCount(0);
  await expect(code.locator('.mrpr-annotation').getByText(editedMossNote)).toBeVisible();
  await expect(notesBar.getByText(editedMossNote)).toHaveCount(0);
  await expect(notesBar.getByText(pendingNote)).toBeVisible();
  await shot(page, 'b2-notes-after-push');
  await addFern.click();
  await expect(
    code.getByRole('form', { name: 'Add note' }).getByText(pushedSha, { exact: true })
  ).toBeVisible();
  await noteInput.fill(freshNote);
  await code.getByRole('button', { name: 'Save local note' }).click();
  await expect(code.locator('.mrpr-annotation').getByText(freshNote)).toBeVisible();

  const sent: { body?: string; 'm.relates_to'?: unknown }[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'PUT' &&
      new URL(request.url()).pathname.includes('/send/m.room.message/')
    ) {
      const content = request.postDataJSON();
      if (typeof content?.body === 'string' && content.body.includes(fernNote)) sent.push(content);
    }
  });
  await code.getByRole('button', { name: 'Add 4 notes to composer' }).click();
  const thread = page.getByTestId('thread-column');
  const composer = thread.locator('[data-editable-name="RoomInput"]');
  await expect(composer).toBeFocused();
  const paragraphs = composer.locator(':scope > [data-slate-node="element"]');
  await expect(paragraphs).toContainText([
    '### ` garden/fern.ts `',
    'Lines: 4-5 (RIGHT)',
    `Commit: ${sha} (PR diff)`,
    '```',
    'plantFern();',
    'waterFern();',
    '```',
    `> ${fernNote}`,
    '### ` garden/moss.ts `',
    'Lines: 8 (LEFT)',
    `Commit: ${sha} (PR diff)`,
    '```',
    'oldMoss();',
    '```',
    `> ${editedMossNote}`,
    '### ` garden/fern.ts `',
    'Lines: 4 (RIGHT)',
    `Commit: ${sha} (PR diff)`,
    '```',
    'plantFern();',
    '```',
    `> ${pendingNote}`,
    '### ` garden/fern.ts `',
    'Lines: 4 (RIGHT)',
    `Commit: ${pushedSha} (PR diff)`,
    '```',
    'pruneFern();',
    '```',
    `> ${freshNote}`,
  ]);
  expect(sent).toHaveLength(0);
  await shot(page, 'b2-composer');
  await thread.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect
    .poll(() => sent)
    .toEqual([
      expect.objectContaining({
        body: expect.stringContaining(`> ${freshNote}`),
        'm.relates_to': expect.objectContaining({ rel_type: 'm.thread', event_id: roots.sessions }),
      }),
    ]);
  await expect(notesBar).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(unanswered).toEqual([]);
});

test('opens the header note editor for a dragged or shift-clicked desktop range', async ({
  page,
}) => {
  const { openCode, sha } = await stubNoteDiff(page);
  await openRoom(page);
  await openCode();
  const code = panel(page);
  const number = (line: number) => code.locator(`[data-column-number="${line}"]`);
  const selected = code.locator('[data-column-number][data-selected-line]');
  const expectSelected = async (lines: number[]) =>
    expect
      .poll(() =>
        selected.evaluateAll((rows) =>
          rows.map((row) => Number(row.getAttribute('data-column-number')))
        )
      )
      .toEqual(lines);
  const add = code.getByRole('button', { name: 'Add note for garden/moss.ts' });
  const form = code.getByRole('form', { name: 'Add note' });
  // Aim left of Pierre's hover utility; locator actions resolve the gutter after scrolling.
  const position = { x: 7, y: 9 };
  const expected: string[] = [];
  for (const [gesture, start, end] of [
    ['drag', 11, 13],
    ['shift-click', 12, 14],
  ] as const) {
    const lines = [start, start + 1, end];
    await number(end).hover({ position });
    if (gesture === 'drag') {
      await number(start).hover({ position });
      await page.mouse.down();
      try {
        await expectSelected([start]);
        await number(end).hover({ position });
      } finally {
        await page.mouse.up();
      }
    } else {
      await number(start).click({ position });
      await expectSelected([start]);
      await number(end).click({ modifiers: ['Shift'], position });
    }
    await expectSelected(lines);
    await add.click();
    await expect(form.getByRole('textbox', { name: 'Start line' })).toHaveValue(String(start));
    await expect(form.getByRole('textbox', { name: 'End line' })).toHaveValue(String(end));
    await expect(form.getByRole('combobox', { name: 'Side' })).toHaveValue('RIGHT');
    await form.getByRole('textbox', { name: 'Note', exact: true }).fill(`Selected by ${gesture}.`);
    await form.getByRole('button', { name: 'Save local note' }).click();
    if (expected.length) expected.push('');
    expected.push(
      '### ` garden/moss.ts `',
      `Lines: ${start}-${end} (RIGHT)`,
      `Commit: ${sha} (PR diff)`,
      '',
      '```',
      ...lines.map((line) => `tendTray(${line - 8});`),
      '```',
      '',
      `> Selected by ${gesture}.`
    );
  }
  await code.getByRole('button', { name: 'Add 2 notes to composer' }).click();
  const composer = page.getByTestId('thread-column').locator('[data-editable-name="RoomInput"]');
  const paragraphs = composer.locator(':scope > [data-slate-node="element"]');
  await expect
    .poll(() =>
      paragraphs.evaluateAll((rows) => rows.map((row) => row.textContent!.replace(/\uFEFF/g, '')))
    )
    .toEqual(expected);
});

test('on a phone a touch selection opens the same range editor and Copy preserves the note', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(3 * 60_000);
  const context = await browser.newContext({ baseURL, ...PHONE_CONTEXT });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          if (sessionStorage.getItem('reject-copy-test')) throw new Error('Clipboard denied');
          sessionStorage.setItem('copied-test', text);
        },
      },
    });
  });
  const page = await context.newPage();
  try {
    const { openCode, writes, sha } = await stubNoteDiff(page);
    await openRoom(page);
    await openCode();
    const code = panel(page);
    const number = code.locator('[data-column-number="5"]');
    await expect(number).toBeVisible();
    await shot(page, 'b2-phone-add');
    await number.tap();
    const selection = code.getByRole('button', { name: 'Add note for garden/fern.ts' });
    await expect(selection).toBeEnabled();
    await shot(page, 'b2-phone-selection');
    await selection.tap();
    const start = code.getByRole('textbox', { name: 'Start line' });
    await expect(start).toHaveValue('5');
    await expect(code.getByRole('textbox', { name: 'End line' })).toHaveValue('5');
    await start.fill('4');
    await code
      .getByRole('textbox', { name: 'Note', exact: true })
      .fill('Check the first two lines.');
    await code.getByRole('button', { name: 'Save local note' }).tap();
    await expect(code.getByRole('button', { name: 'Add 1 note to composer' })).toBeDisabled();
    await expect(code.getByText(/panel covers the thread composer/)).toBeVisible();
    const manualCopy = [
      '### ` garden/fern.ts `',
      'Lines: 4-5 (RIGHT)',
      `Commit: ${sha} (PR diff)`,
      '',
      '```',
      'plantFern();',
      'waterFern();',
      '```',
      '',
      '> Check the first two lines.',
    ].join('\n');
    await page.evaluate(() => sessionStorage.setItem('reject-copy-test', 'true'));
    await code.getByRole('button', { name: 'Copy notes' }).tap();
    const fallback = code.getByRole('textbox', { name: 'Notes to copy' });
    await expect(fallback).toHaveValue(manualCopy);
    await expect(fallback).toHaveAttribute('readonly', '');
    await fallback.scrollIntoViewIfNeeded();
    await expect(fallback).toBeInViewport({ ratio: 0.99 });
    expect(
      await fallback.evaluate((element) =>
        [element, element.closest('.mrpr-notes-bar')!, document.documentElement].every(
          (node) => node.scrollWidth <= node.clientWidth
        )
      )
    ).toBe(true);
    await shotBothThemes(page, 'b2-phone-copy-failed');
    await fallback.tap();
    await expect(fallback).toBeFocused();
    expect(
      await fallback.evaluate((element: HTMLTextAreaElement) => {
        element.select();
        return element.value.slice(element.selectionStart, element.selectionEnd);
      })
    ).toBe(manualCopy);
    await page.evaluate(() => sessionStorage.removeItem('reject-copy-test'));
    await code.getByRole('button', { name: 'Copy notes' }).tap();
    await expect
      .poll(() => page.evaluate(() => sessionStorage.getItem('copied-test')))
      .toBe(manualCopy);
    await expect(fallback).toHaveCount(0);
    await expect(code.getByText('1 local note', { exact: true })).toBeVisible();
    await expect(
      code.locator('.mrpr-annotation').getByText('Check the first two lines.')
    ).toBeVisible();
    await shotBothThemes(page, 'b2-phone-copy');

    // Check that swiping a line number can still pan the diff, independent of the tap above.
    const diff = code.locator('.mrpr-diff-view');
    await number.scrollIntoViewIfNeeded();
    const beforeSwipe = await diff.evaluate((element) => element.scrollTop);
    const box = await number.boundingBox();
    expect(box).not.toBeNull();
    const x = Math.round(box!.x + box!.width / 2);
    const y = Math.round(box!.y + box!.height / 2);
    const touch = await context.newCDPSession(page);
    const dispatch = (type: 'touchStart' | 'touchMove' | 'touchEnd', offset = 0) =>
      touch.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x, y: y - offset }],
      });
    await dispatch('touchStart');
    for (const offset of [10, 30, 60, 100, 150]) await dispatch('touchMove', offset);
    await dispatch('touchEnd');
    await touch.detach();
    await expect
      .poll(() => diff.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(beforeSwipe + 30);
    expect(writes).toEqual([]);
  } finally {
    await context.close();
  }
});
