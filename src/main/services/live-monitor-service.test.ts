// @vitest-environment node
import { beforeAll, beforeEach, afterAll, afterEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { join } from 'node:path'
import { sessions } from '../db/schema/sessions'
import { projects } from '../db/schema/projects'
import { clients } from '../db/schema/clients'
import { gitCommits } from '../db/schema/git-commits'

let sqlite: Database.Database
let db: ReturnType<typeof drizzle>
vi.mock('../db', () => ({ getDb: () => db }))
const fromWebContents = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents },
  Notification: vi.fn(),
  shell: {}
}))
vi.mock('electron-log/main.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }
}))
vi.mock('./widget-service', () => ({ widgetService: {} }))
vi.mock('./settings-service', () => ({ settingsService: { getSetting: () => null } }))
const { liveMonitorService } = await import('./live-monitor-service')
const { clientProjectService } = await import('./client-project-service')

beforeAll(() => {
  sqlite = new Database(':memory:')
  db = drizzle(sqlite)
  migrate(db, { migrationsFolder: join(__dirname, '../db/migrations') })
})
beforeEach(() => {
  db.delete(gitCommits).run()
  db.delete(sessions).run()
  db.delete(projects).run()
  db.delete(clients).run()
  vi.spyOn(liveMonitorService, 'getLatestPromptTimestamps').mockResolvedValue(new Map())
})
afterEach(() => vi.restoreAllMocks())
afterAll(() => sqlite.close())

it('counts four overlapping worktrees as one hour on the main project', async () => {
  const client = clientProjectService.createClient({ name: 'Client' })
  clientProjectService.createProject({
    clientId: client.id,
    name: 'Trident',
    directoryPath: 'C:\\repo'
  })
  const start = new Date()
  start.setHours(10, 0, 0, 0)
  for (let i = 0; i < 4; i++) {
    db.insert(sessions)
      .values({
        projectPath: `C:\\repo\\.claude\\worktrees\\feature-${i}`,
        startedAt: start.toISOString(),
        endedAt: new Date(+start + 60 * 60_000).toISOString(),
        durationMinutes: 60
      })
      .run()
  }
  clientProjectService.attributeSessions()
  const result = await liveMonitorService.getProjectLiveStatuses()
  expect(result).toHaveLength(1)
  expect(result[0]).toMatchObject({ projectName: 'Trident', totalHours: '1h', sessionCount: 4 })
})

it('clips at local midnight, merges partial overlap, and preserves separate intervals', async () => {
  const client = clientProjectService.createClient({ name: 'Client' })
  const project = clientProjectService.createProject({
    clientId: client.id,
    name: 'Trident',
    directoryPath: 'C:\\repo'
  })
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  for (const [start, end] of [
    [-30, 30],
    [15, 60],
    [120, 150]
  ]) {
    db.insert(sessions)
      .values({
        projectPath: 'C:\\repo',
        projectId: project.id,
        startedAt: new Date(+midnight + start * 60_000).toISOString(),
        endedAt: new Date(+midnight + end * 60_000).toISOString(),
        durationMinutes: end - start
      })
      .run()
  }
  expect((await liveMonitorService.getProjectLiveStatuses())[0].totalHours).toBe('1h 30m')
})

it('counts staggered worktrees with an hour of overlap as two hours', async () => {
  const client = clientProjectService.createClient({ name: 'Client' })
  clientProjectService.createProject({
    clientId: client.id,
    name: 'Project',
    directoryPath: 'C:\\repo'
  })
  const start = new Date()
  start.setHours(9, 0, 0, 0)
  for (const offset of [0, 30]) {
    db.insert(sessions)
      .values({
        projectPath: `C:\\repo\\.claude\\worktrees\\feature-${offset}`,
        startedAt: new Date(+start + offset * 60_000).toISOString(),
        endedAt: new Date(+start + (offset + 90) * 60_000).toISOString(),
        durationMinutes: 90
      })
      .run()
  }
  clientProjectService.attributeSessions()
  const result = await liveMonitorService.getProjectLiveStatuses()
  expect(result).toHaveLength(1)
  expect(result[0]).toMatchObject({ totalHours: '2h', sessionCount: 2 })
})

it("counts only today's commits, per project", async () => {
  const client = clientProjectService.createClient({ name: 'Client' })
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const at = (minutes: number): string => new Date(+midnight + minutes * 60_000).toISOString()
  const ids = ['one', 'two', 'three'].map((name) => {
    const { id } = clientProjectService.createProject({
      clientId: client.id,
      name,
      directoryPath: `C:\\${name}`
    })
    db.insert(sessions)
      .values({
        projectPath: `C:\\${name}`,
        projectId: id,
        startedAt: at(0),
        endedAt: at(30),
        durationMinutes: 30
      })
      .run()
    return id
  })
  const commit = (projectId: number | null, minutes: number): void => {
    db.insert(gitCommits)
      .values({
        projectId,
        hash: `${projectId}-${minutes}`,
        message: 'm',
        authorName: 'a',
        authorEmail: 'a@example.com',
        committedAt: at(minutes)
      })
      .run()
  }
  commit(ids[0], -1)
  commit(ids[0], 0)
  commit(ids[0], 5)
  commit(ids[1], 5)
  commit(ids[2], -5)
  commit(null, 5)
  const result = await liveMonitorService.getProjectLiveStatuses()
  expect(ids.map((id) => result.find((p) => p.projectId === id)!.totalCommits)).toEqual([2, 1, 0])
})

it('works out statuses once for all on-screen windows, and not at all without one', async () => {
  const fakeWindow = (shown: { visible?: boolean; minimized?: boolean; destroyed?: boolean }) => {
    const contents = { isDestroyed: () => !!shown.destroyed, send: vi.fn() }
    return {
      contents: contents as never,
      send: contents.send,
      isVisible: () => shown.visible !== false,
      isMinimized: () => !!shown.minimized
    }
  }
  const first = fakeWindow({})
  const second = fakeWindow({})
  const hidden = fakeWindow({ visible: false })
  const minimized = fakeWindow({ minimized: true })
  const destroyed = fakeWindow({ destroyed: true })
  const all = [first, second, hidden, minimized, destroyed]
  fromWebContents.mockImplementation((c) => all.find((w) => w.contents === c))
  const compute = vi.spyOn(liveMonitorService, 'getProjectLiveStatuses').mockResolvedValue([])

  for (const w of [hidden, minimized, destroyed]) {
    liveMonitorService.setStatusUpdates(w.contents, true)
  }
  await liveMonitorService._pushStatuses()
  expect(compute).not.toHaveBeenCalled()

  liveMonitorService.setStatusUpdates(first.contents, true)
  liveMonitorService.setStatusUpdates(second.contents, true)
  await liveMonitorService._pushStatuses()
  expect(compute).toHaveBeenCalledOnce()
  expect(first.send).toHaveBeenCalledExactlyOnceWith('live:projectStatuses', [])
  expect(second.send).toHaveBeenCalledOnce()
  expect(hidden.send).not.toHaveBeenCalled()

  liveMonitorService.setStatusUpdates(first.contents, false)
  await liveMonitorService._pushStatuses()
  expect(first.send).toHaveBeenCalledOnce()
  expect(second.send).toHaveBeenCalledTimes(2)
  liveMonitorService._statusWindows.clear()
})
