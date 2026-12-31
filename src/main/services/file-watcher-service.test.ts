// @vitest-environment node
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ BrowserWindow: {} }))
vi.mock('electron-log/main.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() }
}))
vi.mock('./settings-service', () => ({ settingsService: {} }))
vi.mock('./session-service', () => ({
  sessionService: { _scanInProgress: false, scanSessions: vi.fn() }
}))
vi.mock('./client-project-service', () => ({
  clientProjectService: {
    autoCreateProject: vi.fn(),
    attributeSessions: vi.fn(),
    unassignedSessionsKey: vi.fn(() => '0'),
    findProjectByDirectory: vi.fn(),
    setDiscoveredProjectListener: vi.fn()
  }
}))
vi.mock('./git-service', () => ({ gitService: {} }))
vi.mock('./discovery-service', () => ({ getClaudeConfigDirs: vi.fn() }))
vi.mock('./provider-tracking', () => ({ isProviderEnabled: () => true }))
vi.mock('../parsers/codex-parser', () => ({
  getCodexSessionsDir: () => 'codex',
  readCodexSessionMeta: vi.fn(async () => ({ cwd: 'C:\\repo\\.claude\\worktrees\\feature' }))
}))
const { fileWatcherService } = await import('./file-watcher-service')
const { clientProjectService } = await import('./client-project-service')
const { projectFolderMappingRevision } = await import('./project-folder-mappings')
const { sessionService } = await import('./session-service')
const { readCodexSessionMeta } = await import('../parsers/codex-parser')
const { gitService } = await import('./git-service')

beforeEach(() => {
  vi.useFakeTimers()
  sessionService._scanInProgress = false
  vi.mocked(readCodexSessionMeta).mockResolvedValue({
    sessionId: 'fixture',
    cwd: 'C:\\repo\\.claude\\worktrees\\feature'
  })
  vi.spyOn(fileWatcherService, '_runIncrementalScan').mockResolvedValue()
})
afterEach(() => {
  vi.clearAllTimers()
  fileWatcherService._debounceTimers.clear()
  fileWatcherService._pendingCodexFiles.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('updates a Codex worktree under its main project despite continuous file writes', async () => {
  for (let i = 0; i < 20; i++) {
    fileWatcherService._debouncedCodexScan('rollout.jsonl')
    await vi.advanceTimersByTimeAsync(1000)
  }
  expect(fileWatcherService._runIncrementalScan).toHaveBeenCalledExactlyOnceWith(
    'C--repo',
    'C:\\repo'
  )
})

it('retries Codex updates when another scan is running', async () => {
  sessionService._scanInProgress = true
  fileWatcherService._debouncedCodexScan('rollout.jsonl')
  await vi.advanceTimersByTimeAsync(20_000)
  expect(fileWatcherService._runIncrementalScan).not.toHaveBeenCalled()
  sessionService._scanInProgress = false
  await vi.advanceTimersByTimeAsync(20_000)
  expect(fileWatcherService._runIncrementalScan).toHaveBeenCalledOnce()
})

it('coalesces changed Codex files into one scan per project', async () => {
  vi.mocked(readCodexSessionMeta).mockImplementation(async (file) => ({
    sessionId: 'fixture',
    cwd:
      file === 'other.jsonl'
        ? 'C:\\other\\.claude\\worktrees\\feature'
        : 'C:\\repo\\.claude\\worktrees\\feature'
  }))
  for (let i = 0; i < 50; i++) fileWatcherService._debouncedCodexScan(`rollout-${i}.jsonl`)
  fileWatcherService._debouncedCodexScan('other.jsonl')
  await vi.advanceTimersByTimeAsync(20_000)
  expect(fileWatcherService._runIncrementalScan).toHaveBeenCalledTimes(2)
  expect(fileWatcherService._runIncrementalScan).toHaveBeenCalledWith('C--repo', 'C:\\repo')
  expect(fileWatcherService._runIncrementalScan).toHaveBeenCalledWith('C--other', 'C:\\other')
})

it('keeps writes arriving during a scan for the next deadline', async () => {
  vi.mocked(fileWatcherService._runIncrementalScan).mockImplementationOnce(async () => {
    fileWatcherService._debouncedCodexScan('during-scan.jsonl')
  })
  fileWatcherService._debouncedCodexScan('first.jsonl')
  await vi.advanceTimersByTimeAsync(20_000)
  expect(fileWatcherService._runIncrementalScan).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(fileWatcherService._runIncrementalScan).toHaveBeenCalledTimes(2)
})

it('retains all project requests when another scan starts during metadata reads', async () => {
  vi.mocked(readCodexSessionMeta).mockImplementationOnce(async () => {
    sessionService._scanInProgress = true
    return { sessionId: 'fixture', cwd: 'C:\\repo\\.claude\\worktrees\\feature' }
  })
  fileWatcherService._debouncedCodexScan('first.jsonl')
  fileWatcherService._debouncedCodexScan('second.jsonl')
  await vi.advanceTimersByTimeAsync(20_000)
  expect(fileWatcherService._runIncrementalScan).not.toHaveBeenCalled()
  sessionService._scanInProgress = false
  await vi.advanceTimersByTimeAsync(20_000)
  expect(fileWatcherService._runIncrementalScan).toHaveBeenCalledOnce()
})

it('cancels pending Codex scans on stop', async () => {
  fileWatcherService._debouncedCodexScan('first.jsonl')
  fileWatcherService.stop()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(fileWatcherService._runIncrementalScan).not.toHaveBeenCalled()
  expect(fileWatcherService._pendingCodexFiles.size).toBe(0)
})

it('notifies the renderer of committed work and unresolved files after a partial background scan', async () => {
  vi.mocked(fileWatcherService._runIncrementalScan).mockRestore()
  const errors = [{ sourceFile: 'legacy.jsonl', message: 'Legacy history needs review' }]
  vi.mocked(sessionService.scanSessions).mockResolvedValue({
    newSessions: 1,
    updatedFiles: 1,
    totalFiles: 2,
    durationMs: 1,
    attributedCount: 0,
    errors
  })
  const send = vi.spyOn(fileWatcherService, '_sendToRenderer').mockImplementation(() => {})
  await fileWatcherService._runIncrementalScan('C--repo', 'C:\\repo')
  expect(send).toHaveBeenCalledWith('watcher:sessionsUpdated', { errors })
})

it('announces a project created after its git-history check like any discovered project', async () => {
  const send = vi.spyOn(fileWatcherService, '_sendToRenderer').mockImplementation(() => {})
  const scanCommits = vi.fn().mockResolvedValue({ newCommits: 2, projectsScanned: 1 })
  const correlate = vi.fn()
  Object.assign(gitService, { scanCommits, correlateCommitsWithSessions: correlate })
  const project = { id: 7, name: 'other', directoryPath: 'C:\\repo' }

  fileWatcherService._onDiscoveredProject(project as never)
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledWith('watcher:newProject', {
    dirName: 'C--repo',
    decodedPath: 'C:\\repo',
    projectName: 'other'
  })
  expect(send).toHaveBeenCalledWith('watcher:sessionsUpdated', { errors: undefined })
  expect(scanCommits).toHaveBeenCalledWith([7])
  expect(correlate).toHaveBeenCalledTimes(1)

  // No new commits: nothing to correlate; a failed scan is only logged.
  scanCommits.mockResolvedValueOnce({ newCommits: 0, projectsScanned: 1 })
  fileWatcherService._onDiscoveredProject(project as never)
  scanCommits.mockRejectedValueOnce(new Error('git missing'))
  fileWatcherService._onDiscoveredProject(project as never)
  await vi.advanceTimersByTimeAsync(0)
  expect(correlate).toHaveBeenCalledTimes(1)
})

it('reports the startup import as loading until sessions are imported and attributed', async () => {
  const { getStartupImportStatus } = await import('./session-import-gate')
  const { clientProjectService } = await import('./client-project-service')
  vi.spyOn(fileWatcherService, '_notifyRenderer').mockReturnValue()

  vi.mocked(sessionService.scanSessions).mockRejectedValueOnce(new Error('scan failed'))
  expect(getStartupImportStatus().state).toBe('importing')
  await fileWatcherService._runStartupScan()
  expect(getStartupImportStatus()).toEqual({ state: 'failed', finishedAt: null })

  // Another scan holds the lock: starting now would be skipped and look finished.
  sessionService._scanInProgress = true
  vi.mocked(sessionService.scanSessions).mockClear()
  vi.mocked(sessionService.scanSessions).mockResolvedValueOnce({
    newSessions: 0,
    updatedFiles: 0,
    totalFiles: 0,
    durationMs: 0,
    attributedCount: 0
  })
  let stateWhileAttributing = ''
  vi.mocked(clientProjectService.attributeSessions).mockImplementationOnce(() => {
    stateWhileAttributing = getStartupImportStatus().state
    return 0
  })
  const startup = fileWatcherService._runStartupScan()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(sessionService.scanSessions).not.toHaveBeenCalled()
  sessionService._scanInProgress = false
  await vi.advanceTimersByTimeAsync(100)
  await startup
  expect(stateWhileAttributing).not.toBe('ready')
  expect(getStartupImportStatus()).toMatchObject({
    state: 'ready',
    finishedAt: expect.any(String)
  })
})

it('retries a Claude project whose change arrived during another scan, once', async () => {
  const file = 'C:\\claude\\projects\\C--repo\\a.jsonl'
  sessionService._scanInProgress = true
  fileWatcherService._debouncedScan(file)
  await vi.advanceTimersByTimeAsync(20_000)
  fileWatcherService._debouncedScan(file.replace('a.jsonl', 'b.jsonl'))
  await vi.advanceTimersByTimeAsync(20_000)
  expect(fileWatcherService._runIncrementalScan).not.toHaveBeenCalled()
  sessionService._scanInProgress = false
  await vi.advanceTimersByTimeAsync(60_000)
  expect(fileWatcherService._runIncrementalScan).toHaveBeenCalledExactlyOnceWith('C--repo')
})

it('matches sessions to projects only after a scan or folder link changed something', async () => {
  vi.mocked(fileWatcherService._runIncrementalScan).mockRestore()
  vi.spyOn(fileWatcherService, '_notifyRenderer').mockReturnValue()
  const attribute = vi.mocked(clientProjectService.attributeSessions).mockReset()
  const scan = (updatedFiles: number): Promise<void> => {
    vi.mocked(sessionService.scanSessions).mockResolvedValueOnce({
      newSessions: 0,
      updatedFiles,
      totalFiles: 1,
      durationMs: 1,
      attributedCount: 0
    })
    return fileWatcherService._runIncrementalScan('C--repo')
  }
  fileWatcherService._attributedMappingRevision = projectFolderMappingRevision()
  fileWatcherService._unassignedKey = '0'
  await scan(0)
  expect(attribute).not.toHaveBeenCalled()
  await scan(1)
  expect(attribute).toHaveBeenCalledTimes(1)
  fileWatcherService._attributedMappingRevision = -1 // a folder was linked since the last match
  await scan(0)
  expect(attribute).toHaveBeenCalledTimes(2)
  await scan(0)
  expect(attribute).toHaveBeenCalledTimes(2)
  // Sessions a failed scan or a history recheck saved without matching them.
  vi.mocked(clientProjectService.unassignedSessionsKey).mockReturnValue('1')
  await scan(0)
  expect(attribute).toHaveBeenCalledTimes(3)
  await scan(0)
  expect(attribute).toHaveBeenCalledTimes(3)
})
