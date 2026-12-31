import { readFileSync } from 'node:fs'
import { writeFile, stat, readdir, lstat, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { eq, desc, sql, and } from 'drizzle-orm'
import { Notification } from 'electron'
import log from 'electron-log/main.js'
import { getDb } from '../db'
import { secretFindings, secretScanState } from '../db/schema/secret-findings'
import { scanState } from '../db/schema/scan-state'
import {
  PATTERN_DEFS,
  secretRanges,
  toPatternDef,
  type FindingRef,
  type PatternDef
} from './secret-matching'
import { readLine } from './secret-file-work'
import { runSecretWork } from './secret-work-runner'
import { settingsService } from './settings-service'
import { codexProvider } from '../providers/codex-provider'
import { geminiProvider } from '../providers/gemini-provider'
import { opencodeProvider } from '../providers/opencode-provider'
import { discoverOpencodeTranscriptFiles } from '../parsers/opencode-parser'
import { isProviderEnabled } from './provider-tracking'
import type { SessionTool } from '../../shared/types/session'
import type {
  SecretScanResult,
  SecretFinding,
  SecretScanSummary,
  SecretScanMode,
  CustomSecretPattern,
  PatternTestResult
} from '../../shared/types/secret-scan'

/** Rows per INSERT; keeps a statement well under SQLite's bound-parameter limit. */
const INSERT_BATCH = 500

type FindingRow = typeof secretFindings.$inferSelect

/** Get today's midnight as a Date for file filtering */
function getTodayMidnight(): Date {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

/** Discover JSONL files in claude projects directory, including subagent files */
async function discoverJsonlFiles(claudeDir: string): Promise<string[]> {
  const projectsDir = join(claudeDir, 'projects')
  const files: string[] = []

  let projectDirs: import('node:fs').Dirent<string>[]
  try {
    projectDirs = await readdir(projectsDir, { withFileTypes: true, encoding: 'utf8' })
  } catch {
    log.warn(`secret-scan: Failed to read projects directory: ${projectsDir}`)
    return files
  }

  for (const dir of projectDirs) {
    if (!dir.isDirectory()) continue
    // Skip symlinks at project level (F10)
    try {
      const dirStat = await lstat(join(projectsDir, dir.name))
      if (dirStat.isSymbolicLink()) continue
    } catch {
      continue
    }

    const projectPath = join(projectsDir, dir.name)
    try {
      const entries = await readdir(projectPath, { withFileTypes: true, encoding: 'utf8' })
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          files.push(join(projectPath, entry.name))
        }
        if (entry.isDirectory()) {
          try {
            const subDir = join(projectPath, entry.name)
            const subEntries = await readdir(subDir, { withFileTypes: true, encoding: 'utf8' })
            for (const sub of subEntries) {
              if (sub.isFile() && sub.name.endsWith('.jsonl')) {
                files.push(join(subDir, sub.name))
              }
              if (sub.isDirectory() && sub.name === 'subagents') {
                try {
                  const saEntries = await readdir(join(subDir, 'subagents'), {
                    withFileTypes: true,
                    encoding: 'utf8'
                  })
                  for (const sa of saEntries) {
                    if (sa.isFile() && sa.name.endsWith('.jsonl')) {
                      files.push(join(subDir, 'subagents', sa.name))
                    }
                  }
                } catch {
                  /* ignore */
                }
              }
            }
          } catch {
            /* ignore */
          }
        }
      }
    } catch (err) {
      log.warn(`secret-scan: Failed to read project directory: ${projectPath}`, err)
    }
  }

  return files
}

/** Check if a regex pattern is dangerously broad */
function validatePatternBroadness(source: string, flags: string): string[] {
  const warnings: string[] = []

  // Check for overly short patterns
  if (source.length < 6) {
    warnings.push('Pattern is very short — may match too broadly.')
  }

  // Check for catch-all quantifiers without anchoring
  const broadPatterns = [
    { re: /^\.\*/, msg: 'Starts with .* — will match almost anything.' },
    { re: /^\.\+/, msg: 'Starts with .+ — will match almost anything.' },
    { re: /^\\w\+$/, msg: 'Pattern is just \\w+ — matches any word.' },
    { re: /^\\d\+$/, msg: 'Pattern is just \\d+ — matches any number.' },
    { re: /^\[a-z/, msg: 'Starts with a broad character class — consider adding a prefix anchor.' },
    { re: /^\[A-Z/, msg: 'Starts with a broad character class — consider adding a prefix anchor.' },
    {
      re: /^\[a-zA-Z/,
      msg: 'Starts with a broad character class — consider adding a prefix anchor.'
    }
  ]

  for (const { re, msg } of broadPatterns) {
    if (re.test(source)) {
      warnings.push(msg)
      break // one broadness warning is enough
    }
  }

  // Check if case-insensitive on an already broad pattern
  if (flags.includes('i') && source.length < 10) {
    warnings.push('Case-insensitive flag on a short pattern increases false positives.')
  }

  // Test against common English words to detect over-matching
  const commonWords =
    'the quick brown fox jumps over the lazy dog hello world function return const var let import export class interface type true false null undefined'
  try {
    const regex = new RegExp(source, flags + 'g')
    const testMatches = commonWords.match(regex)
    if (testMatches && testMatches.length > 3) {
      warnings.push(
        `Pattern matches ${testMatches.length} common English words — very likely too broad.`
      )
    }
  } catch {
    // Invalid regex — will be caught separately
  }

  return warnings
}

export const secretScanService = {
  _scanInterval: null as ReturnType<typeof setInterval> | null,
  _isScanning: false,
  _activeScanPromise: null as Promise<SecretScanResult> | null,
  _fileWork: Promise.resolve() as Promise<unknown>,
  _redactingIds: new Map<number, Promise<void>>(),

  /** F06: Scanning a file and redacting must not overlap, or one saves over the other's results. */
  _exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this._fileWork.then(work)
    this._fileWork = run.catch(() => {})
    return run
  },

  /**
   * Start hourly scanning. The initial scan is deferred ~90s after startup AND
   * held until no session scan is in progress, so its I/O-heavy redaction pass
   * runs *after* the startup session-ingestion burst rather than contending with
   * it for the disk (which otherwise stalls scans and lags the UI).
   */
  startDailyScanning(): void {
    log.info('secret-scan: Starting hourly scanning')

    // Initial scan ~90s after startup, once session scanning has settled
    setTimeout(() => void this._runWhenIdle(), 90000)

    // Repeat every hour (also yields to any in-progress session scan)
    this._scanInterval = setInterval(() => {
      log.info('secret-scan: Hourly scan triggered')
      void this._runWhenIdle()
    }, 3600000)
  },

  // How many times _runWhenIdle re-checks (every 5s) for a session scan to finish
  // before giving up and scanning anyway. ~2 min cap so we never wait forever.
  _MAX_IDLE_WAITS: 24,

  /**
   * Run the scan once session scanning is idle. If a session scan is in progress,
   * re-check every 5s (up to the cap) rather than competing with it. A lazy import
   * avoids a static dependency on session-service (keeps this module test-isolable).
   */
  async _runWhenIdle(attempt = 0): Promise<void> {
    try {
      const { sessionService } = await import('./session-service')
      if (sessionService._scanInProgress && attempt < this._MAX_IDLE_WAITS) {
        setTimeout(() => void this._runWhenIdle(attempt + 1), 5000)
        return
      }
    } catch {
      // Can't reach the session service — just proceed with the scan.
    }
    this.runScan().catch((err: unknown) => {
      log.error('secret-scan: Auto scan failed:', err)
    })
  },

  /** Stop hourly scanning */
  stopDailyScanning(): void {
    if (this._scanInterval) {
      clearInterval(this._scanInterval)
      this._scanInterval = null
    }
    log.info('secret-scan: Stopped daily scanning')
  },

  /** Main scan logic — if a scan is already running, returns the active scan's promise */
  runScan(): Promise<SecretScanResult> {
    if (this._isScanning && this._activeScanPromise) {
      log.info('secret-scan: Scan already in progress, waiting for it to finish')
      return this._activeScanPromise
    }

    this._isScanning = true
    this._activeScanPromise = this._runScanInner().finally(() => {
      this._isScanning = false
      this._activeScanPromise = null
    })
    return this._activeScanPromise
  },

  /** Internal scan implementation */
  async _runScanInner(): Promise<SecretScanResult> {
    const result: SecretScanResult = {
      filesScanned: 0,
      filesSkipped: 0,
      newFindings: 0,
      redacted: 0,
      errors: 0
    }

    const claudeDir = settingsService.getSetting('claude_dir') || join(homedir(), '.claude')
    const todayMidnight = getTodayMidnight()

    // Scan each provider's transcripts unless its tracking is off. Codex JSONL,
    // Gemini's pretty-printed JSON, and OpenCode's per-message JSON all keep any
    // secret inside a single line — scanning and redaction are line-based and
    // format-agnostic, so no provider-specific handling is needed.
    const allFiles = isProviderEnabled('claude') ? await discoverJsonlFiles(claudeDir) : []
    // OpenCode's conversation text lives in message/part files, not the session
    // metadata files its provider discovers — enumerate those directly.
    const providerSources: Array<{ id: SessionTool; discover: () => Promise<string[]> }> = [
      { id: codexProvider.id, discover: () => codexProvider.discoverFiles() },
      { id: geminiProvider.id, discover: () => geminiProvider.discoverFiles() },
      { id: opencodeProvider.id, discover: () => discoverOpencodeTranscriptFiles() }
    ]
    for (const source of providerSources) {
      if (!isProviderEnabled(source.id)) continue
      try {
        const files = await source.discover()
        allFiles.push(...files)
        log.info(`secret-scan: Including ${files.length} ${source.id} transcript files`)
      } catch (err) {
        log.warn(`secret-scan: ${source.id} discovery failed:`, err)
      }
    }
    log.info(`secret-scan: Discovered ${allFiles.length} transcript files`)

    // Filter: only files with mtime before today's midnight
    const eligibleFiles: Array<{ path: string; mtime: Date; size: number }> = []
    for (const filePath of allFiles) {
      if (!this._isScanning) break
      try {
        const fileStat = await stat(filePath)
        if (fileStat.mtime < todayMidnight) {
          eligibleFiles.push({ path: filePath, mtime: fileStat.mtime, size: fileStat.size })
        }
      } catch {
        /* file may have been deleted */
      }
    }

    log.info(`secret-scan: ${eligibleFiles.length} files eligible (before today)`)

    const db = getDb()
    for (const file of eligibleFiles) {
      if (!this._isScanning) break

      const existing = db
        .select()
        .from(secretScanState)
        .where(eq(secretScanState.filePath, file.path))
        .get()

      if (
        existing &&
        existing.lastModifiedAt === file.mtime.toISOString() &&
        existing.lastFileSize === file.size
      ) {
        result.filesSkipped++
        continue
      }

      try {
        const findings = await this.scanFile(file.path, file)
        result.filesScanned++
        result.newFindings += findings
      } catch (err) {
        log.error(`secret-scan: Error scanning file ${file.path}:`, err)
        result.errors++
      }
    }

    // Get scan mode
    const mode = (settingsService.getSetting('secret_scan_mode') || 'monitor') as SecretScanMode

    // Also retries findings an earlier scan could not redact, such as in a file that was in use.
    if (mode === 'auto-clean' && this._isScanning) {
      const redactedCount = await this.redactFindings(todayMidnight)
      result.redacted = redactedCount
    }

    if (mode === 'monitor-alert' && result.newFindings > 0) {
      try {
        new Notification({
          title: 'ClauTime — Secrets Detected',
          body: `Found ${result.newFindings} potential secret${result.newFindings === 1 ? '' : 's'} in JSONL files.`,
          silent: false
        }).show()
      } catch (err) {
        log.warn('secret-scan: Failed to show notification:', err)
      }
    }

    // F18: Update last scan date in finally-safe position
    settingsService.setSetting('secret_scan_last_date', new Date().toISOString().slice(0, 10))

    log.info(
      `secret-scan: Scan complete — ${result.filesScanned} scanned, ${result.filesSkipped} skipped, ${result.newFindings} findings, ${result.redacted} redacted, ${result.errors} errors`
    )

    return result
  },

  /**
   * Scan a single file for secrets — works independently of _isScanning (F07). Replaces the file's
   * findings, and records its scan state when given, in one transaction.
   */
  scanFile(filePath: string, state?: { mtime: Date; size: number }): Promise<number> {
    return this._exclusive(() => this._scanFileInner(filePath, state))
  },

  async _scanFileInner(filePath: string, state?: { mtime: Date; size: number }): Promise<number> {
    const db = getDb()
    const scannedAt = new Date().toISOString()
    const findings: Array<typeof secretFindings.$inferInsert> = []
    await runSecretWork(
      { kind: 'scan', filePath, patterns: this._patterns({ enabledOnly: true }) },
      (matches) => {
        for (const match of matches) {
          // No surrounding text is stored: it could hold another secret.
          findings.push({ ...match, sourceFile: filePath, context: '', scannedAt, status: 'found' })
        }
      }
    )

    db.transaction((tx) => {
      // A rescan must not bring back what the user chose to ignore. Only JSONL lines keep their
      // place: other files are rewritten, and a new secret could land where an old one was.
      if (filePath.endsWith('.jsonl')) {
        const key = (f: { lineNumber: number; secretType: string }): string =>
          `${f.lineNumber}:${f.secretType}`
        const inFile = eq(secretFindings.sourceFile, filePath)
        const ignoredKeys = new Set(
          tx
            .select()
            .from(secretFindings)
            .where(and(inFile, eq(secretFindings.status, 'ignored')))
            .all()
            .map(key)
        )
        if (ignoredKeys.size) {
          const old = tx
            .select()
            .from(secretFindings)
            .where(inFile)
            .orderBy(secretFindings.id)
            .all()
          for (const ignoredKey of ignoredKeys) {
            const before = old.filter((f) => key(f) === ignoredKey)
            const now = findings.filter((f) => key(f) === ignoredKey)
            if (
              before.length !== now.length ||
              before.some((f, i) => f.redactedPreview !== now[i].redactedPreview)
            ) {
              continue
            }
            before.forEach((f, i) => {
              if (f.status === 'ignored') now[i].status = 'ignored'
            })
          }
        }
      }
      // F01/F09: Replace stale findings for this file
      tx.delete(secretFindings).where(eq(secretFindings.sourceFile, filePath)).run()
      for (let i = 0; i < findings.length; i += INSERT_BATCH) {
        tx.insert(secretFindings)
          .values(findings.slice(i, i + INSERT_BATCH))
          .run()
      }
      if (state) {
        const scanned = {
          lastModifiedAt: state.mtime.toISOString(),
          lastScannedAt: scannedAt,
          lastFileSize: state.size,
          findingCount: findings.length
        }
        tx.insert(secretScanState)
          .values({ filePath, ...scanned })
          .onConflictDoUpdate({ target: secretScanState.filePath, set: scanned })
          .run()
      }
    })

    return findings.filter((finding) => finding.status === 'found').length
  },

  /**
   * Redact all unredacted findings in-place using atomic file operations, or only those in files
   * last changed before `olderThan`.
   */
  redactFindings(olderThan?: Date): Promise<number> {
    return this._exclusive(async () => {
      const unredacted = getDb()
        .select()
        .from(secretFindings)
        .where(eq(secretFindings.status, 'found'))
        .all()
      if (unredacted.length === 0) return 0

      // Group findings by source file
      const byFile = new Map<string, FindingRow[]>()
      for (const finding of unredacted) {
        const existing = byFile.get(finding.sourceFile) || []
        existing.push(finding)
        byFile.set(finding.sourceFile, existing)
      }

      let totalRedacted = 0
      for (const [filePath, findings] of byFile) {
        try {
          const redacted = await this._redactInFile(filePath, findings, olderThan)
          totalRedacted += redacted
          if (redacted < findings.length) {
            log.warn(
              `secret-scan: ${findings.length - redacted} findings left in ${filePath}: no longer on that line, or unsafe to redact`
            )
          }
        } catch (err) {
          log.error(`secret-scan: Failed to redact file ${filePath}:`, err)
        }
      }

      // Collapse redacted findings: dedupe by (sourceFile, secretType) into single rows with summed occurrences
      this._collapseRedactedFindings()

      log.info(`secret-scan: Redacted ${totalRedacted} findings across ${byFile.size} files`)
      return totalRedacted
    })
  },

  /** Rewrite one file without the findings' secrets; returns how many are really gone. */
  async _redactInFile(filePath: string, findings: FindingRow[], olderThan?: Date): Promise<number> {
    const db = getDb()
    const before = await stat(filePath)
    if (olderThan && before.mtime >= olderThan) return 0
    const ids = new Set(findings.map((f) => f.id))
    const others = db
      .select()
      .from(secretFindings)
      .where(and(eq(secretFindings.sourceFile, filePath), eq(secretFindings.status, 'found')))
      .all()
      .filter((f) => !ids.has(f.id))
    const ref = ({ id, lineNumber, secretType }: FindingRow): FindingRef => ({
      id,
      lineNumber,
      secretType
    })
    const imported = db.select().from(scanState).where(eq(scanState.filePath, filePath)).get()
    const result = await runSecretWork({
      kind: 'redact',
      filePath,
      findings: findings.map(ref),
      others: others.map(ref),
      patterns: this._patterns(),
      expected: { mtimeMs: before.mtimeMs, size: before.size },
      importedBytes: imported?.lastFileSize
    })
    if (!result) return 0
    const redactedCount = result.redactedIds.filter((id) => ids.has(id)).length

    const now = new Date().toISOString()
    const after = result.after
    db.transaction((tx) => {
      for (const id of result.redactedIds) {
        tx.update(secretFindings)
          .set({ status: 'redacted', redactedAt: now })
          .where(eq(secretFindings.id, id))
          .run()
      }
      // Session import continues from the same line. Otherwise the new size looks like a rewritten
      // transcript, and all of it is parsed again.
      if (imported && result.importedBytes !== undefined) {
        const wasCurrent = before.mtime.toISOString() <= imported.lastScannedAt
        tx.update(scanState)
          .set({
            lastFileSize: result.importedBytes,
            ...(wasCurrent
              ? {
                  lastModifiedAt: after.mtime.toISOString(),
                  lastScannedAt: after.mtime.toISOString()
                }
              : {})
          })
          .where(
            and(eq(scanState.filePath, filePath), eq(scanState.lastFileSize, imported.lastFileSize))
          )
          .run()
      }
      // Leftovers, or text added since the last scan, need the file scanned again.
      if (redactedCount < findings.length) return
      tx.update(secretScanState)
        .set({
          lastModifiedAt: after.mtime.toISOString(),
          lastFileSize: after.size,
          lastScannedAt: now
        })
        .where(
          and(
            eq(secretScanState.filePath, filePath),
            eq(secretScanState.lastModifiedAt, before.mtime.toISOString()),
            eq(secretScanState.lastFileSize, before.size)
          )
        )
        .run()
    })
    return redactedCount
  },

  /** Collapse all redacted findings into deduplicated rows grouped by secretType only */
  _collapseRedactedFindings(): void {
    const db = getDb()

    const groups = db
      .select({
        secretType: secretFindings.secretType,
        severity: secretFindings.severity,
        totalOccurrences: sql<number>`sum(${secretFindings.occurrences})`,
        count: sql<number>`count(*)`,
        latestRedactedAt: sql<string>`max(${secretFindings.redactedAt})`,
        latestScannedAt: sql<string>`max(${secretFindings.scannedAt})`,
        keepId: sql<number>`min(${secretFindings.id})`
      })
      .from(secretFindings)
      .where(eq(secretFindings.status, 'redacted'))
      .groupBy(secretFindings.secretType)
      .all()

    let collapsed = 0
    for (const group of groups) {
      if (group.count <= 1) continue

      db.update(secretFindings)
        .set({
          occurrences: group.totalOccurrences,
          redactedAt: group.latestRedactedAt,
          scannedAt: group.latestScannedAt,
          redactedPreview: `${group.totalOccurrences} redacted`,
          context: '',
          sourceFile: '',
          lineNumber: 0
        })
        .where(eq(secretFindings.id, group.keepId))
        .run()

      // Delete all other redacted rows of this type
      db.run(sql`
        DELETE FROM secret_findings
        WHERE secret_type = ${group.secretType}
          AND status = 'redacted'
          AND id != ${group.keepId}
      `)

      collapsed += group.count - 1
    }

    if (collapsed > 0) {
      log.info(`secret-scan: Collapsed ${collapsed} redundant redacted findings`)
    }
  },

  /** Get findings with pagination (F05: validated limits) */
  getFindings(limit = 100, offset = 0): SecretFinding[] {
    const safeLimit = Math.max(1, Math.min(limit, 500))
    const safeOffset = Math.max(0, offset)
    const db = getDb()
    return db
      .select()
      .from(secretFindings)
      .orderBy(desc(secretFindings.scannedAt))
      .limit(safeLimit)
      .offset(safeOffset)
      .all() as SecretFinding[]
  },

  /** Get summary counts (uses occurrences for accurate totals after dedup) */
  getFindingsSummary(): SecretScanSummary {
    const db = getDb()
    const rows = db
      .select({
        status: secretFindings.status,
        severity: secretFindings.severity,
        count: sql<number>`sum(${secretFindings.occurrences})`
      })
      .from(secretFindings)
      .groupBy(secretFindings.status, secretFindings.severity)
      .all()

    const summary: SecretScanSummary = {
      total: 0,
      found: 0,
      redacted: 0,
      ignored: 0,
      bySeverity: { critical: 0, high: 0, medium: 0 }
    }

    for (const row of rows) {
      summary.total += row.count
      if (row.status === 'found') summary.found += row.count
      if (row.status === 'redacted') summary.redacted += row.count
      if (row.status === 'ignored') summary.ignored += row.count
      if (row.severity === 'critical') summary.bySeverity.critical += row.count
      if (row.severity === 'high') summary.bySeverity.high += row.count
      if (row.severity === 'medium') summary.bySeverity.medium += row.count
    }

    return summary
  },

  /** Mark a finding as ignored (F05: validated id) */
  ignoreFinding(id: number): void {
    if (!Number.isFinite(id) || id < 1) return
    const db = getDb()
    db.update(secretFindings).set({ status: 'ignored' }).where(eq(secretFindings.id, id)).run()
  },

  /** Redact a single finding in-place (F04: updates all same-type findings on same line) */
  redactFinding(id: number): Promise<void> {
    // A double-click joins the first request.
    const active = this._redactingIds.get(id)
    if (active) return active
    const run = this._redactFindingInner(id).finally(() => this._redactingIds.delete(id))
    this._redactingIds.set(id, run)
    return run
  },

  async _redactFindingInner(id: number): Promise<void> {
    if (!Number.isFinite(id) || id < 1) return
    const db = getDb()
    // Read it before waiting: a scan ahead in line gives the same secret a new id.
    const finding = db.select().from(secretFindings).where(eq(secretFindings.id, id)).get()
    const changed = 'This finding has changed. Check the list and try again.'
    if (!finding) throw new Error(changed)
    if (finding.status !== 'found') return

    try {
      await this._exclusive(async () => {
        const sameLine = db
          .select()
          .from(secretFindings)
          .where(
            and(
              eq(secretFindings.sourceFile, finding.sourceFile),
              eq(secretFindings.lineNumber, finding.lineNumber),
              eq(secretFindings.secretType, finding.secretType),
              eq(secretFindings.status, 'found')
            )
          )
          .all()
        if (!sameLine.length) {
          // Already redacted by an earlier request, unless a scan found it somewhere else.
          const elsewhere = db
            .select({ id: secretFindings.id })
            .from(secretFindings)
            .where(
              and(
                eq(secretFindings.sourceFile, finding.sourceFile),
                eq(secretFindings.secretType, finding.secretType),
                eq(secretFindings.status, 'found')
              )
            )
            .get()
          const pattern = this._patterns().find((p) => p.id === finding.secretType)
          const line = await readLine(finding.sourceFile, finding.lineNumber)
          if (elsewhere || !pattern || secretRanges(line, pattern, null).ranges.length) {
            throw new Error(changed)
          }
          return
        }
        if (!(await this._redactInFile(finding.sourceFile, sameLine))) {
          throw new Error('This secret could not be redacted and may still be in the file')
        }

        // Collapse after single redaction too
        this._collapseRedactedFindings()
      })
    } catch (err) {
      log.error(`secret-scan: Failed to redact finding ${id}:`, err)
      throw err
    }
  },

  /** Cancel an in-progress scan */
  cancel(): void {
    this._isScanning = false
    log.info('secret-scan: Scan cancelled')
  },

  // ============= Custom Patterns (file-based) =============

  /** Resolve path to custom patterns JSON file */
  _getCustomPatternsPath(): string {
    const claudeDir = settingsService.getSetting('claude_dir') || join(homedir(), '.claude')
    return join(claudeDir, 'custom-secret-patterns.json')
  },

  /** Built-in and custom patterns. Redacting also needs custom ones that have been turned off. */
  _patterns({ enabledOnly = false } = {}): PatternDef[] {
    const custom = this.getCustomPatterns().filter((p) => p.enabled || !enabledOnly)
    return [...PATTERN_DEFS, ...custom.map(toPatternDef)]
  },

  /** Load user-defined custom patterns from JSON file (migrates from settings DB on first call) */
  getCustomPatterns(): CustomSecretPattern[] {
    const filePath = this._getCustomPatternsPath()
    try {
      const raw = readFileSync(filePath, 'utf-8')
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch (err: unknown) {
      // ENOENT — check if there are legacy patterns in the settings DB to migrate
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code: string }).code === 'ENOENT'
      ) {
        const legacy = settingsService.getSetting('custom_secret_patterns')
        if (legacy) {
          try {
            const parsed = JSON.parse(legacy)
            if (Array.isArray(parsed) && parsed.length > 0) {
              log.info(
                `secret-scan: Migrating ${parsed.length} custom patterns from settings DB to ${filePath}`
              )
              this.saveCustomPatterns(parsed).catch(() => {})
              settingsService.setSetting('custom_secret_patterns', '')
              return parsed
            }
          } catch {
            /* ignore bad legacy data */
          }
        }
        return []
      }
      log.warn(`secret-scan: Failed to read custom patterns from ${filePath}:`, err)
      return []
    }
  },

  /** Save custom patterns to JSON file */
  async saveCustomPatterns(patterns: CustomSecretPattern[]): Promise<void> {
    const filePath = this._getCustomPatternsPath()
    const dir = dirname(filePath)
    await mkdir(dir, { recursive: true })
    const json = JSON.stringify(patterns, null, 2)
    await writeFile(filePath, json, 'utf-8')
    log.info(`secret-scan: Saved ${patterns.length} custom pattern(s) to ${filePath}`)
  },

  /** Add or update a custom pattern (validates regex, checks broadness) */
  async upsertCustomPattern(
    pattern: CustomSecretPattern
  ): Promise<{ success: boolean; warnings: string[] }> {
    const warnings = validatePatternBroadness(pattern.source, pattern.flags)

    // Validate the regex compiles
    try {
      new RegExp(pattern.source, pattern.flags + 'g')
    } catch (err) {
      return {
        success: false,
        warnings: [`Invalid regex: ${err instanceof Error ? err.message : String(err)}`]
      }
    }

    const patterns = this.getCustomPatterns()
    const idx = patterns.findIndex((p) => p.id === pattern.id)
    if (idx >= 0) {
      patterns[idx] = pattern
    } else {
      patterns.push(pattern)
    }
    await this.saveCustomPatterns(patterns)
    return { success: true, warnings }
  },

  /** Delete a custom pattern by id */
  async deleteCustomPattern(id: string): Promise<void> {
    const patterns = this.getCustomPatterns().filter((p) => p.id !== id)
    await this.saveCustomPatterns(patterns)
  },

  /** Test a regex pattern against a user-provided string */
  testPattern(source: string, flags: string, testString: string): PatternTestResult {
    const warnings = validatePatternBroadness(source, flags)

    let regex: RegExp
    try {
      regex = new RegExp(source, flags + 'g')
    } catch (err) {
      return {
        matches: [],
        matchCount: 0,
        warnings: [`Invalid regex: ${err instanceof Error ? err.message : String(err)}`]
      }
    }

    const matches: string[] = []
    let match: RegExpExecArray | null
    let safety = 0
    while ((match = regex.exec(testString)) !== null && safety < 100) {
      matches.push(match[0])
      safety++
      // Prevent infinite loop on zero-length matches
      if (match[0].length === 0) regex.lastIndex++
    }

    if (safety >= 100) {
      warnings.push('Pattern produced 100+ matches on the test string — likely too broad.')
    }

    return { matches, matchCount: matches.length, warnings }
  }
}
