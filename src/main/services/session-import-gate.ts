import { sessionService } from './session-service'
import { clientProjectService } from './client-project-service'
import type { StartupImportStatus } from '../../shared/types/session'

const POLL_MS = 100

let startupImport: StartupImportStatus = { state: 'importing', finishedAt: null }

export function getStartupImportStatus(): StartupImportStatus {
  return startupImport
}

export function setStartupImportFinished(succeeded: boolean): void {
  startupImport = succeeded
    ? { state: 'ready', finishedAt: new Date().toISOString() }
    : { state: 'failed', finishedAt: null }
}

/** A scan started while another runs is skipped, so callers that need a full one wait first. */
export async function waitForRunningScan(): Promise<void> {
  while (sessionService._scanInProgress)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
}

/**
 * Finish importing session activity before anything is billed from it. Waits out a scan already
 * running (e.g. the startup import), then runs a full one so work not yet picked up is included.
 * A failed import, or one that couldn't read every file, throws: billing must stop rather than use
 * partial hours.
 */
export async function importSessionsBeforeBilling(): Promise<void> {
  await waitForRunningScan()
  const { unreadable = [] } = await sessionService.scanSessions()
  if (unreadable.length > 0) {
    const more = unreadable.length > 3 ? ` and ${unreadable.length - 3} more` : ''
    throw new Error(
      `This invoice could be missing hours because ClauTime couldn't read: ${unreadable.slice(0, 3).join(', ')}${more}. Close anything that may be using these files, then try again.`
    )
  }
  // New sessions belong to no client until attributed, and would be missing from its invoice.
  clientProjectService.attributeSessions()
}
