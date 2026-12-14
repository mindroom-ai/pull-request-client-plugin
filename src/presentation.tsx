// Ported from T3 Code (https://github.com/pingdotgg/t3code, apps/web/src/components/pullRequest/pullRequestIcons.tsx and pullRequestPresentation.tsx at 8ab427c6 (and 3a30b011c3)), MIT, Copyright (c) 2026 T3 Tools Inc. See NOTICE.
// How a pull request's state, author, diff counts and age look, shared by the card and the panel.
import { Children, isValidElement, useState, type CSSProperties, type ReactNode } from 'react';
import { usePluginTranslation } from '@mindroom/client-sdk/core';
import type { IconSrc } from 'folds';
import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleSlash,
  CircleX,
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
  OctagonX,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  isWorkflowApprovalCheck,
  type ChecksState,
  type Outcome,
  type Reviewer,
} from './detail/detail.logic';
import type { Actor, CheckStatus, PullRequest, PullRequestCheck } from './github';

// The Simple Icons GitHub mark (see NOTICE), on a 24-unit grid.
export const GITHUB_MARK_PATH =
  'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12';

// Inset to match the 20-unit artwork of the folds menu icons.
export const GitHubIcon: IconSrc = () => (
  <g transform="translate(2 2) scale(0.833333)">
    <path d={GITHUB_MARK_PATH} fill="currentColor" />
  </g>
);

export function GitHubMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" className={className}>
      <path d={GITHUB_MARK_PATH} fill="currentColor" />
    </svg>
  );
}

export const PULL_REQUEST_STATE_PRESENTATION = {
  open: {
    key: 'open',
    label: 'Open',
    toneClassName: 'mrpr-tone-open',
    Icon: GitPullRequestArrow,
  },
  draft: {
    key: 'draft',
    label: 'Draft',
    toneClassName: 'mrpr-tone-draft',
    Icon: GitPullRequestDraft,
  },
  closed: {
    key: 'closed',
    label: 'Closed',
    toneClassName: 'mrpr-tone-closed',
    Icon: GitPullRequestClosed,
  },
  merged: {
    key: 'merged',
    label: 'Merged',
    toneClassName: 'mrpr-tone-merged',
    Icon: GitMerge,
  },
} as const;

export type PullRequestStatePresentation =
  (typeof PULL_REQUEST_STATE_PRESENTATION)[keyof typeof PULL_REQUEST_STATE_PRESENTATION];

export function resolvePullRequestState(input: {
  state: PullRequest['state'];
  draft: boolean;
}): PullRequestStatePresentation {
  const key = input.state === 'open' && input.draft ? 'draft' : input.state;
  return PULL_REQUEST_STATE_PRESENTATION[key];
}

export type PullRequestStateKey = PullRequestStatePresentation['key'];

/**
 * The state of several pull requests together, as T3 Code's thread badge has it
 * (packages/source-control-core/src/shared/threadPullRequests.ts at 8cf97b5f): draft when every
 * one is a draft, open while any is open, merged when every one is merged, else closed.
 */
export function combinedPullRequestState(
  states: readonly PullRequestStateKey[]
): PullRequestStateKey | undefined {
  if (states.length === 0) return undefined;
  if (states.every((state) => state === 'draft')) return 'draft';
  if (states.some((state) => state === 'open' || state === 'draft')) return 'open';
  return states.every((state) => state === 'merged') ? 'merged' : 'closed';
}

/** The app's language, which numbers and relative times are formatted in. */
export function useLanguage(): string | undefined {
  return useTranslation().i18n.resolvedLanguage;
}

export function PullRequestActorAvatar({
  actor,
}: {
  actor: { login: string; avatarUrl: string | null } | null;
}) {
  const login = actor?.login ?? 'ghost';
  const avatarUrl = actor?.avatarUrl ?? null;
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  return avatarUrl === null || failedAvatarUrl === avatarUrl ? (
    <span aria-hidden className="mrpr-avatar">
      {login.slice(0, 1).toUpperCase()}
    </span>
  ) : (
    <img
      aria-hidden
      alt=""
      // Set before `src`, so the request for the image already sends no referrer.
      referrerPolicy="no-referrer"
      src={avatarUrl}
      loading="lazy"
      className="mrpr-avatar"
      onError={() => setFailedAvatarUrl(avatarUrl)}
    />
  );
}

export function PullRequestDiffStat({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  const language = useLanguage();
  if (additions === 0 && deletions === 0) return null;
  const format = new Intl.NumberFormat(language);
  return (
    <span className="mrpr-diffstat">
      <span className="mrpr-added">+{format.format(additions)}</span>
      <span className="mrpr-removed">-{format.format(deletions)}</span>
    </span>
  );
}

function separatorKey(segment: ReactNode): string {
  return `separator:${isValidElement(segment) ? String(segment.key) : String(segment)}`;
}

export function PullRequestMetaLine({ children }: { children: ReactNode }) {
  const segments = Children.toArray(children);
  return (
    <span className="mrpr-meta">
      {segments.flatMap((segment, index) =>
        index === 0
          ? segment
          : [
              <span aria-hidden className="mrpr-separator" key={separatorKey(segment)}>
                ·
              </span>,
              segment,
            ]
      )}
    </span>
  );
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400],
  ['month', 30 * 86_400],
  ['week', 7 * 86_400],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
];

/** "3 days ago" in `language`; an empty string for a timestamp that is no date. */
export function formatRelativeTime(
  timestamp: string,
  language: string | undefined,
  now = Date.now()
) {
  const time = Date.parse(timestamp);
  if (Number.isNaN(time)) return '';
  const seconds = Math.round((time - now) / 1000);
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  const [unit, size] = UNITS.find(([, size]) => Math.abs(seconds) >= size) ?? ['second', 1];
  return format.format(Math.round(seconds / size), unit);
}

/** A moment as its age, with the date itself as its tooltip; `label` wraps the age in a sentence. */
export function RelativeTime({
  timestamp,
  label,
}: {
  timestamp: string;
  label?: (relative: string) => string;
}) {
  const language = useLanguage();
  const relative = formatRelativeTime(timestamp, language);
  if (relative === '') return null;
  return (
    <time dateTime={timestamp} title={new Date(timestamp).toLocaleString(language)}>
      {label ? label(relative) : relative}
    </time>
  );
}

const CHECK_STATUS_PRESENTATION = {
  pending: { key: 'pending', Icon: LoaderCircle, toneClassName: 'mrpr-tone-warning mrpr-spin' },
  'action-required': {
    key: 'actionRequired',
    Icon: CircleDot,
    toneClassName: 'mrpr-tone-warning',
  },
  success: { key: 'success', Icon: CircleCheck, toneClassName: 'mrpr-tone-success' },
  failure: { key: 'failure', Icon: CircleX, toneClassName: 'mrpr-tone-failure' },
  cancelled: { key: 'cancelled', Icon: OctagonX, toneClassName: 'mrpr-tone-muted' },
  skipped: { key: 'skipped', Icon: CircleSlash, toneClassName: 'mrpr-tone-muted' },
  neutral: { key: 'neutral', Icon: CircleDashed, toneClassName: 'mrpr-tone-muted' },
} as const satisfies Record<CheckStatus, { key: string; Icon: unknown; toneClassName: string }>;

export function PullRequestCheckStatusIcon({ status }: { status: CheckStatus }) {
  const presentation = CHECK_STATUS_PRESENTATION[status];
  return (
    <presentation.Icon
      aria-hidden
      data-check-status={status}
      className={`mrpr-icon ${presentation.toneClassName}`}
    />
  );
}

/** What a check is doing, in words; a workflow run that waits for a click asks for approval. */
export function PullRequestCheckStatusLabel({
  check,
}: {
  check: Pick<PullRequestCheck, 'status' | 'url'>;
}) {
  const t = usePluginTranslation('pull-requests');
  const key = isWorkflowApprovalCheck(check)
    ? 'awaitingApproval'
    : CHECK_STATUS_PRESENTATION[check.status].key;
  return <>{t(`checkStatus.${key}`)}</>;
}

const CHECKS_STATE_PRESENTATION = {
  passing: { Icon: CircleCheck, toneClassName: 'mrpr-tone-success' },
  failing: { Icon: CircleX, toneClassName: 'mrpr-tone-failure' },
  pending: { Icon: CircleDot, toneClassName: 'mrpr-tone-warning' },
  skipped: { Icon: CircleSlash, toneClassName: 'mrpr-tone-muted' },
} as const satisfies Record<Exclude<ChecksState, 'none'>, unknown>;

/** The icon and tone of the checks taken together; the words are `checksState.<state>`. */
export function pullRequestChecksStatePresentation(state: Exclude<ChecksState, 'none'>) {
  return CHECKS_STATE_PRESENTATION[state];
}

const REVIEW_OUTCOME_PRESENTATION = {
  approved: {
    key: 'approved',
    Icon: CircleCheck,
    toneClassName: 'mrpr-tone-success',
    ringClassName: 'mrpr-ring-approved',
    badgeClassName: 'mrpr-badge-success',
  },
  'changes-requested': {
    key: 'changesRequested',
    Icon: CircleX,
    toneClassName: 'mrpr-tone-failure',
    ringClassName: 'mrpr-ring-changes-requested',
    badgeClassName: 'mrpr-badge-error',
  },
  dismissed: {
    key: 'dismissed',
    Icon: CircleDashed,
    toneClassName: 'mrpr-tone-muted',
    ringClassName: 'mrpr-ring-dismissed',
    badgeClassName: 'mrpr-badge-outline',
  },
} as const satisfies Record<Outcome, unknown>;

export function pullRequestReviewOutcomeToneClassName(outcome: Outcome): string {
  return REVIEW_OUTCOME_PRESENTATION[outcome].toneClassName;
}

/** The ring around a reviewer's avatar; a verdict on an earlier commit is a fainter mix. */
export function pullRequestReviewOutcomeRingClassName(outcome: Outcome, stale = false): string {
  const { ringClassName } = REVIEW_OUTCOME_PRESENTATION[outcome];
  return stale ? `${ringClassName} mrpr-ring-stale` : ringClassName;
}

/** "Approved" and the like, or for a verdict on an earlier commit, "Approved earlier changes". */
export function usePullRequestReviewOutcomeLabel(): (outcome: Outcome, stale?: boolean) => string {
  const t = usePluginTranslation('pull-requests');
  return (outcome, stale = false) =>
    t(
      `${stale ? 'reviewOutcomeStale' : 'reviewOutcome'}.${
        REVIEW_OUTCOME_PRESENTATION[outcome].key
      }`
    );
}

export function PullRequestReviewOutcomeIcon({
  outcome,
  className = '',
}: {
  outcome: Outcome;
  className?: string;
}) {
  const presentation = REVIEW_OUTCOME_PRESENTATION[outcome];
  return (
    <presentation.Icon
      aria-hidden
      className={`mrpr-icon ${presentation.toneClassName} ${className}`.trim()}
    />
  );
}

/** A glyph on the avatar's corner: a ring's color alone blends into a colorful bot's avatar. */
export function PullRequestReviewOutcomeAvatarBadge({
  outcome,
  stale = false,
}: {
  outcome: Outcome;
  stale?: boolean;
}) {
  const presentation = REVIEW_OUTCOME_PRESENTATION[outcome];
  return (
    <presentation.Icon
      aria-hidden
      strokeWidth={3}
      className={`mrpr-outcome-badge ${presentation.toneClassName}${
        stale ? ' mrpr-outcome-badge-stale' : ''
      }`}
    />
  );
}

/**
 * A reviewer as the panel and a hover card show them: their avatar, ringed and badged with their
 * verdict, and for screen readers their login and the verdict, or `pending` without one.
 */
export function PullRequestReviewerAvatar({
  reviewer: { actor, outcome, stale },
  title,
  pending,
}: {
  reviewer: Reviewer;
  title?: string;
  pending?: string;
}) {
  const t = usePluginTranslation('pull-requests');
  const outcomeLabel = usePullRequestReviewOutcomeLabel();
  return (
    <span
      className={`mrpr-reviewer${
        outcome ? ` ${pullRequestReviewOutcomeRingClassName(outcome, stale)}` : ''
      }`}
      title={title}
    >
      <PullRequestActorAvatar actor={actor} />
      <span className="mrpr-sr-only">{actor?.login ?? t('ghost')}</span>
      {outcome ? (
        <>
          <PullRequestReviewOutcomeAvatarBadge outcome={outcome} stale={stale} />
          <span className="mrpr-sr-only">{outcomeLabel(outcome, stale)}</span>
        </>
      ) : pending ? (
        <span className="mrpr-sr-only">{pending}</span>
      ) : null}
    </span>
  );
}

export function PullRequestReviewOutcomeBadge({ outcome }: { outcome: Outcome }) {
  const label = usePullRequestReviewOutcomeLabel();
  const presentation = REVIEW_OUTCOME_PRESENTATION[outcome];
  return (
    <span className={`mrpr-badge ${presentation.badgeClassName}`}>
      <presentation.Icon aria-hidden className="mrpr-icon" />
      <span>{label(outcome)}</span>
    </span>
  );
}

/** `#rrggbb` for the six hex digits of GitHub's label color, with or without a hash. */
export function pullRequestLabelColor(color: string | null): string | null {
  const hex = color?.trim().replace(/^#/, '') ?? '';
  return /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex}` : null;
}

export function PullRequestLabelChip({
  label,
  children,
}: {
  label: { name: string; color: string | null };
  children?: ReactNode;
}) {
  const color = pullRequestLabelColor(label.color);
  return (
    <span
      className="mrpr-label"
      style={color ? ({ '--label': color } as CSSProperties) : undefined}
    >
      <span className="mrpr-truncate">{label.name}</span>
      {children}
    </span>
  );
}

/** A person as their avatar and login; with a `profileUrl` it links to GitHub's page for them. */
export function PullRequestActorLabel({
  actor,
  profileUrl,
  variant = 'label',
}: {
  actor: Actor | null;
  profileUrl?: string | null;
  variant?: 'label' | 'avatar';
}) {
  const t = usePluginTranslation('pull-requests');
  const login = actor?.login ?? t('ghost');
  const name =
    actor?.name && actor.name !== login ? t('actor.tooltip', { name: actor.name, login }) : login;
  const content = (
    <>
      <PullRequestActorAvatar actor={actor} />
      <span className={variant === 'label' ? 'mrpr-truncate mrpr-actor-login' : 'mrpr-sr-only'}>
        {login}
      </span>
    </>
  );
  return profileUrl ? (
    <a
      className="mrpr-actor mrpr-actor-link"
      href={profileUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t('actor.profile', { login })}
      title={t('actor.tooltipProfile', { tooltip: name })}
    >
      {content}
    </a>
  ) : (
    <span className="mrpr-actor" title={name}>
      {content}
    </span>
  );
}
