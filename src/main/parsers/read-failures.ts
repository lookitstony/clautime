import { AsyncLocalStorage } from 'node:async_hooks'
import { statSync } from 'node:fs'

/** Paths that failed to read inside the current `collectUnreadable` call, and whether for good. */
const failures = new AsyncLocalStorage<Map<string, 'locked' | 'damaged'>>()

/** Broken content in a file changed this recently is probably still being written. */
const SETTLED_MS = 10 * 60_000

function isSettled(path: string): boolean {
  try {
    return Date.now() - statSync(path).mtimeMs > SETTLED_MS
  } catch {
    return false
  }
}

/**
 * Report a file or folder that exists but couldn't be read, so its work is not silently missing.
 * One that isn't there is normal (a tool not installed, a session without subagents) and ignored.
 */
export function noteUnreadable(path: string, err: unknown): void {
  const code = (err as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return
  // Only a failure of the disk or system can pass; broken content can't, once writing has stopped.
  const mayPass =
    err instanceof SyntaxError
      ? !isSettled(path)
      : (err as NodeJS.ErrnoException)?.errno !== undefined
  failures.getStore()?.set(path, mayPass ? 'locked' : 'damaged')
}

/** Report a folder the user chose that is gone, e.g. on an unplugged drive. */
export function noteMissingFolder(path: string): void {
  failures.getStore()?.set(path, 'locked')
}

export interface ReadFailures {
  /** Couldn't be opened or read; a later try may work. */
  unreadable: string[]
  /** Readable, but the content is broken; may never parse. */
  damaged: string[]
}

/** Run `read` and return its result with every path it reported through `noteUnreadable`. */
export async function collectUnreadable<T>(
  read: () => Promise<T>
): Promise<{ data: T } & ReadFailures> {
  const paths = new Map<string, 'locked' | 'damaged'>()
  const data = await failures.run(paths, read)
  const of = (kind: string): string[] => [...paths].flatMap(([p, k]) => (k === kind ? [p] : []))
  return { data, unreadable: of('locked'), damaged: of('damaged') }
}
