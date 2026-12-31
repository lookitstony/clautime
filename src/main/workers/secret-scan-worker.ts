import { parentPort } from 'node:worker_threads'
import {
  redactSecretsInFile,
  scanFileForSecrets,
  type RedactRequest,
  type RedactResult,
  type ScanRequest,
  type SecretMatch
} from '../services/secret-file-work'

export type SecretWorkResponse =
  | { kind: 'matches'; matches: SecretMatch[] }
  | { kind: 'done'; result: RedactResult | null }
  | { kind: 'failed'; message: string }

/**
 * Worker-thread entry: reads, matches and rewrites transcripts off the Electron main thread. The
 * main process keeps the database, and sends one request at a time.
 */
parentPort?.on('message', async (request: ScanRequest | RedactRequest) => {
  const send = (response: SecretWorkResponse): void => parentPort?.postMessage(response)
  try {
    if (request.kind === 'redact') {
      send({ kind: 'done', result: await redactSecretsInFile(request) })
      return
    }
    await scanFileForSecrets(request, (matches) => send({ kind: 'matches', matches }))
    send({ kind: 'done', result: null })
  } catch (err) {
    send({ kind: 'failed', message: err instanceof Error ? err.message : String(err) })
  }
})
