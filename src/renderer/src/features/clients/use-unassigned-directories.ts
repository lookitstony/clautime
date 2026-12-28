import { useMemo } from 'react'
import { useSessionDirectories } from '../sessions/use-sessions'
import { useProjects } from './use-projects'
import { useClients } from './use-clients'
import { getProjectName } from '@/lib/format'

export interface UnassignedDirectory {
  path: string
  name: string
  sessionCount: number
}

function normalizePath(p: string): string {
  return p.replace(/\//g, '\\').toLowerCase()
}

export function useUnassignedDirectories(): UnassignedDirectory[] {
  const { data: directories } = useSessionDirectories()
  const { data: allProjects } = useProjects()
  const { data: allClients } = useClients()

  return useMemo(() => {
    if (!directories || directories.length === 0) return []

    // Find the built-in Unassigned client so we treat its projects as reassignable. The role
    // survives a rename; the name fallback only serves older payloads without the role.
    const unassignedClientId = (
      allClients?.find((c) => c.systemRole === 'unassigned') ??
      allClients?.find((c) => c.systemRole === undefined && c.name === 'Unassigned')
    )?.id

    // Collect assigned directory paths — exclude projects under "Unassigned" client
    const assignedPaths = new Set(
      (allProjects ?? [])
        .filter((p) => p.clientId !== unassignedClientId)
        .flatMap((p) => (p.directoryPath ? [normalizePath(p.directoryPath)] : []))
    )

    // Group sessions by normalized path, keep original path from first occurrence
    const assignedProjectIds = new Set(
      (allProjects ?? []).filter((p) => p.clientId !== unassignedClientId).map((p) => p.id)
    )
    const dirMap = new Map<string, { path: string; count: number }>()
    for (const s of directories) {
      if (s.projectId != null && assignedProjectIds.has(s.projectId)) continue
      const norm = normalizePath(s.projectPath)
      if (assignedPaths.has(norm)) continue
      const existing = dirMap.get(norm)
      if (existing) {
        existing.count += s.sessionCount
      } else {
        dirMap.set(norm, { path: s.projectPath, count: s.sessionCount })
      }
    }

    return Array.from(dirMap.values())
      .map((d) => ({
        path: d.path,
        name: getProjectName(d.path),
        sessionCount: d.count
      }))
      .sort((a, b) => b.sessionCount - a.sessionCount)
  }, [directories, allProjects, allClients])
}
