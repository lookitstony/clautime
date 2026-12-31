// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  session: { _scanInProgress: false, scanSessions: vi.fn() },
  attributeSessions: vi.fn(),
  settings: new Map<string, string>()
}))
vi.mock('./settings-service', () => ({
  settingsService: {
    getSetting: (key: string) => mocks.settings.get(key) ?? null,
    setSetting: (key: string, value: string) => mocks.settings.set(key, value)
  }
}))
vi.mock('./session-service', () => ({ sessionService: mocks.session }))
vi.mock('./client-project-service', () => ({
  clientProjectService: { attributeSessions: mocks.attributeSessions }
}))
import { importSessionsBeforeBilling } from './session-import-gate'

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  mocks.session._scanInProgress = false
  mocks.session.scanSessions.mockResolvedValue({})
})
afterEach(() => vi.useRealTimers())

it('stays blocked while an import runs, then imports the rest and attributes it', async () => {
  mocks.session._scanInProgress = true
  const done = vi.fn()
  const gate = importSessionsBeforeBilling().then(done)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(done).not.toHaveBeenCalled()
  expect(mocks.session.scanSessions).not.toHaveBeenCalled()

  mocks.session._scanInProgress = false
  await vi.advanceTimersByTimeAsync(100)
  await gate
  expect(mocks.session.scanSessions).toHaveBeenCalledExactlyOnceWith()
  expect(mocks.attributeSessions.mock.invocationCallOrder[0]).toBeGreaterThan(
    mocks.session.scanSessions.mock.invocationCallOrder[0]
  )
})

it('refuses to continue when the import fails', async () => {
  mocks.session.scanSessions.mockRejectedValue(new Error('scan failed'))
  await expect(importSessionsBeforeBilling()).rejects.toThrow('scan failed')
})

it('refuses to bill while a session file cannot be read, unless told to', async () => {
  mocks.session.scanSessions.mockResolvedValue({ unreadable: ['a', 'b', 'c', 'd'] })
  await expect(importSessionsBeforeBilling()).rejects.toMatchObject({
    code: 'SESSIONS_UNREADABLE',
    message: "ClauTime couldn't read a, b, c and 1 more."
  })
  expect(mocks.attributeSessions).toHaveBeenCalledTimes(1)
  await expect(importSessionsBeforeBilling(true)).resolves.toBeUndefined()
  // A file the user was not told about is never left out.
  mocks.session.scanSessions.mockResolvedValue({ unreadable: ['a', 'new'] })
  await expect(importSessionsBeforeBilling(true)).rejects.toThrow('new')
})

it('scans for each of two requests made at once', async () => {
  mocks.session.scanSessions.mockImplementation(async () => {
    expect(mocks.session._scanInProgress).toBe(false)
    mocks.session._scanInProgress = true
    await new Promise((resolve) => setTimeout(resolve, 50))
    mocks.session._scanInProgress = false
    return {}
  })
  const both = Promise.all([importSessionsBeforeBilling(), importSessionsBeforeBilling()])
  await vi.advanceTimersByTimeAsync(500)
  await both
  expect(mocks.session.scanSessions).toHaveBeenCalledTimes(2)
})

it('remembers a damaged file once accepted, but keeps asking about a locked one', async () => {
  mocks.session.scanSessions.mockResolvedValue({ damaged: ['broken'], unreadable: ['locked'] })
  await expect(importSessionsBeforeBilling()).rejects.toThrow("couldn't read locked, broken.")
  await importSessionsBeforeBilling(true)
  await expect(importSessionsBeforeBilling()).rejects.toThrow("couldn't read locked.")
  mocks.session.scanSessions.mockResolvedValue({ damaged: ['broken'] })
  await expect(importSessionsBeforeBilling()).resolves.toBeUndefined()
})
