import { parentPort, workerData } from 'node:worker_threads'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { configureConnection } from '../db/connection'
import { shareLocalDeviceSession, type getLocalDeviceSession } from '../services/device-context'
import { storeParsedSession } from '../services/session-import-store'
import type { ParsedSessionData } from '../parsers/types'

export interface SessionImportWorkerData {
  databasePath: string
  device: ReturnType<typeof getLocalDeviceSession>
}

export type SessionImportResponse = { kind: 'done' } | { kind: 'error'; message: string }

const { databasePath, device } = workerData as SessionImportWorkerData
shareLocalDeviceSession(device)
const sqlite = new Database(databasePath, { fileMustExist: true })
configureConnection(sqlite)
const db = drizzle(sqlite)

parentPort!.on('message', (parsed: ParsedSessionData) => {
  let response: SessionImportResponse = { kind: 'done' }
  try {
    storeParsedSession(db, parsed)
  } catch (error) {
    response = { kind: 'error', message: error instanceof Error ? error.message : String(error) }
  }
  parentPort!.postMessage(response)
})
