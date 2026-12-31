import { createReadStream } from 'node:fs'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import {
  isRedactionLabel,
  makeGlobalRegex,
  redactContent,
  redactedPreview,
  type FindingRef,
  type PatternDef
} from './secret-matching'

/** One secret found in a file. Never holds the secret itself. */
export interface SecretMatch {
  lineNumber: number
  secretType: string
  redactedPreview: string
  severity: PatternDef['severity']
}

export interface ScanRequest {
  kind: 'scan'
  filePath: string
  patterns: PatternDef[]
}

export interface RedactRequest {
  kind: 'redact'
  filePath: string
  findings: FindingRef[]
  others: FindingRef[]
  patterns: PatternDef[]
  /** The file as the caller saw it; it is left alone if it has changed since. */
  expected: { mtimeMs: number; size: number }
  /** How many bytes session import has read, always up to the end of a line. */
  importedBytes?: number
}

export interface RedactResult {
  redactedIds: number[]
  after: { mtime: Date; size: number }
  /** Where `importedBytes` ended up in the new file; undefined if it was not at the end of a line. */
  importedBytes?: number
}

/** Longest stretch of matching before other work on this thread gets a turn. */
const MAX_BLOCK_MS = 30

/** Matches sent back at a time. */
const MATCH_BATCH = 500

/** Every line exactly as split('\n') gives it, without holding the whole file in memory. */
async function* readLines(filePath: string): AsyncGenerator<string> {
  let pending: Buffer[] = []
  for await (const chunk of createReadStream(filePath) as AsyncIterable<Buffer>) {
    let from = 0
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      const rest = chunk.subarray(from, at)
      yield (pending.length ? Buffer.concat([...pending, rest]) : rest).toString('utf-8')
      pending = []
      from = at + 1
    }
    if (from < chunk.length) pending.push(chunk.subarray(from))
  }
  yield Buffer.concat(pending).toString('utf-8')
}

/** One line of a file, counted from 1; empty if the file is shorter. */
export async function readLine(filePath: string, lineNumber: number): Promise<string> {
  let at = 0
  for await (const line of readLines(filePath)) if (++at === lineNumber) return line
  return ''
}

/** Find every secret in a file, handing them over in batches. */
export async function scanFileForSecrets(
  { filePath, patterns }: ScanRequest,
  onMatches: (matches: SecretMatch[]) => void
): Promise<void> {
  const compiled = patterns.map((pattern) => ({ pattern, regex: makeGlobalRegex(pattern) }))
  let batch: SecretMatch[] = []
  let lineNumber = 0
  let lastYield = performance.now()
  for await (const line of readLines(filePath)) {
    lineNumber++
    if (performance.now() - lastYield > MAX_BLOCK_MS) {
      await new Promise((resolve) => setImmediate(resolve))
      lastYield = performance.now()
    }
    if (!line.trim()) continue

    for (const { pattern, regex } of compiled) {
      regex.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = regex.exec(line)) !== null) {
        if (!match[0]) {
          regex.lastIndex++ // an empty match would repeat forever
          continue
        }
        if (isRedactionLabel(match[0], pattern)) continue
        batch.push({
          lineNumber,
          secretType: pattern.id,
          redactedPreview: redactedPreview(match[0]),
          severity: pattern.severity
        })
        if (batch.length < MATCH_BATCH) continue
        onMatches(batch)
        batch = []
      }
    }
  }
  if (batch.length) onMatches(batch)
}

/** Bytes taken by the first `count` lines, with their newlines. */
function bytesOfLines(content: string, count: number): number {
  let end = 0
  for (let line = 0; line < count; line++) {
    const next = content.indexOf('\n', end)
    if (next === -1) return Buffer.byteLength(content)
    end = next + 1
  }
  return Buffer.byteLength(content.slice(0, end))
}

/** The same place in the redacted file. Redacting never adds or removes a line. */
function movedOffset(before: Buffer, after: string, offset: number): number | undefined {
  if (offset === before.length) return Buffer.byteLength(after)
  if (offset <= 0 || offset > before.length || before[offset - 1] !== 10) return undefined
  let lines = 0
  for (let at = before.indexOf(10); at !== -1 && at < offset; at = before.indexOf(10, at + 1))
    lines++
  return bytesOfLines(after, lines)
}

/** Rewrite a file without the findings' secrets. Null when nothing could be replaced. */
export async function redactSecretsInFile(request: RedactRequest): Promise<RedactResult | null> {
  const { filePath, findings, others, patterns, expected, importedBytes } = request
  const original = await readFile(filePath)
  const content = original.toString('utf-8')
  const result = redactContent(content, findings, others, (id) => patterns.find((p) => p.id === id))
  if (result.content === content) return null

  // Atomic write
  const tmpPath = `${filePath}.tmp`
  try {
    await writeFile(tmpPath, result.content, 'utf-8')
    // Saving over text written since it was read would lose that text, and its tracked time.
    const current = await stat(filePath)
    if (current.mtimeMs !== expected.mtimeMs || current.size !== expected.size) {
      throw new Error('The file is in use; try again later')
    }
    await rename(tmpPath, filePath)
  } catch (err) {
    // Never leave a copy that no scan looks at.
    await rm(tmpPath, { force: true }).catch(() => {})
    throw err
  }
  const { mtime, size } = await stat(filePath)
  return {
    redactedIds: result.redacted.map((finding) => finding.id),
    after: { mtime, size },
    importedBytes:
      importedBytes === undefined ? undefined : movedOffset(original, result.content, importedBytes)
  }
}
