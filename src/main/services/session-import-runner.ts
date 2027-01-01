import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as yieldToMainLoop } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import log from 'electron-log/main.js'
import { getDatabasePath, getDb } from '../db'
import { getLocalDeviceSession } from './device-context'
import { storeParsedSession } from './session-import-store'
import type { ParsedSessionData } from '../parsers/types'
import type {
  SessionImportResponse,
  SessionImportWorkerData
} from '../workers/session-import-worker'

/** Hung-worker backstop, far above any real file. */
const WORKER_TIMEOUT_MS = 10 * 60 * 1000

/** A scan saves files in several rounds, so the worker is kept for a moment between them. */
const WORKER_IDLE_MS = 5000

const workerPath = join(__dirname, 'session-import-worker.js')
let worker: Worker | null = null
let idleTimer: NodeJS.Timeout | undefined

/** Resolves once the worker is gone, and with it any write lock it held. */
async function discard(target: Worker): Promise<void> {
  if (worker === target) worker = null
  target.removeAllListeners()
  target.on('error', () => {})
  await target.terminate()
}

function startWorker(): Worker {
  const data: SessionImportWorkerData = {
    databasePath: getDatabasePath(),
    device: getLocalDeviceSession()
  }
  return new Worker(workerPath, { workerData: data })
}

function saveInWorker(active: Worker, parsed: ParsedSessionData): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Session import timed out after ${WORKER_TIMEOUT_MS}ms`)),
      WORKER_TIMEOUT_MS
    )
    const settle = (finish: () => void): void => {
      clearTimeout(timer)
      finish()
    }
    active.removeAllListeners()
    active.on('message', (response: SessionImportResponse) =>
      settle(() => (response.kind === 'done' ? resolve() : reject(new Error(response.message))))
    )
    active.on('error', (error) => settle(() => reject(error)))
    active.on('exit', (code) =>
      settle(() => reject(new Error(`Session import worker exited with code ${code}`)))
    )
    active.postMessage(parsed)
  })
}

/**
 * Save parsed files, one transaction each, in a worker with its own database connection. If the
 * worker fails, the file is saved here instead: saving twice changes nothing, and an error that
 * happens again is thrown, so a scan never reports a file as imported when it wasn't. Without a
 * bundled worker, as in tests, everything is saved here. Only one scan may run at a time.
 */
export async function saveParsedSessions(parsedSessions: ParsedSessionData[]): Promise<void> {
  let useWorker = !process.env.VITEST && existsSync(workerPath)
  clearTimeout(idleTimer)
  for (const parsed of parsedSessions) {
    if (useWorker) {
      let active: Worker | null = null
      try {
        active = worker ??= startWorker()
        await saveInWorker(active, parsed)
        continue
      } catch (error) {
        log.warn('Import worker failed — saving on the main thread:', error)
        useWorker = false
        if (active) await discard(active)
      }
    }
    await yieldToMainLoop()
    storeParsedSession(getDb(), parsed)
  }
  const idle = worker
  if (!idle) return
  // An idle worker that fails must not take the app down.
  idle.removeAllListeners()
  idle.on('error', () => void discard(idle))
  idle.on('exit', () => void discard(idle))
  idleTimer = setTimeout(() => void discard(idle), WORKER_IDLE_MS)
  idleTimer.unref()
}
