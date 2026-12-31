// @vitest-environment node
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ParsedSessionData } from '../parsers/types'

const h = vi.hoisted(() => ({
  respond: (_worker: { emit: (event: string, value: unknown) => void }): void => {},
  started: 0,
  events: [] as string[],
  store: vi.fn()
}))
vi.mock('electron-log/main.js', () => ({ default: { warn: vi.fn() } }))
vi.mock('node:fs', () => ({ existsSync: () => true }))
vi.mock('../db', () => ({ getDb: () => 'db', getDatabasePath: () => 'file.db' }))
vi.mock('./device-context', () => ({ getLocalDeviceSession: () => ({}) }))
vi.mock('./session-import-store', () => ({ storeParsedSession: h.store }))
vi.mock('node:worker_threads', () => ({
  Worker: class extends EventEmitter {
    constructor() {
      super()
      h.started++
    }
    postMessage(parsed: ParsedSessionData): void {
      h.events.push(`worker ${parsed.sourceFile}`)
      setImmediate(() => h.respond(this))
    }
    async terminate(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 5))
      h.events.push('stopped')
    }
  }
}))

import { saveParsedSessions } from './session-import-runner'

const files = ['a', 'b'].map((sourceFile) => ({ sourceFile }) as ParsedSessionData)

beforeEach(() => {
  vi.stubEnv('VITEST', '')
  h.events = []
  h.started = 0
  h.store.mockReset().mockImplementation((_db, { sourceFile }) => {
    h.events.push(`main ${sourceFile}`)
  })
})
afterEach(() => vi.unstubAllEnvs())

it.each([
  ['reports an error', (w) => w.emit('message', { kind: 'error', message: 'disk full' })],
  ['crashes', (w) => w.emit('error', new Error('crash'))],
  ['exits', (w) => w.emit('exit', 0)]
] as [string, typeof h.respond][])(
  'saves every file on the main thread, after the worker is gone, when it %s',
  async (_name, respond) => {
    h.respond = respond
    await saveParsedSessions(files)
    expect(h.events).toEqual(['worker a', 'stopped', 'main a', 'main b'])
  }
)

it('fails when the main thread cannot save the file either', async () => {
  h.respond = (w) => w.emit('error', new Error('crash'))
  h.store.mockImplementation(() => {
    throw new Error('disk full')
  })
  await expect(saveParsedSessions(files)).rejects.toThrow('disk full')
})

it('uses one worker for every file', async () => {
  h.respond = (w) => w.emit('message', { kind: 'done' })
  await saveParsedSessions(files)
  await saveParsedSessions(files)
  expect(h.started).toBe(1)
  expect(h.store).not.toHaveBeenCalled()
})
