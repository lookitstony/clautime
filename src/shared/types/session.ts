import type { SessionSourceMachine } from './source-machine'

/** Which coding agent produced a session's data. */
export type SessionTool = 'claude' | 'codex' | 'gemini' | 'opencode'

/** Session row shape matching the sessions table schema. */
export interface Session {
  id: number
  projectPath: string
  startedAt: string
  endedAt: string
  durationMinutes: number
  source: 'auto' | 'manual'
  description: string | null
  status: 'active' | 'completed'
  tool: SessionTool
  claudeSessionId: string | null
  promptCount: number
  inputTokens: number
  outputTokens: number
  sourceFile: string | null
  billable: boolean
  projectId: number | null
  clientId: number | null
  createdAt: string
  updatedAt: string
  /**
   * Machines that observed or imported this session's facts; one session still counts once.
   * Empty while its original machine is unknown (pending provenance). Absent on older
   * fixtures and on paths that do not read provenance.
   */
  sourceMachines?: SessionSourceMachine[]
  /** Edit freshness token while folder sync is connected; absent otherwise. */
  syncVersion?: string
}

/** Filters for querying sessions */
export interface SessionFilters {
  projectPath?: string
  startDate?: string
  endDate?: string
  source?: 'auto' | 'manual'
  tool?: SessionTool
  clientId?: number
  projectId?: number
  /** Device UUID; Sessions view only. Invoice generation never takes this filter. */
  sourceMachine?: string
  /** Also read each session's sourceMachines. Slow over many sessions, so off by default. */
  includeSourceMachines?: boolean
}

/** Active sessions per folder and assigned project. */
export interface SessionDirectory {
  projectPath: string
  projectId: number | null
  sessionCount: number
}

/** Timing data for a single human prompt → assistant response pair */
export interface PromptTiming {
  /** When the human prompt was sent */
  promptAt: string
  /** When the assistant response arrived (null if no response found) */
  responseAt: string | null
  /** Response latency in seconds */
  latencySeconds: number | null
}

/** Result of a scan operation */
/** The import that runs when the app opens; until it is ready, any hours shown may be partial. */
export interface StartupImportStatus {
  state: 'importing' | 'ready' | 'failed'
  finishedAt: string | null
}

export interface ScanResult {
  newSessions: number
  updatedFiles: number
  totalFiles: number
  durationMs: number
  attributedCount: number
  /** Files whose saved history needs reconciliation; other files were committed. */
  errors?: SessionScanError[]
  /** Files, or whole providers, that could not be read: their work is missing from this scan. */
  unreadable?: string[]
  /** Files whose content is broken: what could be read of them is imported. */
  damaged?: string[]
}

export interface SessionScanError {
  sourceFile: string
  message: string
}

/** A comparison snapshot, never a second set of active sessions. */
export interface ReconciliationPreview {
  id?: number
  /** Saved source association; absent in older comparison snapshots. */
  sourceFile?: string | null
  disposition: 'active' | 'deleted' | 'split' | 'replaced' | 'detected'
  projectPath: string
  clientId: number | null
  projectId: number | null
  startedAt: string
  endedAt: string
  durationMinutes: number
  promptCount: number
  inputTokens: number
  outputTokens: number
  modelUsage: SessionModelUsage[]
  /** Saved values and eligible predecessors are absent on older stored comparisons. */
  description?: string | null
  billable?: boolean
  status?: string
  replacementCandidates?: number[]
  requiresReplacementChoice?: boolean
  /** Detected conversation identity; absent on older stored comparisons. */
  tool?: string
  claudeSessionId?: string | null
}

export interface SessionReconciliationCase {
  /** Null for pre-resolution migrations; recheck before approving. */
  fingerprint: string | null
  sourceFile: string
  message: string
  saved: ReconciliationPreview[]
  detected: ReconciliationPreview[]
  idleTimeoutMinutes: number
  createdAt: string
  updatedAt: string
  /**
   * Mapping-review case or mapping-managed conversation. Only a recheck or the shared
   * policy review can resolve it; keep/map/replace are rejected. Absent on stored snapshots.
   */
  mappingManaged?: boolean
}

/** Explicit pairing within a fingerprinted, one-to-one source comparison. */
export interface SessionActivityMapping {
  sessionId: number
  detectedIndex: number
}

/** Choose the saved values to carry into a detected replacement interval. */
export interface SessionReplacementChoice {
  detectedIndex: number
  sessionId: number
}

/** A project discovered during folder scanning */
export interface DiscoveredProject {
  projectPath: string
  projectName: string
  encodedName: string
  hasClaudeDir: boolean
}

/** Fields that can be updated on an existing session */
export interface UpdateSession {
  startedAt?: string
  endedAt?: string
  durationMinutes?: number
  description?: string | null
  billable?: boolean
  projectId?: number | null
  clientId?: number | null
  /** syncVersion captured when the editor opened; never a stored field. */
  expectedSyncVersion?: string
}

/** Daily work vs idle time breakdown */
export interface TimeBreakdownDay {
  date: string
  workMinutes: number
  idleMinutes: number
  totalMinutes: number
}

/** Gap analysis data for visualizing idle timeout impact */
export interface GapAnalysis {
  gaps: { minMinutes: number; maxMinutes: number; count: number }[]
  sessionCounts: {
    timeoutMinutes: number
    estimatedSessions: number
    workMinutes: number
    idleMinutes: number
    totalTrackedMinutes: number
  }[]
  totalMessages: number
}

/** Per-model token usage for a session (session_model_usage table, minus ids) */
export interface SessionModelUsage {
  model: string
  inputTokens: number
  outputTokens: number
  cacheCreationInputTokens: number
  cacheReadInputTokens: number
}

/** Aggregated token usage across sessions, grouped by model */
export interface ModelUsageAggregate {
  model: string
  inputTokens: number
  outputTokens: number
  cacheCreationInputTokens: number
  cacheReadInputTokens: number
  sessionCount: number
}

/** Filters for aggregating model usage */
export interface ModelUsageFilters {
  startDate?: string
  endDate?: string
  clientId?: number
  projectId?: number
  /** Restrict to specific sessions (takes care of any client-side filtering, e.g. after-hours) */
  sessionIds?: number[]
}

/** A detected session before DB insertion (output of detection algorithm) */
export interface DetectedSession {
  startedAt: string
  endedAt: string
  durationMinutes: number
  projectPath: string
  tool: SessionTool
  claudeSessionId: string
  sourceFile: string
  promptCount: number
  inputTokens: number
  outputTokens: number
  /** Per-model token usage within this session (includes cache tokens) */
  modelUsage: SessionModelUsage[]
}
