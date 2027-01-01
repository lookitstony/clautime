import { ElectronAPI } from '@electron-toolkit/preload'
import type { IpcResult } from '../shared/types/ipc'
import type { SourcedText } from '../shared/types/text-source'
import type {
  Session,
  SessionDirectory,
  SessionFilters,
  ScanResult,
  SessionScanError,
  SessionReconciliationCase,
  SessionActivityMapping,
  SessionReplacementChoice,
  DiscoveredProject,
  PromptTiming,
  UpdateSession,
  GapAnalysis,
  TimeBreakdownDay,
  ModelUsageAggregate,
  ModelUsageFilters
} from '../shared/types/session'
import type { GitCommit, GitScanResult, GitIdentity, UnconfiguredAuthor } from '../shared/types/git'
import type {
  Client,
  NewClient,
  UpdateClient,
  Project,
  NewProject,
  UpdateProject
} from '../shared/types/client-project'
import type { ReportFilters, ReportFormat, ReportResult } from '../shared/types/report'
import type { TodayStats, ProjectLiveStatus, ProjectAlertConfig } from '../shared/types/live'
import type {
  SecretScanResult,
  SecretFinding,
  SecretScanSummary,
  CustomSecretPattern,
  PatternTestResult
} from '../shared/types/secret-scan'
import type {
  StripeCustomerInfo,
  CreateInvoiceRequest,
  DraftInvoice,
  InvoiceStatus,
  GenerateLineItemsResult,
  LocalInvoice,
  LocalInvoiceDetail,
  InvoiceOverlap
} from '../shared/types/invoice'

interface DialogApi {
  openFolder(): Promise<IpcResult<string | null>>
  discoverProjects(folderPath?: string): Promise<IpcResult<DiscoveredProject[]>>
}

interface SettingsApi {
  get(key: string): Promise<IpcResult<string | null>>
  set(key: string, value: string): Promise<IpcResult<void>>
  getAll(): Promise<IpcResult<Record<string, string>>>
}

interface WorkspaceApi {
  getPolicy(): Promise<
    IpcResult<import('../shared/types/workspace-policy').WorkspacePolicyState | null>
  >
  reviewPolicy(
    request: import('../shared/types/workspace-policy').WorkspacePolicyReviewRequest
  ): Promise<IpcResult<import('../shared/types/workspace-policy').WorkspacePolicyReview>>
  applyPolicy(
    request: import('../shared/types/workspace-policy').WorkspacePolicyApplyRequest
  ): Promise<IpcResult<void>>
  reviewActivity(): Promise<
    IpcResult<import('../shared/types/workspace-policy').WorkspaceActivityAdoptionReview>
  >
  adoptActivity(fingerprint: string, sessionIds: number[]): Promise<IpcResult<void>>
}

interface SessionsApi {
  getImportStatus(): Promise<IpcResult<import('../shared/types/session').StartupImportStatus>>
  replaceSavedHistory(
    sourceFile: string,
    fingerprint: string,
    choices?: SessionReplacementChoice[]
  ): Promise<IpcResult<void>>
  mapSavedHistory(
    sourceFile: string,
    fingerprint: string,
    mappings: SessionActivityMapping[]
  ): Promise<IpcResult<void>>
  keepSavedHistory(sourceFile: string, fingerprint: string): Promise<IpcResult<void>>
  getReconciliationCases(): Promise<IpcResult<SessionReconciliationCase[]>>
  recheckReconciliation(sourceFile: string): Promise<IpcResult<ScanResult>>
  scan(claudeDir?: string, projectFilter?: string[]): Promise<IpcResult<ScanResult>>
  reset(): Promise<IpcResult<void>>
  rebuild(): Promise<IpcResult<ScanResult>>
  scanAndRebuild(): Promise<IpcResult<ScanResult>>
  getAll(filters?: SessionFilters): Promise<IpcResult<Session[]>>
  getDirectories(): Promise<IpcResult<SessionDirectory[]>>
  getById(id: number): Promise<IpcResult<Session | null>>
  getPromptTimings(sessionId: number): Promise<IpcResult<PromptTiming[]>>
  update(id: number, data: UpdateSession): Promise<IpcResult<Session>>
  delete(id: number, expectedSyncVersion?: string): Promise<IpcResult<void>>
  split(id: number, splitAt: string, expectedSyncVersion?: string): Promise<IpcResult<Session[]>>
  getTimeBreakdown(startDate: string, endDate: string): Promise<IpcResult<TimeBreakdownDay[]>>
  getGapAnalysis(): Promise<IpcResult<GapAnalysis>>
  getModelUsage(filters?: ModelUsageFilters): Promise<IpcResult<ModelUsageAggregate[]>>
  create(data: {
    projectPath: string
    startedAt: string
    endedAt: string
    durationMinutes: number
    description?: string
    projectId?: number | null
    clientId?: number | null
  }): Promise<IpcResult<Session>>
}

interface ClientsApi {
  getAll(): Promise<IpcResult<Client[]>>
  create(data: NewClient): Promise<IpcResult<Client>>
  update(id: number, data: UpdateClient): Promise<IpcResult<Client>>
  delete(id: number, expectedSyncVersion?: string): Promise<IpcResult<void>>
}

interface AiApi {
  getMethod(): Promise<IpcResult<string>>
  setMethod(method: string): Promise<IpcResult<void>>
  hasApiKey(): Promise<IpcResult<boolean>>
  storeApiKey(key: string): Promise<IpcResult<void>>
  removeApiKey(): Promise<IpcResult<void>>
  testConnection(): Promise<IpcResult<boolean>>
  getSummary(sessionId: number): Promise<IpcResult<{ summary: string; tier: string }>>
  generateSummary(sessionId: number): Promise<IpcResult<string | null>>
  generateBatch(sessionIds: number[]): Promise<IpcResult<number>>
  generateReportSummary(
    filters: {
      startDate: string
      endDate: string
      projectId?: number
      clientId?: number
    },
    useAi?: boolean,
    summaryOptions?: {
      includeOverall?: boolean
      includeDailyBreakdown?: boolean
      brief?: boolean
    }
  ): Promise<IpcResult<SourcedText | null>>
}

interface GitApi {
  scan(projectFilter?: number[]): Promise<IpcResult<GitScanResult>>
  getCommitsForSession(sessionId: number): Promise<IpcResult<GitCommit[]>>
  getCommitsForProject(projectId: number): Promise<IpcResult<GitCommit[]>>
  detectIdentity(): Promise<IpcResult<GitIdentity | null>>
  getIdentity(): Promise<IpcResult<GitIdentity | null>>
  setIdentity(name: string, email: string): Promise<IpcResult<void>>
  findUnconfiguredEmails(): Promise<IpcResult<UnconfiguredAuthor[]>>
  correlate(): Promise<IpcResult<number>>
  getSessionIdsWithCommits(): Promise<IpcResult<number[]>>
  getRemoteUrl(projectId: number): Promise<IpcResult<string | null>>
}

interface UpdaterApi {
  checkForUpdates(): Promise<IpcResult<void>>
  downloadAndInstall(): Promise<IpcResult<void>>
  installAndRestart(): Promise<IpcResult<void>>
  getVersion(): Promise<IpcResult<string>>
  onUpdateAvailable(callback: (info: { version: string; releaseDate: string }) => void): void
  onUpdateNotAvailable(callback: (info: { version?: string }) => void): void
  onUpdateDownloaded(callback: () => void): void
  onUpdateError(callback: (info: { message: string }) => void): void
}

interface ReportsApi {
  generate(filters: ReportFilters, format: ReportFormat): Promise<IpcResult<ReportResult>>
  exportPdf(html: string, filename?: string): Promise<IpcResult<string | null>>
  exportFile(
    content: string,
    defaultFilename: string,
    filterName: string,
    extension: string
  ): Promise<IpcResult<string | null>>
  openFile(filePath: string): Promise<IpcResult<boolean>>
}

interface LiveApi {
  getTodayStats(): Promise<IpcResult<TodayStats>>
  getProjectStatuses(): Promise<IpcResult<ProjectLiveStatus[]>>
  onProjectStatuses(callback: (statuses: ProjectLiveStatus[]) => void): () => void
  setWatching(projectId: number, enabled: boolean): Promise<IpcResult<void>>
  getAlertConfig(projectId: number): Promise<IpcResult<ProjectAlertConfig>>
  setAlertConfig(projectId: number, alertSound: string): Promise<IpcResult<void>>
  getAvailableSounds(): Promise<IpcResult<{ name: string; filename: string }[]>>
  playTestSound(): Promise<IpcResult<void>>
  selectCustomSound(): Promise<IpcResult<string | null>>
  onSessionsUpdated(callback: (errors?: SessionScanError[]) => void): void
  onNewProject(
    callback: (info: { dirName: string; decodedPath: string; projectName: string }) => void
  ): void
  timerStarted(projectName: string, startedAt: string): Promise<IpcResult<void>>
  timerStopped(): Promise<IpcResult<void>>
  toggleWidget(projectId: number): Promise<IpcResult<void>>
  showAllWidgets(projectIds: number[]): Promise<IpcResult<void>>
  hideAllWidgets(): Promise<IpcResult<void>>
  getVisibleWidgets(): Promise<IpcResult<number[]>>
  onWidgetStateChanged(callback: (projectIds: number[]) => void): () => void
  showStopDialog(projectId: number): Promise<IpcResult<void>>
  getWidgetHotkey(): Promise<IpcResult<string>>
  setWidgetHotkey(accelerator: string): Promise<IpcResult<void>>
  onWidgetAlert(callback: (info: { projectName: string }) => void): void
  onOpenStopDialog(callback: (projectId: number) => void): void
}

interface WindowApi {
  minimize(): Promise<void>
  maximize(): Promise<void>
  close(): Promise<void>
  hide(): Promise<void>
  quit(): Promise<void>
  isMaximized(): Promise<boolean>
  onMaximizedChanged(callback: (isMaximized: boolean) => void): void
  onCloseRequested(callback: () => void): void
}

interface ProjectsApi {
  getLocalSetup(): Promise<
    IpcResult<import('../shared/types/local-project-setup').LocalProjectSetupStatus>
  >
  completeLocalSetup(
    selections: import('../shared/types/local-project-setup').LegacyFolderSelection[]
  ): Promise<IpcResult<import('../shared/types/local-project-setup').LocalProjectSetupStatus>>
  getAll(clientId?: number): Promise<IpcResult<Project[]>>
  create(data: NewProject): Promise<IpcResult<Project>>
  update(id: number, data: UpdateProject): Promise<IpcResult<Project>>
  delete(id: number, expectedSyncVersion?: string): Promise<IpcResult<void>>
  attributeSessions(): Promise<IpcResult<number>>
  getMarkerStatus(
    id: number
  ): Promise<IpcResult<import('../shared/types/client-project').ProjectMarkerStatus | null>>
  setMarkerInGit(
    id: number,
    keep: boolean
  ): Promise<IpcResult<import('../shared/types/client-project').ProjectMarkerStatus | null>>
  getFolderSuggestions(): Promise<
    IpcResult<import('../shared/types/client-project').MarkedFolderEvent[]>
  >
  linkSuggestedFolder(projectId: number, directoryPath: string): Promise<IpcResult<void>>
  declineSuggestedFolder(directoryPath: string): Promise<IpcResult<void>>
  onFolderMarker(
    callback: (event: import('../shared/types/client-project').MarkedFolderEvent) => void
  ): void
}

interface InvoiceApi {
  getPendingOperations(): Promise<
    IpcResult<import('../shared/types/invoice').PendingInvoiceOperation[]>
  >
  resumeDraftInvoice(operationId: string): Promise<IpcResult<DraftInvoice>>
  cancelInvoiceOperation(
    operationId: string
  ): Promise<IpcResult<{ basis: 'rejected-before-invoice' | 'draft-deleted' }>>
  hasStripeKey(): Promise<IpcResult<boolean>>
  isTestMode(): Promise<IpcResult<boolean>>
  storeStripeKey(key: string): Promise<IpcResult<void>>
  removeStripeKey(): Promise<IpcResult<void>>
  testConnection(): Promise<IpcResult<boolean>>
  syncCustomer(clientId: number, operationId: string): Promise<IpcResult<StripeCustomerInfo>>
  createDraftInvoice(request: CreateInvoiceRequest): Promise<IpcResult<DraftInvoice>>
  sendInvoice(invoiceId: string): Promise<IpcResult<InvoiceStatus>>
  getInvoiceStatus(invoiceId: string): Promise<IpcResult<InvoiceStatus>>
  voidInvoice(invoiceId: string): Promise<IpcResult<InvoiceStatus>>
  generateLineItems(request: {
    clientId: number
    startDate: string
    endDate: string
    projectId?: number
    allowUnreadable?: boolean
  }): Promise<IpcResult<GenerateLineItemsResult>>
  getAll(filters?: { clientId?: number; status?: string }): Promise<IpcResult<LocalInvoice[]>>
  getById(localId: number): Promise<IpcResult<LocalInvoiceDetail | null>>
  syncLocalStatus(localId: number): Promise<IpcResult<LocalInvoice | null>>
  syncAllStatuses(): Promise<IpcResult<number>>
  delete(localId: number): Promise<IpcResult<void>>
  getStripeMode(): Promise<IpcResult<'live' | 'test'>>
  setStripeMode(mode: 'live' | 'test'): Promise<IpcResult<void>>
  hasStripeKeyForMode(mode: 'live' | 'test'): Promise<IpcResult<boolean>>
  removeStripeKeyForMode(mode: 'live' | 'test'): Promise<IpcResult<void>>
  importFromStripe(): Promise<IpcResult<number>>
  getStripeTestEmail(): Promise<IpcResult<string | null>>
  setStripeTestEmail(email: string): Promise<IpcResult<void>>
  checkOverlap(request: {
    clientId: number
    startDate: string
    endDate: string
  }): Promise<IpcResult<InvoiceOverlap[]>>
}

interface SecretScanApi {
  run(): Promise<IpcResult<SecretScanResult>>
  cancel(): Promise<IpcResult<void>>
  getFindings(limit?: number, offset?: number): Promise<IpcResult<SecretFinding[]>>
  getSummary(): Promise<IpcResult<SecretScanSummary>>
  ignoreFinding(id: number): Promise<IpcResult<void>>
  redactFinding(id: number): Promise<IpcResult<void>>
  redactAll(): Promise<IpcResult<number>>
  getCustomPatterns(): Promise<IpcResult<CustomSecretPattern[]>>
  upsertCustomPattern(
    pattern: CustomSecretPattern
  ): Promise<IpcResult<{ success: boolean; warnings: string[] }>>
  deleteCustomPattern(id: string): Promise<IpcResult<void>>
  testPattern(
    source: string,
    flags: string,
    testString: string
  ): Promise<IpcResult<PatternTestResult>>
}

interface Api {
  machines: import('../shared/types/source-machine').SourceMachineApi
  syncConflicts: import('../shared/types/sync-conflict').SyncConflictApi
  folderSync: import('../shared/types/folder-sync').FolderSyncApi
  dialog: DialogApi
  settings: SettingsApi
  workspace: WorkspaceApi
  sessions: SessionsApi
  clients: ClientsApi
  live: LiveApi
  projects: ProjectsApi
  reports: ReportsApi
  updater: UpdaterApi
  git: GitApi
  ai: AiApi
  invoice: InvoiceApi
  secretScan: SecretScanApi
  window: WindowApi
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: Api
  }
}
