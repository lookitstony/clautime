import type { TextSource } from '../../../../shared/types/text-source'

const LABELS: Record<TextSource, { label: string; title: string; className: string }> = {
  ai: {
    label: 'AI summary',
    title: 'Written by AI from your commits and session summaries',
    className: 'bg-[var(--accent)]/15 text-[var(--accent)]'
  },
  commit: {
    label: 'Commit messages',
    title: 'Taken straight from your commit messages, not written by AI',
    className: 'bg-amber-500/15 text-amber-400'
  },
  basic: {
    label: 'Basic text',
    title: 'Filled in from dates, projects and tickets, not written by AI',
    className: 'bg-amber-500/15 text-amber-400'
  }
}

/** Shows where generated text came from. Only for the screen; never part of an invoice or report. */
export function TextSourceBadge({ source }: { source: TextSource }): React.JSX.Element {
  const { label, title, className } = LABELS[source]
  return (
    <span
      title={title}
      className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${className}`}
    >
      {label}
    </span>
  )
}
