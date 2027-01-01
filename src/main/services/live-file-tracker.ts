import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import log from 'electron-log/main.js'
import { getClaudeConfigDirs } from './discovery-service'

/** Safety net for anything the file watcher did not report. */
const FULL_CHECK_MS = 5 * 60_000
/** Short, so a new or briefly unreadable Claude profile is picked up soon. */
const PROFILES_MS = 30_000

interface TrackedFile {
  projectsDir: string
  dirName: string
  isSubagent: boolean
}

export interface ActiveTranscript {
  path: string
  isSubagent: boolean
  mtime: number
}

export interface ActiveProjectDir {
  dirName: string
  files: ActiveTranscript[]
}

/**
 * Remembers which Claude transcripts were written today, so live status only has
 * to check those. File-watcher events add files; a full check runs at first use,
 * on a new day, every few minutes, and after the watcher reports lost events.
 * A folder without a working watcher is fully checked every time.
 */
export const liveFileTracker = {
  _files: new Map<string, TrackedFile>(),
  _watched: new Set<string>(),
  _lastFullCheck: new Map<string, { at: number; todayStart: number }>(),
  _dirs: null as { override: string | null; at: number; projectsDirs: string[] } | null,

  reset(): void {
    this._files.clear()
    this._watched.clear()
    this._lastFullCheck.clear()
    this._dirs = null
  },

  /** Called when a watcher starts (true) or stops working (false). */
  setWatched(projectsDir: string, watched: boolean): void {
    if (watched) this._watched.add(projectsDir)
    else this._watched.delete(projectsDir)
    this._lastFullCheck.delete(projectsDir)
  },

  /** A watcher event. No filename means events were lost, so check everything again. */
  noteChange(projectsDir: string, filename: string | null): void {
    if (!filename) {
      this._lastFullCheck.delete(projectsDir)
      return
    }
    const parts = filename.split(/[\\/]/)
    if (!parts[parts.length - 1].endsWith('.jsonl')) return
    const isSubagent = parts.length === 4 && parts[2] === 'subagents'
    if (parts.length !== 2 && !isSubagent) return
    // Always a new object: activeDirs uses its identity to spot a newer event.
    this._files.set(join(projectsDir, ...parts), { projectsDir, dirName: parts[0], isSubagent })
  },

  /** Claude project folders with transcripts written since `todayStart`. */
  async activeDirs(
    override: string | null,
    todayStart: number,
    now: number
  ): Promise<ActiveProjectDir[]> {
    const projectsDirs = await this._projectsDirs(override, now)
    for (const projectsDir of projectsDirs) {
      const last = this._lastFullCheck.get(projectsDir)
      if (
        last &&
        this._watched.has(projectsDir) &&
        last.todayStart === todayStart &&
        now - last.at < FULL_CHECK_MS
      ) {
        continue
      }
      // Recorded before the check, so events lost while it runs request another one.
      this._lastFullCheck.set(projectsDir, { at: now, todayStart })
      await this._fullCheck(projectsDir, todayStart)
    }

    const byDir = new Map<string, ActiveProjectDir>()
    await Promise.all(
      [...this._files].map(async ([path, file]) => {
        if (!projectsDirs.includes(file.projectsDir)) return
        let mtime: number
        try {
          mtime = (await stat(path)).mtime.getTime()
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code
          if (code === 'ENOENT' || code === 'ENOTDIR') this._forget(path, file)
          return
        }
        if (mtime < todayStart) {
          this._forget(path, file)
          return
        }
        const key = join(file.projectsDir, file.dirName)
        let dir = byDir.get(key)
        if (!dir) byDir.set(key, (dir = { dirName: file.dirName, files: [] }))
        dir.files.push({ path, isSubagent: file.isSubagent, mtime })
      })
    )
    return [...byDir.values()]
  },

  /** Drop a file unless a newer event arrived while it was being checked. */
  _forget(path: string, file: TrackedFile): void {
    if (this._files.get(path) === file) this._files.delete(path)
  },

  async _projectsDirs(override: string | null, now: number): Promise<string[]> {
    const known = this._dirs
    if (known && known.override === override && now - known.at < PROFILES_MS) {
      return known.projectsDirs
    }
    const configDirs = override ? [override] : await getClaudeConfigDirs()
    const projectsDirs = configDirs.map((dir) => join(dir, 'projects'))
    this._dirs = { override, at: now, projectsDirs }
    return projectsDirs
  },

  async _fullCheck(projectsDir: string, todayStart: number): Promise<void> {
    let projectDirs: import('node:fs').Dirent<string>[]
    try {
      projectDirs = await readdir(projectsDir, { withFileTypes: true, encoding: 'utf8' })
    } catch {
      this._lastFullCheck.delete(projectsDir) // retry next time
      return
    }
    for (const dir of projectDirs) {
      if (!dir.isDirectory()) continue
      const projectPath = join(projectsDir, dir.name)
      try {
        const entries = await readdir(projectPath, { withFileTypes: true, encoding: 'utf8' })
        const names: string[] = []
        for (const entry of entries) {
          if (entry.isFile()) {
            names.push(entry.name)
          } else if (entry.isDirectory()) {
            // Subagents and compaction sidechains write to {conversation}/subagents/
            // while the main transcript stays idle.
            try {
              const subagents = await readdir(join(projectPath, entry.name, 'subagents'))
              names.push(...subagents.map((name) => join(entry.name, 'subagents', name)))
            } catch {
              // No subagents dir: normal
            }
          }
        }
        for (const name of names) {
          if (!name.endsWith('.jsonl')) continue
          try {
            const { mtime } = await stat(join(projectPath, name))
            if (mtime.getTime() >= todayStart) this.noteChange(projectsDir, join(dir.name, name))
          } catch {
            continue
          }
        }
      } catch (err) {
        log.debug(`Live file check: error reading ${dir.name}:`, err)
      }
    }
  }
}
