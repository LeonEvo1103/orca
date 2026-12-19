// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getGitHubPRCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { useChecksPanelManualRefresh } from './use-checks-panel-manual-refresh'
import type { ChecksPanelManualRefreshInput } from './manual-refresh-dependencies'

const REPO = { id: 'repo-1', path: '/fixture/repo', kind: 'git', connectionId: null }
const WSL_ENV_ID = 'wsl-env'
const WSL_REPO = {
  id: 'repo-wsl',
  path: '/home/user/repo',
  kind: 'git',
  connectionId: null,
  executionHostId: `runtime:${WSL_ENV_ID}`
}
const BRANCH = 'feature'
const PR: PRInfo = {
  number: 7,
  title: 'Fixture PR',
  state: 'open',
  url: 'https://github.com/o/r/pull/7',
  checksStatus: 'success',
  updatedAt: '2026-12-17T00:00:00Z',
  mergeable: 'UNKNOWN',
  headSha: 'abc'
}

afterEach(() => {
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCache(WSL_ENV_ID)
  useAppStore.setState({
    repos: [],
    runtimeEnvironments: [],
    wslHostStatuses: {},
    prCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
})

async function runGitHubRefreshClicks(clicks: number) {
  let refreshPRNowCalls = 0
  let hostedReviewForBranchCalls = 0
  vi.stubGlobal('api', {
    gh: {
      refreshPRNow: async () => {
        refreshPRNowCalls += 1
        return {
          kind: 'found',
          pr: { ...PR, title: `Fixture PR #${refreshPRNowCalls}` },
          fetchedAt: refreshPRNowCalls
        }
      }
    },
    hostedReview: {
      forBranch: async () => {
        hostedReviewForBranchCalls += 1
        return { review: null, readOutcome: 'provider' }
      }
    }
  })
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local GitHub repo is all these reads use.
    repos: [REPO as never],
    prCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
  const { settings } = useAppStore.getState()
  const prCacheKey = getGitHubPRCacheKey(REPO.path, REPO.id, BRANCH, settings, null, null, true)
  const hostedReviewCacheKey = getHostedReviewCacheKey(
    REPO.path,
    BRANCH,
    settings,
    REPO.id,
    null,
    null,
    true
  )
  const store = useAppStore.getState()
  const model = {
    repo: REPO,
    branch: BRANCH,
    activeWorktreeId: null,
    activeReview: { provider: 'github', number: PR.number },
    hostedReviewCacheKey,
    prCacheKey,
    prNumber: PR.number,
    linkedPR: null,
    fallbackGitHubPRNumber: PR.number,
    panelContextKey: 'ctx',
    panelContextKeyRef: { current: 'ctx' },
    refreshInFlightRef: { current: false },
    refreshRequestKeyRef: { current: null },
    asyncResultKeyRef: { current: '' },
    pollIntervalRef: { current: 30_000 },
    prevChecksRef: { current: '' },
    fetchPRForBranch: store.fetchPRForBranch,
    fetchHostedReviewForBranch: store.fetchHostedReviewForBranch,
    expireGitHubPRRefreshState: store.expireGitHubPRRefreshState,
    fetchPRChecks: async () => [],
    fetchPRComments: async () => [],
    isCurrentAsyncResult: () => true,
    setIsRefreshing: () => {},
    setChecks: () => {},
    setChecksError: () => {},
    setChecksLoading: () => {},
    setComments: () => {},
    setCommentsLoading: () => {},
    setEligibilityRefreshNonce: () => {}
  }
  const { result, unmount } = renderHook(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field a GitHub click without a worktree reads.
    useChecksPanelManualRefresh(model as unknown as ChecksPanelManualRefreshInput)
  )

  try {
    for (let i = 0; i < clicks; i += 1) {
      await act(async () => result.current.handleRefresh())
    }
    return {
      refreshPRNowCalls,
      hostedReviewForBranchCalls,
      reviewCard: useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.data
    }
  } finally {
    unmount()
  }
}

// Guards #72410: the click's PR read writes the review card, so a second GitHub read must not follow.
it('GitHub Refresh clicks read the PR from GitHub once per click at N=10 and 10N=100 and still refresh the review card', async () => {
  const atN = await runGitHubRefreshClicks(10)
  const at10N = await runGitHubRefreshClicks(100)

  expect({
    atN: {
      refreshPRNow: atN.refreshPRNowCalls,
      hostedReviewForBranch: atN.hostedReviewForBranchCalls
    },
    at10N: {
      refreshPRNow: at10N.refreshPRNowCalls,
      hostedReviewForBranch: at10N.hostedReviewForBranchCalls
    }
  }).toEqual({
    atN: { refreshPRNow: 10, hostedReviewForBranch: 0 },
    at10N: { refreshPRNow: 100, hostedReviewForBranch: 0 }
  })
  expect(atN.reviewCard).toMatchObject({
    provider: 'github',
    number: PR.number,
    title: 'Fixture PR #10',
    mergeable: 'UNKNOWN'
  })
  expect(at10N.reviewCard).toMatchObject({
    provider: 'github',
    number: PR.number,
    title: 'Fixture PR #100',
    mergeable: 'UNKNOWN'
  })
})

// Guards #72410: manual Refresh on a distro-stopped WSL host still probes with wake:true and updates the review card in one PR RPC.
it('manual Refresh probes a distro-stopped WSL host with wake:true, keeps host-off when refused, and refreshes PR + card when reachable', async () => {
  let hostReachable = false
  const calls: { method: string; wake?: boolean }[] = []
  let hostedReviewCalls = 0
  vi.stubGlobal('api', {
    gh: {},
    hostedReview: {
      forBranch: async () => {
        hostedReviewCalls += 1
        return { review: null, readOutcome: 'provider' }
      }
    },
    runtimeEnvironments: {
      call: async (args: { method: string; wake?: boolean }) => {
        calls.push({ method: args.method, wake: args.wake })
        if (!hostReachable) {
          throw new Error('WSL distro Ubuntu is stopped')
        }
        return {
          id: 'status-1',
          ok: true,
          result: { runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION, runtimeId: 'wsl-rt' }
        }
      },
      subscribe: async (
        args: { method: string; wake?: boolean },
        callbacks: { onResponse: (response: unknown) => void }
      ) => {
        calls.push({ method: args.method, wake: args.wake })
        if (args.method === 'hostedReview.forBranch') {
          hostedReviewCalls += 1
        }
        callbacks.onResponse({
          id: 'rpc-1',
          ok: true,
          result: { kind: 'found', pr: { ...PR, title: 'Woken WSL PR' }, fetchedAt: 42 }
        })
        return { unsubscribe: () => {} }
      },
      cancelSubscription: async () => {}
    }
  })
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal WSL runtime repo and host status for Refresh routing.
    repos: [WSL_REPO as never],
    runtimeEnvironments: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only the WSL deployment kind read by isWslHostOffForForge.
      { id: WSL_ENV_ID, orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } } as never
    ],
    wslHostStatuses: {
      [WSL_ENV_ID]: {
        environmentId: WSL_ENV_ID,
        distro: 'Ubuntu',
        state: 'distro-stopped',
        detail: null
      }
    },
    prCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
  const { settings } = useAppStore.getState()
  const prCacheKey = getGitHubPRCacheKey(
    WSL_REPO.path,
    WSL_REPO.id,
    BRANCH,
    settings,
    null,
    WSL_REPO.executionHostId,
    true
  )
  const hostedReviewCacheKey = getHostedReviewCacheKey(
    WSL_REPO.path,
    BRANCH,
    settings,
    WSL_REPO.id,
    null,
    WSL_REPO.executionHostId,
    true
  )
  const store = useAppStore.getState()

  // Background/SWR polls still skip before any RPC while the WSL host is off.
  await store.fetchPRForBranch(WSL_REPO.path, BRANCH, {
    repoId: WSL_REPO.id,
    repoOwnerExecutionHostId: WSL_REPO.executionHostId,
    reason: 'swr'
  })
  expect(calls).toEqual([])
  expect(useAppStore.getState().prRefreshStates[prCacheKey]).toMatchObject({
    status: 'skipped',
    skippedReason: 'host-off'
  })

  const model = {
    repo: WSL_REPO,
    branch: BRANCH,
    activeWorktreeId: null,
    activeReview: { provider: 'github', number: PR.number },
    hostedReviewCacheKey,
    prCacheKey,
    prNumber: PR.number,
    linkedPR: null,
    fallbackGitHubPRNumber: PR.number,
    panelContextKey: 'ctx-wsl',
    panelContextKeyRef: { current: 'ctx-wsl' },
    refreshInFlightRef: { current: false },
    refreshRequestKeyRef: { current: null },
    asyncResultKeyRef: { current: '' },
    pollIntervalRef: { current: 30_000 },
    prevChecksRef: { current: '' },
    fetchPRForBranch: store.fetchPRForBranch,
    fetchHostedReviewForBranch: store.fetchHostedReviewForBranch,
    expireGitHubPRRefreshState: store.expireGitHubPRRefreshState,
    fetchPRChecks: async () => [],
    fetchPRComments: async () => [],
    isCurrentAsyncResult: () => true,
    setIsRefreshing: () => {},
    setChecks: () => {},
    setChecksError: () => {},
    setChecksLoading: () => {},
    setComments: () => {},
    setCommentsLoading: () => {},
    setEligibilityRefreshNonce: () => {}
  }
  const { result, unmount } = renderHook(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field a GitHub click without a worktree reads.
    useChecksPanelManualRefresh(model as unknown as ChecksPanelManualRefreshInput)
  )

  try {
    // Still stopped: manual Refresh probes with wake:true and preserves host-off rather than a generic error.
    await act(async () => result.current.handleRefresh())
    expect(calls).toEqual([{ method: 'status.get', wake: true }])
    expect(useAppStore.getState().prRefreshStates[prCacheKey]).toMatchObject({
      status: 'skipped',
      skippedReason: 'host-off'
    })

    // Reachable (e.g. distro started externally before wslHostStatuses flipped): manual Refresh wakes and updates PR + review card in one RPC.
    clearRuntimeCompatibilityCache(WSL_ENV_ID)
    calls.length = 0
    hostReachable = true
    await act(async () => result.current.handleRefresh())

    expect(calls).toEqual([
      { method: 'status.get', wake: true },
      { method: 'github.prForBranch', wake: true }
    ])
    expect(hostedReviewCalls).toBe(0)
    expect(useAppStore.getState().prCache[prCacheKey]?.data).toMatchObject({
      number: PR.number,
      title: 'Woken WSL PR'
    })
    expect(useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.data).toMatchObject({
      provider: 'github',
      number: PR.number,
      title: 'Woken WSL PR'
    })
    expect(useAppStore.getState().prRefreshStates[prCacheKey]).toBeUndefined()
  } finally {
    unmount()
  }
})
