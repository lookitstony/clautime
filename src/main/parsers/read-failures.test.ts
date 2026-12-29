// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const locked = vi.hoisted(() => new Set<string>())
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  const guard =
    (read: (path: string, ...rest: unknown[]) => Promise<unknown>) =>
    async (path: string, ...rest: unknown[]) => {
      if (locked.has(path)) throw Object.assign(new Error('locked'), { code: 'EPERM', errno: -1 })
      return read(path, ...rest)
    }
  return { ...fs, readdir: guard(fs.readdir as never), readFile: guard(fs.readFile as never) }
})
vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { collectUnreadable } from './read-failures'
import { discoverSessionFiles, parseSessionFile } from './session-parser'
import { discoverCodexSessionFiles, parseCodexSessionFile } from './codex-parser'
import { discoverGeminiSessionFiles, parseGeminiSessionFile } from './gemini-parser'
import { discoverOpencodeSessionFiles, parseOpencodeSessionFile } from './opencode-parser'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'clautime-read-'))
  locked.clear()
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const write = (parts: string[], text = '{}'): string => {
  mkdirSync(join(root, ...parts.slice(0, -1)), { recursive: true })
  writeFileSync(join(root, ...parts), text)
  return join(root, ...parts)
}
const failures = async (read: () => Promise<unknown>): Promise<string[]> =>
  (await collectUnreadable(read)).unreadable
const damage = async (read: () => Promise<unknown>): Promise<string[]> =>
  (await collectUnreadable(read)).damaged

it.each([
  ['claude', 'projects/p/s.jsonl', ['projects', 'projects/p'], discoverSessionFiles],
  ['codex', '2026/12/14/r.jsonl', ['2026', '2026/12', '2026/12/14'], discoverCodexSessionFiles],
  ['gemini', 'p/chats/session-1.json', ['p/chats'], discoverGeminiSessionFiles],
  ['opencode', 'session/p/ses_1.json', ['session', 'session/p'], discoverOpencodeSessionFiles]
])(
  'reports each %s folder it cannot list, but not a missing one',
  async (_, file, folders, run) => {
    expect(await failures(() => run(root))).toEqual([])
    write(file.split('/'))
    expect(await failures(() => run(root))).toEqual([])
    for (const folder of folders.map((f) => join(root, f))) {
      locked.clear()
      locked.add(folder)
      expect(await failures(() => run(root))).toEqual([folder])
    }
  }
)

it('reports a transcript it cannot read', async () => {
  // Reading a folder as a file fails the way a locked file does.
  const folder = join(root, 'x.jsonl')
  mkdirSync(folder)
  expect(await failures(() => parseSessionFile(folder))).toEqual([folder])
  expect(await failures(() => parseCodexSessionFile(folder))).toEqual([folder])
  expect(await failures(() => parseSessionFile(join(root, 'gone.jsonl')))).toEqual([])
})

it('reports Claude subagent files it cannot read', async () => {
  const main = write(['p', 's.jsonl'], JSON.stringify({ type: 'user', sessionId: 's' }) + '\n')
  expect(await failures(() => parseSessionFile(main))).toEqual([])
  write(['p', 's', 'subagents', 'a.jsonl'])
  const folder = join(root, 'p', 's', 'subagents')
  locked.add(folder)
  expect(await failures(() => parseSessionFile(main))).toEqual([folder])
})

it('reports a cut-off Gemini file, and a project marker until it can be read', async () => {
  const cut = write(['p', 'chats', 'session-1.json'], '{"messages": [')
  expect(await failures(() => parseGeminiSessionFile(cut))).toEqual([cut])
  utimesSync(cut, 1, 1)
  expect(await damage(() => parseGeminiSessionFile(cut))).toEqual([cut])
  const chat = write(
    ['p', 'chats', 'session-2.json'],
    JSON.stringify({
      sessionId: 'g',
      messages: [{ type: 'user', timestamp: '2026-12-14T10:00:00Z', content: 'x' }]
    })
  )
  const marker = write(['p', '.project_root'], root)
  locked.add(marker)
  expect(await failures(() => parseGeminiSessionFile(chat))).toEqual([marker])
  locked.clear()
  expect((await parseGeminiSessionFile(chat))?.projectDirectory).toBeTruthy()
})

it('reports OpenCode messages it cannot read, but not a session without any', async () => {
  const session = write(['session', 'p', 'ses_1.json'], '{"id":"ses_1","directory":"/x"}')
  expect(await failures(() => parseOpencodeSessionFile(session))).toEqual([])
  const message = write(['message', 'ses_1', 'msg_1.json'], '{')
  utimesSync(message, 1, 1)
  expect(await damage(() => parseOpencodeSessionFile(session))).toEqual([message])
  locked.add(join(root, 'message', 'ses_1'))
  expect(await failures(() => parseOpencodeSessionFile(session))).toEqual([
    join(root, 'message', 'ses_1')
  ])
})

it('reports a chosen OpenCode folder that is missing', async () => {
  vi.stubEnv('OPENCODE_DATA_DIR', join(root, 'gone'))
  expect(await failures(() => discoverOpencodeSessionFiles())).toEqual([join(root, 'gone')])
  vi.stubEnv('OPENCODE_DATA_DIR', `${root},${join(root, 'gone')}`)
  expect(await failures(() => discoverOpencodeSessionFiles())).toEqual([])
  vi.unstubAllEnvs()
})

it('treats content a parser cannot handle as damaged, not locked', async () => {
  const main = write(['p', 's.jsonl'], JSON.stringify({ type: 'user', sessionId: 's' }) + '\n')
  const line = { type: 'assistant', message: { content: [null] } }
  const sub = write(['p', 's', 'subagents', 'a.jsonl'], JSON.stringify(line) + '\n')
  const { data, damaged } = await collectUnreadable(() => parseSessionFile(main))
  expect(damaged).toEqual([sub])
  expect(data?.messages).toHaveLength(1)
})
