// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron-log/main.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

const askClaude = vi.fn()
vi.mock('./ask-claude', () => ({ askClaude: (...a: unknown[]) => askClaude(...a) }))
const { buildLineDescription, fitMemo, writeAiMemo } = await import('./invoice-memo')

beforeEach(() => askClaude.mockReset())

const PERIOD = '12/14/26 – 12/20/26'
const sentence = (n: number): string => `Sentence ${n} ${'word '.repeat(30)}end.`
const input = {
  apiKey: 'test',
  periodLabel: PERIOD,
  projectNames: ['Site'],
  tickets: [],
  lineDescriptions: ['Fixed login', 'Added export'],
  budget: 482
}
it('leaves a memo within the budget alone', () => {
  expect(fitMemo(`${PERIOD}\nDone.`, 482)).toBe(`${PERIOD}\nDone.`)
})

it('keeps the whole sentences that fit', () => {
  const memo = `${PERIOD}\n${[1, 2, 3, 4].map(sentence).join(' ')}`
  expect(memo.length).toBeGreaterThan(482)
  expect(fitMemo(memo, 482)).toBe(`${PERIOD}\n${[1, 2].map(sentence).join(' ')}`)
})

it('does not end a sentence inside a version number', () => {
  const memo = `${PERIOD}\nShipped it. Released version 1.4 ${'and more '.repeat(60)}`
  expect(fitMemo(memo, 100)).toBe(`${PERIOD}\nShipped it.`)
})

it('cuts one overlong sentence at a word', () => {
  const memo = `${PERIOD}\n${'improved '.repeat(80)}`
  const fitted = fitMemo(memo, 482)
  expect(fitted.length).toBeLessThanOrEqual(482)
  expect(fitted).toMatch(/ improved\.\.\.$/)
})

it('asks once more when the memo is too long', async () => {
  const long = `${PERIOD}\n${[1, 2, 3, 4].map(sentence).join(' ')}`
  askClaude.mockResolvedValueOnce(long).mockResolvedValueOnce(`${PERIOD}\nShort.`)
  expect(await writeAiMemo(input)).toBe(`${PERIOD}\nShort.`)
})

it('shortens the memo instead of discarding it when both tries are too long', async () => {
  askClaude.mockResolvedValue(`${PERIOD}\n${[1, 2, 3, 4].map(sentence).join(' ')}`)
  const memo = await writeAiMemo(input)
  expect(memo).toContain('Sentence 1')
  expect(memo!.length).toBeLessThanOrEqual(482)
  expect(askClaude).toHaveBeenCalledTimes(2)
})

it('returns null when the request fails', async () => {
  askClaude.mockResolvedValue(null)
  expect(await writeAiMemo(input)).toBeNull()
})

it('keeps commit messages whole when they fit', () => {
  const lines = [
    { ticket: 'ABC-1', description: 'fix login' },
    { ticket: null, description: 'add export' }
  ]
  expect(buildLineDescription('12/14/26 Site:', { lines }, 500)).toBe(
    '12/14/26 Site:\n  ABC-1: fix login\n  add export'
  )
})

it('cuts only the long commit messages to fit the line limit', () => {
  const lines = [
    { ticket: 'ABC-1', description: 'fix login' },
    { ticket: 'ABC-2', description: 'rework the importer '.repeat(40).trim() },
    { ticket: 'ABC-3', description: 'tidy up reports '.repeat(40).trim() }
  ]
  const text = buildLineDescription('12/14/26 Site:', { lines }, 500)
  expect(text.length).toBeLessThanOrEqual(500)
  expect(text.length).toBeGreaterThan(440)
  expect(text).toContain('ABC-1: fix login\n')
  expect(text).toMatch(/ABC-2: rework .*\.\.\.\n {2}ABC-3: tidy .*\.\.\.$/)
})

it('cuts a single commit message with no spaces', () => {
  const text = buildLineDescription(
    '12/14/26 Site:',
    { lines: [{ ticket: null, description: 'x'.repeat(900) }] },
    500
  )
  expect(text.length).toBeLessThanOrEqual(500)
  expect(text).toMatch(/xxx\.\.\.$/)
})
