import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { StartupImportStatus } from '../../../../shared/types/session'

const IMPORTING: StartupImportStatus = { state: 'importing', finishedAt: null }

/** Startup import status; treated as still importing until the main process says otherwise. */
export function useImportStatus(): StartupImportStatus {
  const queryClient = useQueryClient()
  const { data = IMPORTING } = useQuery({
    queryKey: ['import-status'],
    queryFn: async () => {
      const result = await window.api.sessions.getImportStatus()
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
    refetchInterval: (query) =>
      query.state.data && query.state.data.state !== 'importing' ? false : 1000,
    refetchIntervalInBackground: true
  })

  // Totals loaded during the import are partial. Sessions refresh from the watcher's own event.
  const previous = useRef(data.state)
  useEffect(() => {
    if (previous.current === 'importing' && data.state === 'ready') {
      queryClient.invalidateQueries({ queryKey: ['analytics'] })
      queryClient.invalidateQueries({ queryKey: ['live'] })
    }
    previous.current = data.state
  }, [data.state, queryClient])

  return data
}
