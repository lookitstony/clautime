// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const fixture = vi.hoisted(() => ({ configDirs: [] as string[] }))
vi.mock('electron-log/main.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }
}))
vi.mock('./discovery-service', () => ({ getClaudeConfigDirs: async () => fixture.configDirs }))
const { liveFileTracker } = await import('./live-file-tracker')

const MINUTE = 60_000
const today = new Date(2026, 8, 13).getTime()
const noon = today + 12 * 60 * MINUTE
let root: string
let projectsDir: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'live-files-'))
  projectsDir = join(root, 'projects')
  await mkdir(projectsDir)
  fixture.configDirs = [root]
  liveFileTracker.reset()
})
afterEach(() => rm(root, { recursive: true, force: true }))

async function write(name: string, at: number): Promise<void> {
  const path = join(projectsDir, name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, '{}\n')
  await utimes(path, new Date(at), new Date(at))
}
async function active(now = noon, todayStart = today): Promise<string[]> {
  const dirs = await liveFileTracker.activeDirs(null, todayStart, now)
  return dirs
    .flatMap((d) => d.files.map((f) => f.path.slice(projectsDir.length + 1).replace(/\\/g, '/')))
    .sort()
}

it("finds today's transcripts and subagents at first use, not older or unrelated files", async () => {
  await write('C--a/today.jsonl', noon)
  await write('C--a/old.jsonl', today - 1)
  await write('C--a/notes.txt', noon)
  await write('C--b/chat/subagents/agent.jsonl', noon)
  await write('C--b/chat/other/agent.jsonl', noon)
  expect(await active()).toEqual(['C--a/today.jsonl', 'C--b/chat/subagents/agent.jsonl'])
  const dirs = await liveFileTracker.activeDirs(null, today, noon)
  expect(dirs.find((d) => d.dirName === 'C--b')!.files[0].isSubagent).toBe(true)
})

it('adds files from watcher events without another full check', async () => {
  liveFileTracker.setWatched(projectsDir, true)
  expect(await active()).toEqual([])
  const fullCheck = vi.spyOn(liveFileTracker, '_fullCheck')
  await write('C--a/new.jsonl', noon)
  await write('C--a/chat/subagents/agent.jsonl', noon)
  liveFileTracker.noteChange(projectsDir, 'C--a\\new.jsonl')
  liveFileTracker.noteChange(projectsDir, 'C--a/chat/subagents/agent.jsonl')
  liveFileTracker.noteChange(projectsDir, 'C--a')
  expect(await active()).toEqual(['C--a/chat/subagents/agent.jsonl', 'C--a/new.jsonl'])
  expect(fullCheck).not.toHaveBeenCalled()
  fullCheck.mockRestore()
})

it('finds a missed file after lost events, and at the regular full check', async () => {
  liveFileTracker.setWatched(projectsDir, true)
  await active()
  await write('C--a/one.jsonl', noon)
  expect(await active()).toEqual([])
  liveFileTracker.noteChange(projectsDir, null)
  expect(await active()).toEqual(['C--a/one.jsonl'])
  await write('C--a/two.jsonl', noon)
  expect(await active(noon + 4 * MINUTE)).toEqual(['C--a/one.jsonl'])
  expect(await active(noon + 5 * MINUTE)).toEqual(['C--a/one.jsonl', 'C--a/two.jsonl'])
})

it('checks every time when the watcher is not working', async () => {
  liveFileTracker.setWatched(projectsDir, true)
  await active()
  liveFileTracker.setWatched(projectsDir, false)
  await active()
  await write('C--a/new.jsonl', noon)
  expect(await active()).toEqual(['C--a/new.jsonl'])
})

it("drops yesterday's files after midnight and picks them up when written again", async () => {
  liveFileTracker.setWatched(projectsDir, true)
  await write('C--a/chat.jsonl', noon)
  expect(await active()).toEqual(['C--a/chat.jsonl'])
  const tomorrow = new Date(2026, 8, 14).getTime()
  expect(await active(tomorrow + 1000, tomorrow)).toEqual([])
  await write('C--a/chat.jsonl', tomorrow + 5000)
  liveFileTracker.noteChange(projectsDir, 'C--a\\chat.jsonl')
  expect(await active(tomorrow + 6000, tomorrow)).toEqual(['C--a/chat.jsonl'])
})

it('forgets deleted files but keeps one changed while it was being checked', async () => {
  liveFileTracker.setWatched(projectsDir, true)
  await write('C--a/gone.jsonl', noon)
  await active()
  await rm(join(projectsDir, 'C--a/gone.jsonl'))
  expect(await active()).toEqual([])
  expect(liveFileTracker._files.size).toBe(0)

  await active()
  liveFileTracker.noteChange(projectsDir, 'C--a/back.jsonl')
  const check = active()
  await Promise.resolve()
  liveFileTracker.noteChange(projectsDir, 'C--a/back.jsonl')
  await check
  expect(liveFileTracker._files.size).toBe(1)
})

it('switches folders at once when the Claude folder setting changes', async () => {
  liveFileTracker.setWatched(projectsDir, true)
  await write('C--a/chat.jsonl', noon)
  await active()
  const other = join(root, 'other')
  await mkdir(join(other, 'projects', 'C--z'), { recursive: true })
  await writeFile(join(other, 'projects', 'C--z', 'z.jsonl'), '{}\n')
  const dirs = await liveFileTracker.activeDirs(other, today, noon)
  expect(dirs.map((d) => d.dirName)).toEqual(['C--z'])
})

it('retries an unreadable folder on the next check', async () => {
  liveFileTracker.setWatched(projectsDir, true)
  await rm(projectsDir, { recursive: true })
  expect(await active()).toEqual([])
  await write('C--a/chat.jsonl', noon)
  expect(await active()).toEqual(['C--a/chat.jsonl'])
})

it('finds a new Claude profile within 30 seconds', async () => {
  fixture.configDirs = []
  expect(await active()).toEqual([])
  await write('C--a/chat.jsonl', noon)
  fixture.configDirs = [root]
  expect(await active(noon + 30_000)).toEqual(['C--a/chat.jsonl'])
})
