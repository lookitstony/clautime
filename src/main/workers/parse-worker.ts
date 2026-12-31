import { parentPort } from 'node:worker_threads'
import { parseSessionFile } from '../parsers/session-parser'
import { parseCodexSessionFile } from '../parsers/codex-parser'
import { parseGeminiSessionFile } from '../parsers/gemini-parser'
import { parseOpencodeSessionFile } from '../parsers/opencode-parser'
import { collectUnreadable, noteUnreadable, type ReadFailures } from '../parsers/read-failures'
import type { ParsedSessionData } from '../parsers/types'
import type { SessionTool } from '../../shared/types/session'

export interface ParseWorkRequest {
  entries: { path: string; providerId: SessionTool }[]
  offsets: Record<string, number>
}

/** `data` is null when the file holds nothing to track, or couldn't be read at all. */
export interface ParseOutcome extends ReadFailures {
  data: ParsedSessionData | null
}

export interface ParseWorkResponse {
  results: ParseOutcome[]
}

/**
 * Worker-thread entry: parses session files off the Electron main thread so a
 * large (multi-hundred-MB) JSONL can never freeze the window. Deliberately
 * imports only parsers — never providers/services, which would drag DB and
 * settings access into the worker. Parsers use electron-log's universal entry,
 * which selects its Node logger here without requiring the Electron module.
 */
const parserFor: Record<
  SessionTool,
  (path: string, opts?: { offsets?: Record<string, number> }) => Promise<ParsedSessionData | null>
> = {
  claude: (path, opts) => parseSessionFile(path, opts),
  codex: (path) => parseCodexSessionFile(path),
  gemini: (path) => parseGeminiSessionFile(path),
  opencode: (path) => parseOpencodeSessionFile(path)
}

parentPort?.on('message', async (req: ParseWorkRequest) => {
  const results: ParseOutcome[] = []
  for (const entry of req.entries) {
    results.push(
      await collectUnreadable(async () => {
        try {
          return await parserFor[entry.providerId](entry.path, { offsets: req.offsets })
        } catch (err) {
          noteUnreadable(entry.path, err)
          return null
        }
      })
    )
  }
  const response: ParseWorkResponse = { results }
  parentPort?.postMessage(response)
})
