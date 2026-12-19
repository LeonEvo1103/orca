import { expect, it } from 'vitest'
import type { PRRefreshOutcome } from '../../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { withDirectPRRefreshSettlement, type PRRefreshState } from './pr-refresh-state'

const answered: PRRefreshOutcome = { kind: 'no-pr', fetchedAt: 1 }

it('an answer never clears a coordinator error published after its read in the same millisecond', () => {
  const error: PRRefreshState = { status: 'error', reason: 'swr', updatedAt: 100 }
  const startedToken = { sequence: 1, status: 'error' as const, updatedAt: 100 }
  const newer = { prRefreshStates: { k: error }, prRefreshSequences: { k: 2 } }
  expect(withDirectPRRefreshSettlement(newer, 'k', answered, 100, startedToken)).toBe(newer)
  const same = { prRefreshStates: { k: error }, prRefreshSequences: { k: 1 } }
  expect(withDirectPRRefreshSettlement(same, 'k', answered, 100, startedToken)).toEqual({
    prRefreshStates: {}
  })
})
