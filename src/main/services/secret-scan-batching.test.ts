// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { secretFindings, secretScanState } from '../db/schema/secret-findings'

let db: BetterSQLite3Database
let sqlite: Database.Database
let dir: string

vi.mock('electron', () => ({ Notification: vi.fn() }))
vi.mock('electron-log/main.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('../db', () => ({ getDb: () => db }))
vi.mock('./settings-service', () => ({
  settingsService: {
    getSetting: () => null,
    setSetting: vi.fn()
  }
}))
const { secretScanService } = await import('./secret-scan-service')

beforeEach(async () => {
  sqlite = new Database(':memory:')
  db = drizzle(sqlite)
  migrate(db, { migrationsFolder: join(__dirname, '../db/migrations') })
  dir = await mkdtemp(join(tmpdir(), 'secret-batch-'))
  // Never read the real patterns file.
  vi.spyOn(secretScanService, 'getCustomPatterns').mockReturnValue([])
})
afterEach(async () => {
  sqlite.close()
  await rm(dir, { recursive: true, force: true })
})

const KEY = 'AKIAIOSFODNN7EXAMPLE'
const state = { mtime: new Date('2026-01-01T00:00:00.000Z'), size: 10 }

it('stores every match with its line, across lines and insert batches', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, ['none', `${KEY} ${KEY}`, ...Array(1200).fill(KEY)].join('\n'))
  expect(await secretScanService.scanFile(file, state)).toBe(1202)
  const lines = db.select({ line: secretFindings.lineNumber }).from(secretFindings).all()
  expect(lines).toHaveLength(1202)
  expect(lines.slice(0, 3).map((row) => row.line)).toEqual([2, 2, 3])
  expect(lines[1201].line).toBe(1202)
  expect(db.select().from(secretScanState).get()).toMatchObject({
    filePath: file,
    findingCount: 1202,
    lastFileSize: 10
  })
})

it('lets other work run while matching a large file', async () => {
  const file = join(dir, 'big.jsonl')
  await writeFile(file, Array(6000).fill('some ordinary transcript text '.repeat(40)).join('\n'))
  const yields = vi.spyOn(globalThis, 'setImmediate')
  await secretScanService.scanFile(file)
  const count = yields.mock.calls.length
  yields.mockRestore()
  expect(count).toBeGreaterThan(0)
})

it('applies enabled custom patterns to every line', async () => {
  vi.mocked(secretScanService.getCustomPatterns).mockReturnValue([
    {
      id: 'mine',
      label: 'Mine',
      source: 'zz-[0-9]+',
      flags: '',
      severity: 'high',
      redactLabel: 'MINE',
      enabled: true
    } as ReturnType<typeof secretScanService.getCustomPatterns>[number]
  ])
  const file = join(dir, 'a.jsonl')
  await writeFile(file, 'padding padding zz-1\nzz-2\nzz-3 zz-4')
  await secretScanService.scanFile(file)
  const rows = db.select().from(secretFindings).all()
  expect(rows.map((row) => [row.secretType, row.lineNumber])).toEqual([
    ['custom:mine', 1],
    ['custom:mine', 2],
    ['custom:mine', 3],
    ['custom:mine', 3]
  ])
})

it("replaces a file's findings on a rescan", async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, `${KEY}\n${KEY}`)
  await secretScanService.scanFile(file, state)
  await writeFile(file, KEY)
  await secretScanService.scanFile(file, state)
  expect(db.select().from(secretFindings).all()).toHaveLength(1)
})

it('keeps the previous findings and leaves the file unscanned when a write fails', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, KEY)
  await secretScanService.scanFile(file)
  sqlite.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON secret_scan_state BEGIN SELECT RAISE(ABORT, 'no'); END"
  )
  await writeFile(file, `${KEY}\n${KEY}`)
  await expect(secretScanService.scanFile(file, state)).rejects.toThrow('no')
  expect(db.select().from(secretFindings).all()).toHaveLength(1)
  expect(db.select().from(secretScanState).all()).toHaveLength(0)
})

it.each(['all', 'one'])(
  'does not bring back secrets redacted while the file is being scanned (%s)',
  async (mode) => {
    const file = join(dir, 'a.jsonl')
    await writeFile(file, [KEY, ...Array(3000).fill('ordinary text '.repeat(60))].join('\n'))
    await secretScanService.scanFile(file, state)
    const { id } = db.select().from(secretFindings).get()!
    const scan = secretScanService.scanFile(file, state)
    const redact =
      mode === 'all' ? secretScanService.redactFindings() : secretScanService.redactFinding(id)
    await Promise.all([scan, redact])
    const inFile = (await readFile(file, 'utf-8')).includes(KEY)
    const found = db
      .select()
      .from(secretFindings)
      .all()
      .filter((row) => row.status === 'found')
    expect(found).toHaveLength(inFile ? 1 : 0)
    if (mode === 'all') expect(inFile).toBe(false)
  }
)
