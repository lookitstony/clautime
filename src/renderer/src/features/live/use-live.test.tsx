import { expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ProjectLiveStatus } from '../../../../shared/types/live'

vi.stubGlobal(
  'BroadcastChannel',
  class {
    postMessage = vi.fn()
    addEventListener = vi.fn()
    removeEventListener = vi.fn()
  }
)
const { useProjectStatuses } = await import('./use-live')

const status = (isProcessing: boolean): ProjectLiveStatus[] => [
  { projectId: 1, isProcessing } as ProjectLiveStatus
]

it('loads statuses once, then follows updates sent by the main process', async () => {
  let push: (statuses: ProjectLiveStatus[]) => void = () => {}
  const stop = vi.fn()
  const getProjectStatuses = vi.fn().mockResolvedValue({ success: true, data: status(false) })
  vi.stubGlobal('api', {
    live: {
      getProjectStatuses,
      onProjectStatuses: (callback: typeof push) => {
        push = callback
        return stop
      }
    }
  })
  const client = new QueryClient()
  const { result, unmount } = renderHook(() => useProjectStatuses(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  })
  await waitFor(() => expect(result.current.data).toEqual(status(false)))
  act(() => push(status(true)))
  await waitFor(() => expect(result.current.data).toEqual(status(true)))
  expect(getProjectStatuses).toHaveBeenCalledOnce()
  unmount()
  expect(stop).toHaveBeenCalledOnce()
})
