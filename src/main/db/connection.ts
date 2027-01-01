import type Database from 'better-sqlite3'

/**
 * How long a write waits for another connection's. The import worker saves one file per
 * transaction, which can take many seconds; a failed write would lose a change.
 */
const WRITE_WAIT_MS = 60_000

/** Settings every connection that writes to the database needs. */
export function configureConnection(connection: Database.Database): void {
  connection.pragma(`busy_timeout = ${WRITE_WAIT_MS}`)
  connection.pragma('journal_mode = WAL')
  // SQLite's default 2 MB cache is far too small for a database that can exceed 2 GB. 64 MB halved
  // heavy reads. synchronous stays FULL: invoices and manual entries can't be rebuilt after a crash.
  connection.pragma('cache_size = -65536')
  connection.pragma('journal_size_limit = 67108864')
}
