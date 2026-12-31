// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rawMessages } from '../db/schema/raw-messages'
import { scanState } from '../db/schema/scan-state'
import { sessions } from '../db/schema/sessions'
import { readLine, scanFileForSecrets, type SecretMatch } from './secret-file-work'
import { PATTERN_DEFS } from './secret-matching'

let db: BetterSQLite3Database
let sqlite: Database.Database
let dir: string
let file: string

vi.mock('electron', () => ({ Notification: vi.fn(), app: { getPath: () => dir } }))
vi.mock('electron-log/main.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('../db', () => ({ getDb: () => db }))
vi.mock('./device-context', () => ({
  getLocalDeviceSession: () => ({
    deviceId: '9b95ec41-b3b6-4cbb-b1b6-e7ce607ef222',
    machineName: 'Test'
  })
}))
vi.mock('./settings-service', () => ({
  settingsService: {
    getSetting: (key: string) =>
      key === 'claude_dir' ? dir : /^track_(codex|gemini|opencode)$/.test(key) ? 'false' : null,
    setSetting: vi.fn(),
    getAllSettings: () => ({})
  }
}))
const { secretScanService } = await import('./secret-scan-service')
const { sessionService } = await import('./session-service')
const orchestrator = await import('./parse-orchestrator')

const KEY = 'AKIAIOSFODNN7EXAMPLE'
const message = (minute: number, text: string): string =>
  JSON.stringify({
    type: 'user',
    sessionId: 'conversation',
    uuid: `message-${minute}`,
    parentUuid: null,
    timestamp: `2026-07-19T18:${String(minute).padStart(2, '0')}:00.000Z`,
    cwd: 'C:/work/app',
    message: { role: 'user', content: text }
  }) + '\n'

beforeEach(async () => {
  sqlite = new Database(':memory:')
  db = drizzle(sqlite)
  migrate(db, { migrationsFolder: join(__dirname, '../db/migrations') })
  // An empty table would start the first-run backfill instead of a normal scan.
  db.insert(rawMessages)
    .values({ sourceFile: '__seed__', type: 'assistant', timestamp: '2026-01-01T00:00:00Z' })
    .run()
  dir = await mkdtemp(join(tmpdir(), 'secret-import-'))
  await mkdir(join(dir, 'projects', 'app'), { recursive: true })
  file = join(dir, 'projects', 'app', 'conversation.jsonl')
})
afterEach(async () => {
  vi.restoreAllMocks()
  sqlite.close()
  await rm(dir, { recursive: true, force: true })
})

const redact = async (): Promise<number> => {
  await secretScanService.scanFile(file)
  return secretScanService.redactFindings()
}
const storedOffset = (): number | undefined =>
  db
    .select()
    .from(scanState)
    .all()
    .find((row) => row.filePath === file)?.lastFileSize

it('continues session import from the same line after a redaction', async () => {
  await writeFile(
    file,
    message(0, `caf\u00e9 ${KEY}`) + message(4, `${KEY} ${KEY}`) + message(8, 'x')
  )
  await utimes(file, new Date('2026-07-19T19:00:00Z'), new Date('2026-07-19T19:00:00Z'))
  await sessionService.scanSessions()
  const saved = db.select().from(sessions).all()
  const messages = db.select().from(rawMessages).all()
  expect(saved).toHaveLength(1)

  expect(await redact()).toBe(3)
  expect(storedOffset()).toBe((await stat(file)).size)
  expect((await sessionService.scanSessions()).updatedFiles).toBe(0)

  // Work added later is read on its own, not along with everything before it.
  await appendFile(file, message(12, 'more'))
  const parse = vi.spyOn(orchestrator, 'parseSessionFiles')
  expect((await sessionService.scanSessions()).updatedFiles).toBe(1)
  const [outcome] = await parse.mock.results[0].value
  expect(outcome.data.messages).toHaveLength(1)
  expect(db.select().from(rawMessages).all().slice(0, messages.length)).toEqual(messages)
  expect(db.select().from(sessions).all()).toMatchObject([
    { id: saved[0].id, startedAt: saved[0].startedAt, durationMinutes: 12 }
  ])
})

it('still imports text added before a redaction', async () => {
  await writeFile(file, message(0, KEY) + message(4, 'x'))
  await sessionService.scanSessions()
  await appendFile(file, message(8, KEY))
  expect(await redact()).toBe(2)
  const text = await readFile(file, 'utf-8')
  const added = text.split('\n')[2] + '\n'
  expect(storedOffset()).toBe(Buffer.byteLength(text) - Buffer.byteLength(added))
  expect((await sessionService.scanSessions()).updatedFiles).toBe(1)
  expect(db.select().from(sessions).all()).toMatchObject([{ durationMinutes: 8 }])
})

it('finds secrets on the same lines whatever the line endings and lengths', async () => {
  const long = `${'\u00e9\u20ac'.repeat(60_000)} ${KEY}`
  const text = ['', `${KEY}\r`, long, `a\u2028b ${KEY}`, '', KEY].join('\n')
  await writeFile(file, text)
  const matches: SecretMatch[] = []
  await scanFileForSecrets({ kind: 'scan', filePath: file, patterns: PATTERN_DEFS }, (batch) =>
    matches.push(...batch)
  )
  expect(matches.map((match) => match.lineNumber)).toEqual([2, 3, 4, 6])
  for (const [i, line] of text.split('\n').entries()) expect(await readLine(file, i + 1)).toBe(line)
  expect(await readLine(file, 7)).toBe('')
})
