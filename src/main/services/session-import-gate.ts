import { statSync } from 'node:fs'
import { settingsService } from './settings-service'
import { sessionService } from './session-service'
import { clientProjectService } from './client-project-service'
import { AppError } from '../../shared/types/ipc'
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

/** What the last refusal told the user about: all that billing anyway may leave out. */
let lastReported = new Set<string>()

const ACCEPTED_KEY = 'accepted_damaged_files'

/** Identifies one state of a damaged file, so it is asked about again if it changes. */
function damagedFileId(path: string): string {
  try {
    return `${path}|${statSync(path).mtimeMs}`
  } catch {
    return path
  }
}

/**
 * Finish importing session activity before anything is billed from it. Waits out a scan already
 * running (e.g. the startup import), then runs a full one so work not yet picked up is included.
 * A failed import throws: billing must stop rather than use partial hours. So do files that couldn't
 * be read, unless the user was told about them and chose to bill without them. That choice is
 * remembered for damaged files, which trying again can't fix, but never for locked ones.
 */
export async function importSessionsBeforeBilling(allowUnreadable = false): Promise<void> {
  // No await between the check and the scan: a scan that finds another running does nothing.
  while (sessionService._scanInProgress)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  const { unreadable = [], damaged = [] } = await sessionService.scanSessions()
  // New sessions belong to no client until attributed, and would be missing from its invoice.
  clientProjectService.attributeSessions()
  const accepted: string[] = JSON.parse(settingsService.getSetting(ACCEPTED_KEY) ?? '[]')
  const newlyDamaged = damaged.filter((path) => !accepted.includes(damagedFileId(path)))
  const missing = [...unreadable, ...newlyDamaged]
  if (allowUnreadable && missing.every((path) => lastReported.has(path))) {
    if (newlyDamaged.length > 0)
      settingsService.setSetting(
        ACCEPTED_KEY,
        JSON.stringify([...accepted, ...newlyDamaged.map(damagedFileId)])
      )
    return
  }
  if (missing.length > 0) {
    lastReported = new Set(missing)
    const more = missing.length > 3 ? ` and ${missing.length - 3} more` : ''
    throw new AppError(
      'SESSIONS_UNREADABLE',
      `ClauTime couldn't read ${missing.slice(0, 3).join(', ')}${more}.`
    )
  }
}
