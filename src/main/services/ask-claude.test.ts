// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { askClaude } from './ask-claude'

vi.mock('electron-log/main.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

let clock = Date.now()
beforeEach(() => {
  vi.useFakeTimers()
  // Start each test after any pause the previous one caused.
  vi.setSystemTime((clock += 3_600_000))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const good = (): Response => Response.json({ content: [{ type: 'text', text: ' Done. ' }] })
const status = (code: number, headers = {}): Response =>
  new Response('no', { status: code, headers })

async function ask(
  ...replies: Array<() => Response>
): Promise<{ text: string | null; calls: number }> {
  const fetchMock = vi.fn(async () => {
    const next = replies.length > 1 ? replies.shift()! : replies[0]
    return next()
  })
  vi.stubGlobal('fetch', fetchMock)
  const result = askClaude('key', 'prompt', 100, 'test')
  await vi.runAllTimersAsync()
  return { text: await result, calls: fetchMock.mock.calls.length }
}

it('returns the trimmed text', async () => {
  expect(await ask(good)).toEqual({ text: 'Done.', calls: 1 })
})

it('retries overloads and network errors', async () => {
  const offline = (): Response => {
    throw new TypeError('fetch failed')
  }
  expect(await ask(() => status(529), offline, good)).toEqual({ text: 'Done.', calls: 3 })
})

it('gives up after three attempts', async () => {
  expect(await ask(() => status(500))).toEqual({ text: null, calls: 3 })
})

it('does not retry a rejected key', async () => {
  expect(await ask(() => status(401))).toEqual({ text: null, calls: 1 })
})

it('waits as long as a rate limit asks', async () => {
  const replies = [status(429, { 'retry-after': '5' }), good()]
  const fetchMock = vi.fn(async () => replies.shift()!)
  vi.stubGlobal('fetch', fetchMock)
  const result = askClaude('key', 'prompt', 100, 'test')
  await vi.advanceTimersByTimeAsync(4900)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(200)
  expect(await result).toBe('Done.')
})

it('skips other requests for a minute after giving up, then tries again', async () => {
  await ask(() => status(503))
  expect(await ask(good)).toEqual({ text: null, calls: 0 })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await ask(good)).toEqual({ text: 'Done.', calls: 1 })
})

it('keeps asking after a rejected request', async () => {
  await ask(() => status(400))
  expect(await ask(good)).toEqual({ text: 'Done.', calls: 1 })
})
