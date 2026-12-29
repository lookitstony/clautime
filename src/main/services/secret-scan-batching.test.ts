// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { appendFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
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

  it.each(['a.jsonl', 'chat.json'])(
    'stops a greedy pattern at the end of its value in %s',
    async (name) => {
      const file = join(dir, name)
      const data = { text: 'zz-123', timestamp: '2026-01-01' }
      await writeFile(file, JSON.stringify(data, null, name === 'chat.json' ? 2 : 0))
      custom('zz-.*')
      await secretScanService.scanFile(file, state)
      expect(await secretScanService.redactFindings()).toBe(1)
      expect(JSON.parse(await readFile(file, 'utf-8'))).toEqual({
        ...data,
        text: '[MY "$&" KEY]'
      })
    }
  )

  it.each(['all', 'one'] as const)('leaves a match outside any text alone (%s)', async (mode) => {
    const file = join(dir, 'a.jsonl')
    const before = JSON.stringify({ count: 12345 })
    await writeFile(file, before)
    custom('12345')
    await secretScanService.scanFile(file, state)
    await redact[mode]()
    expect(await readFile(file, 'utf-8')).toBe(before)
    expect(statuses()).toEqual(['found'])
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

it.each([0, 2])('never damages the JSON around a secret (indent %i)', async (indent) => {
  const file = join(dir, indent ? 'chat.json' : 'a.jsonl')
  const secret = 'abcdefghijklmnopqrst1234'
  const url = 'postgres://user:hunter2hunter2@db.example.com:5432/app'
  const rows = [
    `API_KEY=${secret}`,
    `say "API_KEY=${secret}"`,
    `C:\\dir\nAPI_KEY=${secret}\nnext`,
    `DATABASE_URL=${url}`,
    `see '${url}' and "${url}"`,
    `password="${secret}"`
  ].map((text, i) => ({ text, password: secret, api_key: secret, timestamp: `2026-01-0${i + 1}` }))
  const write = indent
    ? JSON.stringify(rows, null, 2)
    : rows.map((r) => JSON.stringify(r)).join('\n')
  await writeFile(file, write)
  expect(await secretScanService.scanFile(file, state)).toBeGreaterThan(5)
  await secretScanService.redactFindings()
  const text = await readFile(file, 'utf-8')
  const after = indent ? JSON.parse(text) : text.split('\n').map((line) => JSON.parse(line))
  expect(after.map((row: { timestamp: string }) => row.timestamp)).toEqual(
    rows.map((r) => r.timestamp)
  )
  expect(after.map((row: object) => Object.keys(row))).toEqual(rows.map((r) => Object.keys(r)))
  expect(text).not.toContain('hunter2')
  expect(after[0].text).not.toContain(secret)
})

it('removes the whole of a larger secret that contains the one clicked', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, JSON.stringify({ text: `${KEY}-rest-of-a-larger-secret` }))
  vi.mocked(secretScanService.getCustomPatterns).mockReturnValue([
    {
      id: 'big',
      label: 'Big',
      source: 'AKIA[A-Za-z0-9-]+',
      flags: '',
      severity: 'high',
      redactLabel: 'BIG',
      enabled: true
    }
  ] as ReturnType<typeof secretScanService.getCustomPatterns>)
  await scanWithRealState(file)
  const rows = db.select().from(secretFindings).all()
  await secretScanService.redactFinding(
    rows.find((row) => !row.secretType.startsWith('custom'))!.id
  )
  expect(JSON.parse(await readFile(file, 'utf-8')).text).toMatch(/^\[[^\]]*\]$/)
  expect(
    db
      .select()
      .from(secretFindings)
      .all()
      .some((row) => row.status === 'found')
  ).toBe(false)
})

it('leaves other secrets on the line for their own click', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, JSON.stringify({ a: KEY, b: GITHUB }))
  await secretScanService.scanFile(file, state)
  const aws = db
    .select()
    .from(secretFindings)
    .all()
    .find((row) => /aws/.test(row.secretType))!
  await secretScanService.redactFinding(aws.id)
  const after = JSON.parse(await readFile(file, 'utf-8'))
  expect(after.a).not.toContain(KEY)
  expect(after.b).toBe(GITHUB)
})

it('removes a private key along with its header', async () => {
  const file = join(dir, 'a.jsonl')
  const pem = `-----BEGIN RSA PRIVATE KEY-----\nDEK-Info: x\n${'MIIEabc123'.repeat(20)}\n-----END RSA PRIVATE KEY-----`
  await writeFile(file, JSON.stringify({ text: `before\n${pem}\nafter`, caf: '\u00e9' }))
  await secretScanService.scanFile(file, state)
  await secretScanService.redactFindings()
  const { text } = JSON.parse(await readFile(file, 'utf-8'))
  expect(text).toMatch(/^before\n\[.*\]\nafter$/)
})

it('treats a double-click as one request', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, `${KEY}\n${KEY}`)
  await secretScanService.scanFile(file, state)
  const { id } = db.select().from(secretFindings).get()!
  await Promise.all([secretScanService.redactFinding(id), secretScanService.redactFinding(id)])
  expect(await readFile(file, 'utf-8')).toMatch(/^\[.*\]\n/)
})

const redactJson = async (data: object, source?: string): Promise<Record<string, unknown>> => {
  if (source) {
    vi.mocked(secretScanService.getCustomPatterns).mockReturnValue([
      { id: 'c', label: 'C', source, flags: '', severity: 'high', redactLabel: 'C', enabled: true }
    ] as ReturnType<typeof secretScanService.getCustomPatterns>)
  }
  const file = join(dir, 'a.jsonl')
  await writeFile(file, JSON.stringify(data))
  await scanWithRealState(file)
  await secretScanService.redactFindings()
  return JSON.parse(await readFile(file, 'utf-8'))
}
const open = (): number =>
  db
    .select()
    .from(secretFindings)
    .all()
    .filter((row) => row.status === 'found').length

it('replaces every copy of a secret a greedy pattern runs over', async () => {
  expect(await redactJson({ a: 'zz-1', b: { c: 'zz-1' }, t: 'kept' }, 'zz-.*')).toEqual({
    a: '[C]',
    b: { c: '[C]' },
    t: 'kept'
  })
})

it('replaces a secret used as a key', async () => {
  expect(await redactJson({ 'zz-1': 'ok', t: 'kept' }, 'zz-[0-9]+')).toEqual({
    '[C]': 'ok',
    t: 'kept'
  })
})

it('does not hide a secret by replacing only the name of its field', async () => {
  const data = { api_secret: 'hunter2value' }
  expect(await redactJson(data, 'api_secret.*')).toEqual(data)
  expect(open()).toBe(1)
})

it('replaces only text the scan matched', async () => {
  const id = '0a1b2c3d-1111-2222-3333-444455556666'
  const source = '(?<!uuid":")[0-9a-f]{8}-[0-9a-f-]{27}'
  expect(await redactJson({ uuid: id, text: `id ${id}` }, source)).toEqual({
    uuid: id,
    text: 'id [C]'
  })
})

it('removes a private key stored as a list of lines', async () => {
  const lines = ['-----BEGIN PRIVATE KEY-----', 'MIIEabc123'.repeat(6), '-----END PRIVATE KEY-----']
  const after = await redactJson({ lines, t: 'kept' })
  expect(JSON.stringify(after)).not.toContain('MIIE')
  expect(after.t).toBe('kept')
})

it('leaves unrelated matches on the line when one secret is clicked', async () => {
  const file = join(dir, 'a.jsonl')
  const other = 'CSRF_TOKEN=abcdefghijklmnopqrst1234'
  await writeFile(file, JSON.stringify({ text: `GITHUB_TOKEN=${GITHUB} and ${other}` }))
  await scanWithRealState(file)
  const pat = db
    .select()
    .from(secretFindings)
    .all()
    .find((row) => /github/.test(row.secretType))!
  await secretScanService.redactFinding(pat.id)
  const text = await readFile(file, 'utf-8')
  expect(text).not.toContain(GITHUB)
  expect(text).toContain(other)
  expect(open()).toBeGreaterThan(0)
  await secretScanService.redactFindings()
  expect(await readFile(file, 'utf-8')).not.toContain('abcdefghijklmnopqrst1234')
  expect(open()).toBe(0)
})

it('keeps a finding open while one of its matches is still on the line', async () => {
  expect(await redactJson({ count: 12345, text: '12345' }, '12345')).toEqual({
    count: 12345,
    text: '[C]'
  })
  expect(open()).toBeGreaterThan(0)
})

it('redacts a whole JSON password and does not report its label again', async () => {
  const after = await redactJson({ password: 'abcdefghijklmnopqrst1234' })
  expect(after.password).toMatch(/^\[REDACTED-[\w-]+\]$/)
  expect(await secretScanService.scanFile(join(dir, 'a.jsonl'))).toBe(0)
})

it('removes the body of a private key that was cut off', async () => {
  const body = Array(3).fill('MIIEabc123'.repeat(6)).join('\n')
  const text = `-----BEGIN RSA PRIVATE KEY-----\n${body}\nMIIE`
  expect((await redactJson({ text })).text).toBe('[REDACTED-private-key]')
})

it('leaves a file alone when it changes during redaction', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, KEY)
  await scanWithRealState(file)
  const find = secretScanService._patternFinder
  const spy = vi.spyOn(secretScanService, '_patternFinder').mockImplementation(() => {
    appendFileSync(file, '\nnew message')
    return find.call(secretScanService)
  })
  expect(await secretScanService.redactFindings()).toBe(0)
  spy.mockRestore()
  expect(await readFile(file, 'utf-8')).toBe(`${KEY}\nnew message`)
  expect(await readdir(dir)).toEqual(['a.jsonl'])
})

it('skips files changed since the cutoff when cleaning automatically', async () => {
  const file = join(dir, 'a.jsonl')
  await writeFile(file, KEY)
  await scanWithRealState(file)
  expect(await secretScanService.redactFindings(new Date(Date.now() - 60_000))).toBe(0)
  expect(await readFile(file, 'utf-8')).toBe(KEY)
  expect(await secretScanService.redactFindings(new Date(Date.now() + 60_000))).toBe(1)
})

it('never lets a broad custom pattern reach other fields', async () => {
  const data = { type: 'user', timestamp: '2026-01-01', m: 'to me@corp.com' }
  expect(await redactJson(data, '\\S*@corp\\.com')).toEqual({ ...data, m: 'to [C]' })
  expect(open()).toBe(0)
})

it('leaves a custom match that needs its key alone, and open', async () => {
  const data = { content: 'tok_abc', t: 'kept' }
  expect(await redactJson(data, 'content":"tok_\\w+')).toEqual(data)
  expect(open()).toBe(1)
})

it('redacts passwords with spaces, and leaves numeric ones open', async () => {
  const after = await redactJson({ password: 'tr0ubador horse battery', t: 'kept' })
  expect(after).toEqual({ password: '[REDACTED-config-password]', t: 'kept' })
  db.delete(secretFindings).run()
  const numeric = { password: 1234567890, u: 'b' }
  expect(await redactJson(numeric)).toEqual(numeric)
  expect(open()).toBeGreaterThan(0)
})
