// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'

const askClaude = vi.fn()
vi.mock('./ask-claude', () => ({
  AI_MODEL: 'test',
  askClaude: (...a: unknown[]) => askClaude(...a)
}))
vi.mock('electron-log/main.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('../db', () => ({ getDb: () => ({}) }))
vi.mock('./credential-service', () => ({ credentialService: { getApiKey: () => 'key' } }))
vi.mock('./git-service', () => ({ gitService: {} }))
vi.mock('./settings-service', () => ({ settingsService: { getSetting: () => null } }))
const { aiService } = await import('./ai-service')

const commits = ['ABC-1: fix login', 'ABC-2: add export']
const summarize = (): ReturnType<typeof aiService.summarizeSessionGroup> =>
  aiService.summarizeSessionGroup([], 'Site', commits, 80)

beforeEach(() => askClaude.mockReset())

it('labels AI lines and matches them to tickets', async () => {
  askClaude.mockResolvedValue('Fixed login\nAdded export')
  expect(await summarize()).toEqual({
    source: 'ai',
    lines: [
      { ticket: 'ABC-1', description: 'Fixed login' },
      { ticket: 'ABC-2', description: 'Added export' }
    ]
  })
})

it('asks again when a line is too long', async () => {
  askClaude
    .mockResolvedValueOnce(`${'long '.repeat(30)}\nAdded export`)
    .mockResolvedValueOnce('Fixed login\nAdded export')
  expect(await summarize()).toMatchObject({ source: 'ai' })
  expect(askClaude).toHaveBeenCalledTimes(2)
})

it('uses labelled commit messages when a line stays missing', async () => {
  askClaude.mockResolvedValue('Fixed login')
  const result = await summarize()
  expect(askClaude).toHaveBeenCalledTimes(2)
  expect(result).toMatchObject({
    source: 'commit',
    lines: [{ ticket: 'ABC-1' }, { ticket: 'ABC-2' }]
  })
})

it('does not ask again after the request itself failed', async () => {
  askClaude.mockResolvedValue(null)
  expect(await summarize()).toMatchObject({ source: 'commit' })
  expect(askClaude).toHaveBeenCalledTimes(1)
})
