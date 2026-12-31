import { createHash } from 'node:crypto'
import { journalCapturedActivity } from './folder-sync-capture'
import { activityObservers, sourceMachines } from '../db/schema/activity-observers'
import { getLocalDeviceSession } from './device-context'
import { and, eq, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import {
  activityIdentities,
  activityObservations,
  activitySources
} from '../db/schema/activity-evidence'
import type { ParsedMessage, ParsedSessionData } from '../parsers/types'

type Identity = NonNullable<ParsedMessage['activityIdentity']>
type EventKey = Pick<
  Identity,
  'eventId' | 'provider' | 'version' | 'conversationId' | 'nativeEventId'
> & {
  basis: string
}
type ObservationKind = typeof activityObservations.$inferInsert.kind

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)])
    )
  return value
}

/** Called inside the raw-message transaction. Never selects a winning correction. */
export function storeActivityEvidence<S extends Record<string, unknown>>(
  tx: BetterSQLite3Database<S>,
  parsed: ParsedSessionData,
  now: string
): void {
  const device = getLocalDeviceSession()
  const capturedObservationIds = new Set<string>()
  let machineStored = false
  // Prepared once per file; building them for every event dominated large imports.
  const value = sql.placeholder
  const findSource = tx
    .select({ observationId: activitySources.observationId })
    .from(activitySources)
    .where(
      and(
        eq(activitySources.observationId, value('observationId')),
        eq(activitySources.sourceFile, value('sourceFile')),
        eq(activitySources.isSubagent, value('isSubagent'))
      )
    )
    .prepare()
  const insertIdentity = tx
    .insert(activityIdentities)
    .values({
      eventId: value('eventId'),
      provider: value('provider'),
      identityVersion: value('identityVersion'),
      conversationId: value('conversationId'),
      basis: value('basis'),
      nativeEventId: value('nativeEventId')
    })
    .onConflictDoNothing()
    .prepare()
  const insertObservation = tx
    .insert(activityObservations)
    .values({
      id: value('id'),
      eventId: value('eventId'),
      version: 1,
      kind: value('kind'),
      payloadJson: value('payloadJson'),
      createdAt: value('createdAt')
    })
    .onConflictDoNothing()
    .prepare()
  const insertObserver = tx
    .insert(activityObservers)
    .values({
      observationId: value('observationId'),
      deviceId: device.deviceId,
      basis: 'observed'
    })
    .onConflictDoNothing()
    .prepare()
  const insertSource = tx
    .insert(activitySources)
    .values({
      observationId: value('observationId'),
      sourceFile: value('sourceFile'),
      isSubagent: value('isSubagent')
    })
    .onConflictDoNothing()
    .prepare()
  function observe(
    identity: EventKey,
    kind: ObservationKind,
    payload: Record<string, unknown>,
    sourceFile = parsed.sourceFile,
    isSubagent = false
  ): void {
    const payloadJson = JSON.stringify(canonical(payload))
    const hash = createHash('sha256')
      .update(JSON.stringify(['activity-observation', 1, identity.eventId, kind, payloadJson]))
      .digest('hex')
    const id = `observation:v1:${hash}`
    capturedObservationIds.add(id)
    if (!machineStored) {
      tx.insert(sourceMachines)
        .values({ deviceId: device.deviceId, initialName: device.machineName })
        .onConflictDoNothing()
        .run()
      machineStored = true
    }
    const source = { observationId: id, sourceFile, isSubagent: isSubagent ? 1 : 0 }
    // A stored source proves its observation and identity are stored too (foreign keys).
    if (!findSource.get(source)) {
      insertIdentity.run({
        eventId: identity.eventId,
        provider: identity.provider,
        identityVersion: identity.version,
        conversationId: identity.conversationId,
        basis: identity.basis,
        nativeEventId: identity.nativeEventId
      })
      insertObservation.run({
        id,
        eventId: identity.eventId,
        kind,
        payloadJson,
        createdAt: now
      })
      insertSource.run(source)
    }
    insertObserver.run({ observationId: id })
  }

  const opencode = parsed.opencodeActivityEvidence
  const messageIds = new Set<string>()
  function message(msg: ParsedMessage, sourceFile: string, isSubagent: boolean): void {
    const identity = msg.activityIdentity
    if (!identity) return
    messageIds.add(identity.eventId)
    // Explicit projection: no original transcript, cwd, git branch or file UUID.
    observe(
      identity,
      'message',
      {
        type: msg.type,
        timestamp: msg.timestamp,
        parentEventId: identity.parentEventId,
        model: msg.model,
        usage: msg.usage
          ? {
              inputTokens: msg.usage.inputTokens,
              outputTokens: msg.usage.outputTokens,
              cacheCreationInputTokens: msg.usage.cacheCreationInputTokens,
              cacheReadInputTokens: msg.usage.cacheReadInputTokens
            }
          : null,
        isToolResult: msg.isToolResult,
        hasToolUse: msg.hasToolUse,
        toolNames: [...new Set(msg.toolNames)].sort(),
        ...(identity.provider === 'opencode'
          ? {
              parentConversationId: opencode?.parentConversationId,
              timing: msg.completedAt ? { completedAt: msg.completedAt } : undefined
            }
          : {})
      },
      sourceFile,
      isSubagent
    )
  }
  for (const msg of parsed.messages) message(msg, parsed.sourceFile, false)
  for (const msg of parsed.subagentMessages ?? [])
    message(
      msg,
      (msg as ParsedMessage & { sourceFile?: string }).sourceFile || parsed.sourceFile,
      true
    )

  for (const activity of parsed.claudeProgressEvidence ?? [])
    observe(
      activity.identity,
      'activity',
      {
        kind: 'progress',
        progressType: activity.progressType,
        timestamp: activity.timestamp,
        parentEventId: activity.identity.parentEventId
      },
      activity.sourceFile,
      activity.isSubagent
    )

  const codex = parsed.codexActivityEvidence
  if (codex?.status === 'captured' && codex.conversationId) {
    for (const activity of codex.activities) {
      if (messageIds.has(activity.identity.eventId)) continue
      observe(activity.identity, 'activity', {
        kind: activity.kind,
        timestamp: activity.timestamp,
        parentEventId: activity.identity.parentEventId
      })
    }
    // A checkpoint can precede the first activity. Use the captured header ID,
    // never the local parser's filename-derived session fallback.
    for (const checkpoint of codex.checkpoints)
      observe(
        {
          eventId: checkpoint.id,
          provider: 'codex',
          version: codex.version,
          conversationId: codex.conversationId,
          basis: 'checkpoint',
          nativeEventId: null
        },
        'checkpoint',
        {
          previousCheckpointId: checkpoint.previousCheckpointId,
          activityEventId: checkpoint.activityEventId,
          timestamp: checkpoint.timestamp,
          totals: checkpoint.totals,
          model: checkpoint.model
        }
      )
    // Anchored progress leaves: event type and time only, never the event payload.
    for (const progress of codex.progress)
      observe(
        {
          eventId: progress.eventId,
          provider: 'codex',
          version: codex.version,
          conversationId: codex.conversationId,
          basis: 'progress',
          nativeEventId: null
        },
        'activity',
        {
          kind: 'progress',
          progressType: progress.progressType,
          timestamp: progress.timestamp,
          parentEventId: progress.parentEventId
        }
      )
  }
  const gemini = parsed.geminiActivityEvidence
  if (gemini?.status === 'captured')
    for (const activity of gemini.activities) {
      if (messageIds.has(activity.identity.eventId)) continue
      observe(activity.identity, 'activity', {
        kind: activity.kind,
        timestamp: activity.timestamp,
        parentEventId: activity.identity.parentEventId
      })
    }
  if (opencode?.status === 'captured')
    for (const activity of opencode.activities) {
      if (messageIds.has(activity.identity.eventId)) continue
      observe(activity.identity, 'activity', {
        kind: activity.kind,
        timing: activity.timing,
        parentEventId: activity.identity.parentEventId,
        parentConversationId: opencode.parentConversationId
      })
    }
  journalCapturedActivity(tx, [...capturedObservationIds])
}
