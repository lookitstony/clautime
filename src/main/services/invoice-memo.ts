import log from 'electron-log/main.js'
import { askClaude } from './ask-claude'

/** Models can't count characters, so ask for well under the budget instead of right up to it. */
const TARGET_CHARS = 350

/** Cut text at a word so it fits, marking that it was cut. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 3)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : undefined).trimEnd()}...`
}

/**
 * Put a day's work items under its header. Commit messages can be any length, so when the whole
 * text is over the limit the longest items are cut to an equal share; short ones stay whole.
 */
export function buildLineDescription(
  header: string,
  summary: {
    lines: Array<{ ticket: string | null; description: string }>
    combinedTickets?: string[]
  },
  limit: number
): string {
  const { lines, combinedTickets } = summary
  const assemble = (max: number): string => {
    const items = lines.map(
      ({ ticket, description }) => `${ticket ? `${ticket}: ` : ''}${clip(description, max)}`
    )
    if (combinedTickets?.length) return `${header} ${combinedTickets.join(', ')} — ${items[0]}`
    return items.length === 1
      ? `${header} ${items[0]}`
      : `${header}\n${items.map((item) => `  ${item}`).join('\n')}`
  }
  // Largest per-item length that fits; below 20 characters the items say nothing useful.
  for (let max = limit; max > 20; max -= 5) {
    const text = assemble(max)
    if (text.length <= limit) return text
  }
  return assemble(20)
}

/** Shorten a memo to the budget, keeping whole sentences where possible. */
export function fitMemo(memo: string, budget: number): string {
  if (memo.length <= budget) return memo
  const bodyStart = memo.indexOf('\n') + 1
  const sentenceEnds = [...memo.matchAll(/[.!?](?=\s|$)/g)]
    .map((match) => match.index + 1)
    .filter((end) => end > bodyStart && end <= budget)
  if (sentenceEnds.length > 0) return memo.slice(0, sentenceEnds[sentenceEnds.length - 1])
  const cut = memo.slice(0, budget - 3)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), bodyStart)).trimEnd()}...`
}

/**
 * Ask the AI for an invoice memo that fits the budget. An overlong one gets a second, stricter try,
 * and is shortened only if that is overlong too. Null when the request fails.
 */
export async function writeAiMemo(input: {
  apiKey: string
  periodLabel: string
  projectNames: string[]
  tickets: string[]
  lineDescriptions: string[]
  budget: number
}): Promise<string | null> {
  const { apiKey, periodLabel, projectNames, tickets, lineDescriptions, budget } = input
  const buildPrompt = (target: number): string =>
    [
      `Summarize the following invoice line items into a brief overall memo for a client.`,
      `Write 2-3 short sentences, under ${target} characters in total.`,
      `This invoice covers ${periodLabel} for: ${projectNames.join(', ')}.`,
      tickets.length > 0 ? `Tickets worked: ${tickets.join(', ')}.` : '',
      `CRITICAL: Only describe work that is explicitly mentioned in the line items below. Do NOT infer or invent work based on project names.`,
      `Use business-friendly language but stay accurate to what was actually done. Cover the main themes; do NOT list every item or individual days.`,
      `NEVER use "we" or "our" — this is a solo contractor. Omit the subject or use passive voice.`,
      `Output plain text only — no markdown, no bullets, no asterisks, no formatting.`,
      `Start the FIRST line with exactly: ${periodLabel}`,
      `Then on the next line(s), summarize what was accomplished. Do NOT mention total hours — that's appended separately.`,
      '',
      'Line items:',
      ...lineDescriptions
    ]
      .filter(Boolean)
      .join('\n')

  const target = Math.min(TARGET_CHARS, budget)
  const first = await askClaude(apiKey, buildPrompt(target), 300, 'memo')
  if (!first || first.length <= budget) return first
  log.warn(`AI memo over budget (${first.length} > ${budget}), asking for a shorter one`)
  const second = await askClaude(apiKey, buildPrompt(target - 100), 300, 'memo')
  return fitMemo(second && second.length < first.length ? second : first, budget)
}
