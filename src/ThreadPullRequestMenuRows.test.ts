import { describe, expect, it } from 'vitest';
import { orderPullRequests } from './ThreadPullRequestMenuRows';

describe('orderPullRequests', () => {
  const answer = (state: 'open' | 'closed' | 'merged', updatedAt: string, draft = false) => ({
    state,
    draft,
    updatedAt,
  });
  it.each([
    ['none', [], []],
    [
      'open, draft, closed, merged',
      [
        answer('merged', '2026-11-18T10:00:00Z'),
        answer('closed', '2026-11-18T10:00:00Z'),
        answer('open', '2026-11-18T10:00:00Z', true),
        answer('open', '2026-11-18T10:00:00Z'),
      ],
      [3, 2, 1, 0],
    ],
    [
      'newest first within a state',
      [
        answer('open', '2026-11-17T10:00:00Z'),
        answer('open', '2026-11-18T09:00:00Z'),
        answer('open', '2026-11-18T10:00:00Z'),
      ],
      [2, 1, 0],
    ],
    [
      'ties keep link order',
      [
        answer('merged', '2026-11-18T10:00:00Z'),
        answer('merged', '2026-11-18T10:00:00Z'),
        answer('merged', '2026-11-18T10:00:00Z'),
      ],
      [0, 1, 2],
    ],
    [
      'unanswered last, in link order',
      [undefined, answer('merged', '2026-11-01T10:00:00Z'), undefined, answer('open', '')],
      [3, 1, 0, 2],
    ],
  ] as const)('%s', (_name, answers, order) =>
    expect(
      orderPullRequests(
        answers.map((_answer, index) => index),
        answers
      )
    ).toEqual(order)
  );
});
