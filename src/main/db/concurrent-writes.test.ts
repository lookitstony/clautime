// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'

const folder = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => folder.path } }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron-log/main.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

import { closeDatabase, getDatabasePath, getDb, initializeDatabase } from '.'
import { appSettings } from './schema/app-settings'

let other: Database.Database

beforeEach(() => {
  folder.path = mkdtempSync(join(tmpdir(), 'clautime-writes-'))
  // Migrations are looked up as in the packaged app.
  Object.assign(process, { resourcesPath: __dirname })
  initializeDatabase()
  other = new Database(getDatabasePath(), { timeout: 0 })
})

afterEach(() => {
  other.close()
  closeDatabase()
  rmSync(folder.path, { recursive: true, force: true })
})

const save = (key: string): void =>
  void other
    .prepare("insert into app_settings (key, value, updated_at) values (?, '', '')")
    .run(key)

it('holds off another connection from the start of a transaction that reads and then writes', () => {
  getDb().transaction((tx) => {
    tx.select().from(appSettings).all()
    expect(() => save('other')).toThrow('database is locked')
    tx.insert(appSettings).values({ key: 'mine', value: '' }).run()
  })
  save('other')
  expect(
    getDb()
      .select()
      .from(appSettings)
      .all()
      .map(({ key }) => key)
  ).toEqual(expect.arrayContaining(['mine', 'other']))
})

it('lets another connection write during a transaction that only reads', () => {
  getDb().transaction(
    (tx) => {
      const before = tx.select().from(appSettings).all()
      save('other')
      expect(tx.select().from(appSettings).all()).toEqual(before)
    },
    { behavior: 'deferred' }
  )
})
