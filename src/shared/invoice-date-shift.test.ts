import { expect, it } from 'vitest'
import { applyDateShift, isValidDateShift } from './invoice-date-shift'

const period = { start: '2026-12-14', end: '2026-12-20' }
const shift = { days: 7, reason: 'Submitted late', disclosed: false }

it('moves every work-period date in the lines and memo, and nothing else', () => {
  expect(
    applyDateShift(
      {
        descriptions: ['12/14/26 Site: fix', '12/16/2026 Site: follow-up to 11/02/26 release'],
        memo: '12/14/26 – 12/20/26\nTicket 12/14, 2026-12-15, 2026-11-02\n\nTOTAL HOURS: 9.6'
      },
      shift,
      period,
      ['2026-12-14', '2026-12-16']
    )
  ).toEqual({
    descriptions: ['12/21/26 Site: fix', '12/23/2026 Site: follow-up to 11/02/26 release'],
    memo: '12/21/26 – 12/27/26\nTicket 12/14, 2026-12-22, 2026-11-02\n\nTOTAL HOURS: 9.6'
  })
})

it('states the real work dates when disclosed, across a year end, without the private reason', () => {
  const { descriptions, memo } = applyDateShift(
    { descriptions: ['12/28/26 Site: fix'], memo: '' },
    { ...shift, disclosed: true },
    { start: '2026-12-28', end: '2027-01-03' },
    ['2026-12-30', '2026-12-28']
  )
  expect(descriptions).toEqual(['01/04/27 Site: fix'])
  expect(memo).toBe('Work performed 12/28/26 - 12/30/26, billed for 01/04/27 - 01/10/27.')
})

it('requires a whole, non-zero number of days and a reason', () => {
  expect(isValidDateShift(shift)).toBe(true)
  for (const bad of [{ days: 0 }, { days: 1.5 }, { days: NaN }, { days: 400 }, { reason: '  ' }])
    expect(isValidDateShift({ ...shift, ...bad })).toBe(false)
})

it.each([
  { start: '', end: '2026-12-20' },
  { start: '2026-12-14', end: '' }
])('leaves the text alone while a date is empty', (period) => {
  const text = { descriptions: ['12/14/26 work'], memo: 'Memo' }
  expect(applyDateShift(text, { days: 7, reason: 'r', disclosed: true }, period, [])).toEqual(text)
})
