import { AsyncLocalStorage } from 'node:async_hooks'

/** Paths that failed to read inside the current `collectUnreadable` call, and whether for good. */
const failures = new AsyncLocalStorage<Map<string, 'locked' | 'damaged'>>()

/**
 * Report a file or folder that exists but couldn't be read, so its work is not silently missing.
 * One that isn't there is normal (a tool not installed, a session without subagents) and ignored.
 */
export function noteUnreadable(path: string, err: unknown): void {
  const code = (err as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return
  failures.getStore()?.set(path, err instanceof SyntaxError ? 'damaged' : 'locked')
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
