import { and, eq, getTableColumns, inArray, isNull, or, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { progressEvents, rawMessages } from '../db/schema/raw-messages'
import { storeActivityEvidence } from './activity-evidence'
import type { ParsedMessage, ParsedSessionData } from '../parsers/types'

// Also runs in a worker: import nothing here that needs Electron or the shared connection.

type Db = BetterSQLite3Database<Record<string, unknown>>

const { id: _id, createdAt: _createdAt, ...storedMessageColumns } = getTableColumns(rawMessages)
export const STORED_MESSAGE_COLUMNS = storedMessageColumns

/** The fields a re-parsed message may change; some providers rewrite usage totals in place. */
const REFRESHED_MESSAGE_COLUMNS = {
  timestamp: rawMessages.timestamp,
  model: rawMessages.model,
  inputTokens: rawMessages.inputTokens,
  outputTokens: rawMessages.outputTokens,
  cacheCreationInputTokens: rawMessages.cacheCreationInputTokens,
  cacheReadInputTokens: rawMessages.cacheReadInputTokens,
  isToolResult: rawMessages.isToolResult,
  hasToolUse: rawMessages.hasToolUse,
  toolNames: rawMessages.toolNames
}

type RawMessageRow = Omit<typeof rawMessages.$inferSelect, 'id'>

/**
 * Prepared once per file: building each statement again per message cost more than running it.
 * Re-parsed rows are only written when something in them changed.
 */
function prepareRawMessageWrites(db: Db): {
  store: (row: RawMessageRow) => void
  refreshWithoutUuid: (row: RawMessageRow) => void
  storeProgress: (row: { sourceFile: string; timestamp: string; isSubagent: number }) => void
} {
  const refreshed = Object.entries(REFRESHED_MESSAGE_COLUMNS)
  const values = Object.fromEntries(
    [...Object.keys(STORED_MESSAGE_COLUMNS), 'createdAt'].map((key) => [key, sql.placeholder(key)])
  ) as unknown as RawMessageRow
  // The partial unique index (source_file, uuid) only covers rows that have a uuid.
  const upsert = db
    .insert(rawMessages)
    .values(values)
    .onConflictDoUpdate({
      target: [rawMessages.sourceFile, rawMessages.uuid],
      targetWhere: sql`uuid IS NOT NULL`,
      set: Object.fromEntries(
        refreshed.map(([key, column]) => [key, sql`excluded.${sql.identifier(column.name)}`])
      ),
      setWhere: or(
        ...refreshed.map(
          ([, column]) => sql`${column} IS NOT excluded.${sql.identifier(column.name)}`
        )
      )
    })
    .prepare()
  const refresh = db
    .update(rawMessages)
    .set(
      Object.fromEntries(
        refreshed
          .filter(([key]) => key !== 'timestamp')
          .map(([key]) => [key, sql`${sql.placeholder(key)}`])
      )
    )
    .where(
      and(
        eq(rawMessages.sourceFile, sql.placeholder('sourceFile')),
        eq(rawMessages.timestamp, sql.placeholder('timestamp')),
        eq(rawMessages.type, sql.placeholder('type')),
        sql`${rawMessages.parentUuid} IS ${sql.placeholder('parentUuid')}`,
        isNull(rawMessages.uuid),
        or(...refreshed.map(([key, column]) => sql`${column} IS NOT ${sql.placeholder(key)}`))
      )
    )
    .prepare()
  const progress = db
    .insert(progressEvents)
    .values({
      sourceFile: sql.placeholder('sourceFile'),
      timestamp: sql.placeholder('timestamp'),
      isSubagent: sql.placeholder('isSubagent')
    })
    .onConflictDoNothing()
    .prepare()
  return {
    store: (row) => void upsert.run(row),
    refreshWithoutUuid: (row) => void refresh.run({ ...row, parentUuid: row.parentUuid || null }),
    storeProgress: (row) => void progress.run(row)
  }
}

/** Save one file's messages, progress and evidence together, skipping what is already stored. */
export function storeParsedSession(db: Db, parsed: ParsedSessionData): void {
  const writes = prepareRawMessageWrites(db)

  const nullKey = (sf: string, ts: string, type: string, parentUuid: string | null): string =>
    `${sf}\u0000${ts}\u0000${type}\u0000${parentUuid ?? ''}`

  // Null-uuid dedup: preload the existing keys for the affected files once,
  // instead of running a SELECT per message inside the transaction.
  const subFileOf = (msg: ParsedMessage): string =>
    (msg as ParsedMessage & { sourceFile?: string }).sourceFile || parsed.sourceFile
  const nullUuidFiles = new Set<string>()
  for (const msg of parsed.messages) if (!msg.uuid) nullUuidFiles.add(parsed.sourceFile)
  for (const msg of parsed.subagentMessages ?? []) if (!msg.uuid) nullUuidFiles.add(subFileOf(msg))
  const existingNullKeys = new Set<string>()
  if (nullUuidFiles.size > 0) {
    const rows = db
      .select({
        sourceFile: rawMessages.sourceFile,
        timestamp: rawMessages.timestamp,
        type: rawMessages.type,
        parentUuid: rawMessages.parentUuid
      })
      .from(rawMessages)
      .where(and(inArray(rawMessages.sourceFile, [...nullUuidFiles]), isNull(rawMessages.uuid)))
      .all()
    for (const r of rows)
      existingNullKeys.add(nullKey(r.sourceFile, r.timestamp, r.type, r.parentUuid))
  }

  // Another connection may write too, so take the write lock before reading anything.
  db.transaction(
    (tx) => {
      const now = new Date().toISOString()
      const projectPathEncoded = parsed.projectPathEncoded

      storeActivityEvidence(tx, parsed, now)

      const store = (msg: ParsedMessage, sourceFile: string, isSubagent: number): void => {
        const row: RawMessageRow = {
          sourceFile,
          claudeSessionId: msg.sessionId || null,
          type: msg.type,
          timestamp: msg.timestamp,
          cwd: msg.cwd,
          gitBranch: msg.gitBranch,
          model: msg.model,
          inputTokens: msg.usage?.inputTokens ?? 0,
          outputTokens: msg.usage?.outputTokens ?? 0,
          cacheCreationInputTokens: msg.usage?.cacheCreationInputTokens ?? 0,
          cacheReadInputTokens: msg.usage?.cacheReadInputTokens ?? 0,
          uuid: msg.uuid || null,
          parentUuid: msg.parentUuid,
          isToolResult: msg.isToolResult ? 1 : 0,
          hasToolUse: msg.hasToolUse ? 1 : 0,
          toolNames: msg.toolNames.length > 0 ? JSON.stringify(msg.toolNames) : null,
          isSubagent,
          projectPathEncoded,
          createdAt: now
        }
        if (row.uuid) return writes.store(row)
        // Without a uuid, dedup on (sourceFile, timestamp, type, parentUuid) via preloaded keys.
        const key = nullKey(sourceFile, msg.timestamp, msg.type, msg.parentUuid)
        if (existingNullKeys.has(key)) return writes.refreshWithoutUuid(row)
        existingNullKeys.add(key)
        writes.store(row)
      }
      for (const msg of parsed.messages) store(msg, parsed.sourceFile, 0)
      for (const msg of parsed.subagentMessages ?? []) store(msg, subFileOf(msg), 1)

      const { sourceFile } = parsed
      for (const timestamp of parsed.progressTimestamps)
        writes.storeProgress({ sourceFile, timestamp, isSubagent: 0 })
      for (const timestamp of parsed.subagentProgressTimestamps ?? [])
        writes.storeProgress({ sourceFile, timestamp, isSubagent: 1 })
    },
    { behavior: 'immediate' }
  )
}
