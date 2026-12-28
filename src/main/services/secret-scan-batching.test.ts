// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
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
    expect(await readFile(file, 'utf-8')).not.toContain(KEY)
    expect(
      db
        .select()
        .from(secretFindings)
        .all()
        .map((row) => row.status)
    ).toEqual(['redacted'])
  }
)

describe('redacting custom patterns', () => {
  const custom = (source: string, enabled = true): void => {
    vi.mocked(secretScanService.getCustomPatterns).mockReturnValue([
      {
        id: 'mine',
        label: 'Mine',
        source,
        flags: '',
        severity: 'high',
        redactLabel: 'MY "$&" KEY',
        enabled
      } as ReturnType<typeof secretScanService.getCustomPatterns>[number]
    ])
  }
  const redact = {
    all: () => secretScanService.redactFindings(),
    one: async () =>
      secretScanService.redactFinding(db.select().from(secretFindings).get()!.id).catch(() => {})
  }
  const statuses = (): string[] =>
    db
      .select()
      .from(secretFindings)
      .all()
      .map((row) => row.status)

  it.each(['all', 'one'] as const)('removes the secret and keeps valid JSON (%s)', async (mode) => {
    const file = join(dir, 'a.jsonl')
    await writeFile(file, JSON.stringify({ text: 'use zz-123 now' }))
    custom('zz-[0-9]+')
    await secretScanService.scanFile(file, state)
    custom('zz-[0-9]+', false)
    await redact[mode]()
    expect(JSON.parse(await readFile(file, 'utf-8'))).toEqual({ text: 'use [MY "$&" KEY] now' })
    expect(statuses()).toEqual(['redacted'])
  })

  it.each(['all', 'one'] as const)(
    'leaves the line and finding alone when redacting would break the JSON (%s)',
    async (mode) => {
      const file = join(dir, 'a.jsonl')
      const before = JSON.stringify({ text: 'zz-123', timestamp: '2026-01-01' })
      await writeFile(file, before)
      custom('zz-.*')
      await secretScanService.scanFile(file, state)
      await redact[mode]()
      expect(await readFile(file, 'utf-8')).toBe(before)
      expect(statuses()).toEqual(['found'])
    }
  )

  it('leaves a multi-line JSON file valid', async () => {
    const file = join(dir, 'chat.json')
    const before = JSON.stringify({ text: 'zz-123', next: 1 }, null, 2)
    await writeFile(file, before)
    custom('zz-.*')
    await secretScanService.scanFile(file, state)
    expect(await secretScanService.redactFindings()).toBe(0)
    expect(await readFile(file, 'utf-8')).toBe(before)
  })

  it('redacts what it can and scans the file again for the rest', async () => {
    const file = join(dir, 'a.jsonl')
    await writeFile(file, `${JSON.stringify({ a: KEY })}\n${JSON.stringify({ b: 'zz-1' })}`)
    custom('zz-[0-9]+')
    await secretScanService.scanFile(file, state)
    vi.mocked(secretScanService.getCustomPatterns).mockReturnValue([])
    expect(await secretScanService.redactFindings()).toBe(1)
    const text = await readFile(file, 'utf-8')
    expect(text).not.toContain(KEY)
    expect(text).toContain('zz-1')
    expect(statuses().sort()).toEqual(['found', 'redacted'])
    expect(db.select().from(secretScanState).get()?.lastModifiedAt).toBe(state.mtime.toISOString())
  })

  it('removes the whole custom match when a built-in pattern covers part of it', async () => {
    const file = join(dir, 'a.jsonl')
    await writeFile(file, JSON.stringify({ text: `acct:12345 key:${KEY} end` }))
    custom('acct:[0-9]+ key:[A-Z0-9]+')
    expect(await secretScanService.scanFile(file, state)).toBe(2)
    expect(await secretScanService.redactFindings()).toBe(2)
    const { text } = JSON.parse(await readFile(file, 'utf-8'))
    expect(text).toMatch(/^\[.*\] end$/)
    expect(text).not.toMatch(/12345|AKIA/)
  })

  it('skips only the custom pattern that breaks a multi-line JSON file', async () => {
    const file = join(dir, 'chat.json')
    await writeFile(file, JSON.stringify({ a: 'acme-1', b: 'zz-1', c: 'acme-2' }, null, 2))
    const patterns = ['acme-[0-9]+', 'zz-.*'].map((source, i) => ({
      id: `p${i}`,
      label: 'P',
      source,
      flags: '',
      severity: 'high',
      redactLabel: 'P',
      enabled: true
    }))
    vi.mocked(secretScanService.getCustomPatterns).mockReturnValue(
      patterns as ReturnType<typeof secretScanService.getCustomPatterns>
    )
    await secretScanService.scanFile(file, state)
    expect(await secretScanService.redactFindings()).toBe(2)
    expect(JSON.parse(await readFile(file, 'utf-8'))).toEqual({ a: '[P]', b: 'zz-1', c: '[P]' })
  })

  it('does not hang on a pattern that can match nothing', async () => {
    const file = join(dir, 'a.jsonl')
    await writeFile(file, 'b zzz b')
    custom('z*')
    expect(await secretScanService.scanFile(file, state)).toBe(1)
  })
})

const scanWithRealState = async (file: string): Promise<number> => {
  const { mtime, size } = await stat(file)
  return secretScanService.scanFile(file, { mtime, size })
}

it('redacts every finding clicked while a scan is running', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, [KEY, KEY, ...Array(3000).fill('ordinary text '.repeat(60))].join('\n'))
  await secretScanService.scanFile(file, state)
  const ids = db
    .select()
    .from(secretFindings)
    .all()
    .map((row) => row.id)
  const scan = secretScanService.scanFile(file, state)
  await Promise.all([scan, ...ids.map((id) => secretScanService.redactFinding(id))])
  expect(await readFile(file, 'utf-8')).not.toContain(KEY)
  await expect(secretScanService.redactFinding(9999)).rejects.toThrow('has changed')
})

it('keeps ignored findings ignored after a rescan', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, `${KEY}\n${KEY}`)
  await secretScanService.scanFile(file, state)
  secretScanService.ignoreFinding(db.select().from(secretFindings).get()!.id)
  await writeFile(file, `${KEY}\n${KEY}\n${KEY}`)
  expect(await secretScanService.scanFile(file, state)).toBe(2)
  const rows = db.select().from(secretFindings).all()
  expect(rows.map((row) => [row.lineNumber, row.status])).toEqual([
    [1, 'ignored'],
    [2, 'found'],
    [3, 'found']
  ])
})

it('keeps a finding, and rescans, when its secret moved to another line', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, `${KEY}\nb`)
  await scanWithRealState(file)
  await writeFile(file, `new first line\n${KEY}\nb`)
  expect(await secretScanService.redactFindings()).toBe(0)
  expect(db.select().from(secretFindings).get()?.status).toBe('found')
  const { size } = await stat(file)
  expect(db.select().from(secretScanState).get()?.lastFileSize).not.toBe(size)
})

it('marks a redacted file as scanned only if nothing was added since its scan', async () => {
  const file = join(dir, 'a.jsonl')
  const storedSize = (): number | undefined => db.select().from(secretScanState).get()?.lastFileSize
  await writeFile(file, KEY)
  await scanWithRealState(file)
  await secretScanService.redactFindings()
  expect(storedSize()).toBe((await stat(file)).size)

  await writeFile(file, KEY)
  await scanWithRealState(file)
  await writeFile(file, `${KEY}\nadded ${KEY}`)
  await secretScanService.redactFindings()
  expect(await readFile(file, 'utf-8')).toContain(KEY)
  expect(storedSize()).not.toBe((await stat(file)).size)
})

const GITHUB = `ghp_${'a1B2'.repeat(9)}`

it.each(['a.jsonl', 'chat.json'])('keeps %s valid when two patterns overlap', async (name) => {
  const file = join(dir, name)
  const text = { text: `export GITHUB_TOKEN=${GITHUB}`, next: 1 }
  await writeFile(file, JSON.stringify(text, null, name === 'chat.json' ? 2 : 0))
  await secretScanService.scanFile(file, state)
  const types = new Set(
    db
      .select()
      .from(secretFindings)
      .all()
      .map((row) => row.secretType)
  )
  expect(types.size).toBeGreaterThan(1)
  await secretScanService.redactFindings()
  const after = await readFile(file, 'utf-8')
  expect(after).not.toContain(GITHUB)
  expect(JSON.parse(after).next).toBe(1)
  expect(
    db
      .select()
      .from(secretFindings)
      .all()
      .every((row) => row.status === 'redacted')
  ).toBe(true)
})

it('settles every finding of a secret when one of them is redacted', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, JSON.stringify({ text: `export GITHUB_TOKEN=${GITHUB}` }))
  await scanWithRealState(file)
  const specific = db
    .select()
    .from(secretFindings)
    .all()
    .find((row) => /github/.test(row.secretType))!
  await secretScanService.redactFinding(specific.id)
  expect(
    db
      .select()
      .from(secretFindings)
      .all()
      .filter((row) => row.status === 'found')
  ).toEqual([])
})

it('does not carry an ignore over to another secret in a rewritten file', async () => {
  const file = join(dir, 'chat.json')
  await writeFile(file, JSON.stringify({ a: KEY }, null, 2))
  await secretScanService.scanFile(file, state)
  secretScanService.ignoreFinding(db.select().from(secretFindings).get()!.id)
  await writeFile(file, JSON.stringify({ a: 'AKIAABCDEFGHIJKLMNOP' }, null, 2))
  expect(await secretScanService.scanFile(file, state)).toBe(1)
})

it('says so when a scan moved the finding the user clicked', async () => {
  const file = join(dir, 'chat.json')
  await writeFile(file, `${KEY}\nb`)
  await secretScanService.scanFile(file, state)
  const { id } = db.select().from(secretFindings).get()!
  await writeFile(file, `b\n${KEY}`)
  const scan = secretScanService.scanFile(file, state)
  await expect(secretScanService.redactFinding(id)).rejects.toThrow('has changed')
  await scan
})
