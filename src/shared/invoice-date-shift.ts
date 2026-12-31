import type { InvoiceDateShift } from './types/invoice'

function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function short(day: string): string {
  const [y, m, d] = day.split('-')
  return `${m}/${d}/${y.slice(-2)}`
}

/** A period as printed, e.g. 12/21/26 - 12/27/26, optionally moved by a number of days. */
export function formatPeriod(start: string, end: string, days = 0): string {
  return `${short(shiftDay(start, days))} - ${short(shiftDay(end, days))}`
}

export function isValidDateShift(shift: InvoiceDateShift): boolean {
  return (
    Number.isInteger(shift.days) &&
    shift.days !== 0 &&
    Math.abs(shift.days) <= 366 &&
    !!shift.reason.trim()
  )
}

/**
 * The invoice text with every MM/DD/YY or YYYY-MM-DD date of the work period moved by shift.days. Dates outside
 * the period (and dates written any other way) are left alone. Only text changes: the real work
 * dates and period stay with the invoice's billed time.
 */
export function applyDateShift(
  text: { descriptions: string[]; memo: string },
  shift: InvoiceDateShift,
  period: { start: string; end: string },
  workDays: string[]
): { descriptions: string[]; memo: string } {
  // A date being retyped is empty for a moment; there is nothing to move until it is back.
  if (!period.start || !period.end) return text
  const inPeriod = (day: string): boolean => day >= period.start && day <= period.end
  const move = (value: string): string =>
    value.replace(
      /\b(\d{4}-\d{2}-\d{2})\b|\b(\d{2})\/(\d{2})\/((?:20)?\d{2})\b/g,
      (match, iso, m, d, y) => {
        const day = iso ?? `${y.length === 2 ? `20${y}` : y}-${m}-${d}`
        if (!inPeriod(day)) return match
        const shifted = shiftDay(day, shift.days)
        if (iso) return shifted
        const [sy, sm, sd] = shifted.split('-')
        return `${sm}/${sd}/${y.length === 2 ? sy.slice(-2) : sy}`
      }
    )
  let memo = move(text.memo)
  if (shift.disclosed) {
    const days = workDays.length ? [...workDays].sort() : [period.start, period.end]
    const [first, last] = [short(days[0]), short(days[days.length - 1])]
    const worked = first === last ? first : `${first} - ${last}`
    const billed = formatPeriod(period.start, period.end, shift.days)
    memo = `${memo.trimEnd()}\n\nWork performed ${worked}, billed for ${billed}.`.trimStart()
  }
  return { descriptions: text.descriptions.map(move), memo }
}
