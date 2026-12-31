import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  redactSecretsInFile,
  scanFileForSecrets,
  type RedactRequest,
  type RedactResult,
  type ScanRequest,
  type SecretMatch
} from './secret-file-work'
import type { SecretWorkResponse } from '../workers/secret-scan-worker'

/** Hung-worker backstop, such as a custom pattern that never finishes; far above any real file. */
const WORKER_TIMEOUT_MS = 10 * 60 * 1000

/** A scan sends thousands of files in a row, so the worker is kept for a moment between them. */
const WORKER_IDLE_MS = 5000

const workerPath = join(__dirname, 'secret-scan-worker.js')
let worker: Worker | null = null
let idleTimer: NodeJS.Timeout | undefined

function discard(target: Worker): void {
  if (worker === target) worker = null
  void target.terminate()
}

/**
 * Scan or redact one file in the worker. Callers must wait for one request before sending the next.
 * Without a bundled worker, as in tests, the work runs here. A worker that fails is not retried
 * here: the file stays due for the next scan, and the windows keep working.
 */
export function runSecretWork(
  request: ScanRequest,
  onMatches: (matches: SecretMatch[]) => void
): Promise<null>
export function runSecretWork(request: RedactRequest): Promise<RedactResult | null>
export async function runSecretWork(
  request: ScanRequest | RedactRequest,
  onMatches: (matches: SecretMatch[]) => void = () => {}
): Promise<RedactResult | null> {
  if (process.env.VITEST || !existsSync(workerPath)) {
    if (request.kind === 'redact') return redactSecretsInFile(request)
    await scanFileForSecrets(request, onMatches)
    return null
  }
  clearTimeout(idleTimer)
  const active = (worker ??= new Worker(workerPath))
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void, keep = false): void => {
      clearTimeout(timer)
      active.removeAllListeners()
      if (keep) {
        idleTimer = setTimeout(() => discard(active), WORKER_IDLE_MS)
        idleTimer.unref()
        // An idle worker that fails must not take the app down.
        active.on('error', () => discard(active))
      } else {
        active.on('error', () => {})
        discard(active)
      }
      settle()
    }
    const timer = setTimeout(
      () => finish(() => reject(new Error(`Secret scan timed out after ${WORKER_TIMEOUT_MS}ms`))),
      WORKER_TIMEOUT_MS
    )
    active.removeAllListeners()
    active.on('message', (response: SecretWorkResponse) => {
      if (response.kind === 'matches') onMatches(response.matches)
      else if (response.kind === 'done') finish(() => resolve(response.result), true)
      else finish(() => reject(new Error(response.message)), true)
    })
    active.on('error', (err) => finish(() => reject(err)))
    active.on('exit', (code) =>
      finish(() => reject(new Error(`Secret scan worker exited with code ${code}`)))
    )
    active.postMessage(request)
  })
}
