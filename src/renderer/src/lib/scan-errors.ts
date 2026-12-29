import { toast } from 'sonner'
import { useRescanStore } from '@/stores/use-rescan-store'
import type { ScanResult, SessionScanError } from '../../../shared/types/session'

/** Keep partial scans visible without suppressing refreshes of committed work. */
export function reportScanErrors(errors?: SessionScanError[]): boolean {
  if (!errors?.length) return false
  useRescanStore.getState().markPending()
  toast.error(`${errors.length} source file(s) need history review. Other files were updated.`, {
    id: 'session-reconciliation-errors',
    description: errors.map((error) => error.message).join('\n'),
    duration: Infinity,
    closeButton: true
  })
  return true
}

/** Warn when a scan had to leave files out, so it doesn't look like a complete one. */
export function warnUnread({ unreadable = [], damaged = [] }: ScanResult): void {
  const count = unreadable.length + damaged.length
  if (count === 0) {
    toast.dismiss('session-unread-files')
    return
  }
  toast.warning(`${count} session file(s) or folder(s) couldn't be read. Hours may be missing.`, {
    id: 'session-unread-files',
    description: 'Close anything that may be using them, then scan again.',
    duration: Infinity,
    closeButton: true
  })
}
