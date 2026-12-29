import { AsyncLocalStorage } from 'node:async_hooks'

/** Paths that failed to read inside the current `collectUnreadable` call. */
const failures = new AsyncLocalStorage<Set<string>>()

/**
 * Report a file or folder that exists but couldn't be read, so its work is not silently missing.
 * One that isn't there is normal (a tool not installed, a session without subagents) and ignored.
 */
export function noteUnreadable(path: string, err: unknown): void {
  const code = (err as NodeJS.ErrnoException)?.code
  if (code !== 'ENOENT' && code !== 'ENOTDIR') failures.getStore()?.add(path)
}

/** Run `read` and return its result with every path it reported through `noteUnreadable`. */
export async function collectUnreadable<T>(
  read: () => Promise<T>
): Promise<{ data: T; unreadable: string[] }> {
  const paths = new Set<string>()
  const data = await failures.run(paths, read)
  return { data, unreadable: [...paths] }
}
