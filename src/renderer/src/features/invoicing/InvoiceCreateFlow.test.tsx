import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { InvoiceCreateFlow } from './InvoiceCreateFlow'

vi.mock('../settings/use-presentation-mode', () => ({ usePresentationMode: () => false }))
vi.mock('../settings/use-reporting-time-zone', () => ({
  useWorkspacePolicy: () => ({
    isPending: false,
    isError: false,
    data: { policy: { reportingTimeZone: 'UTC' } }
  }),
  useReportingTimeZone: () => 'UTC'
}))

const ok = (data: unknown): unknown => ({ success: true, data })
const client = (id: number, name: string): unknown => ({
  id,
  name,
  email: 'a@example.com',
  billableRate: 100,
  isActive: true
})
const generateLineItems = vi.fn()

beforeEach(() => {
  generateLineItems.mockReset().mockResolvedValue(
    ok({
      lineItems: [
        {
          lineDate: '2026-12-14',
          description: 'Work for A',
          durationMinutes: 60,
          amountCents: 10000,
          sessionIds: [1]
        }
      ],
      memo: 'Memo for A'
    })
  )
  vi.stubGlobal('api', {
    clients: { getAll: async () => ok([client(1, 'Client A'), client(2, 'Client B')]) },
    projects: { getAll: async () => ok([]) },
    settings: { getAll: async () => ok({}) },
    invoice: {
      getPendingOperations: async () => ok([]),
      checkOverlap: async () => ok([]),
      generateLineItems
    }
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function open(): Promise<{ client: HTMLElement; dates: HTMLInputElement[] }> {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <InvoiceCreateFlow onBack={vi.fn()} />
    </QueryClientProvider>
  )
  await screen.findByText(/Client B/)
  const select = container.querySelector('select')!
  fireEvent.change(select, { target: { value: '1' } })
  const dates = [...container.querySelectorAll<HTMLInputElement>('input[type="date"]')]
  fireEvent.change(dates[0], { target: { value: '2026-12-14' } })
  fireEvent.change(dates[1], { target: { value: '2026-12-20' } })
  return { client: select, dates }
}
const generate = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /generate/i }))
}

it('drops generated lines and memo when the client changes, but keeps a typed memo', async () => {
  const page = await open()
  generate()
  await screen.findByDisplayValue('Work for A')
  fireEvent.change(page.client, { target: { value: '2' } })
  await waitFor(() => expect(screen.queryByDisplayValue('Work for A')).toBeNull())
  expect(screen.queryByDisplayValue('Memo for A')).toBeNull()

  generate()
  fireEvent.change(await screen.findByDisplayValue('Memo for A'), { target: { value: 'My terms' } })
  fireEvent.change(page.dates[1], { target: { value: '2026-12-21' } })
  await waitFor(() => expect(screen.queryByDisplayValue('Work for A')).toBeNull())
  const { data } = (await generateLineItems()) as { data: { lineItems: unknown[] } }
  generateLineItems.mockResolvedValueOnce(ok({ lineItems: data.lineItems, memo: null }))
  generate()
  await screen.findByDisplayValue('Work for A')
  expect(screen.getByDisplayValue('My terms')).toBeTruthy()
})

it('ignores lines that arrive after the client changed', async () => {
  let finish!: (value: unknown) => void
  const reply = await generateLineItems()
  generateLineItems.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)))
  const page = await open()
  generate()
  await waitFor(() => expect(generateLineItems).toHaveBeenCalled())
  fireEvent.change(page.client, { target: { value: '2' } })
  finish(reply)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.queryByDisplayValue('Work for A')).toBeNull()
})

it('asks before billing without unread files', async () => {
  generateLineItems.mockResolvedValueOnce({
    success: false,
    error: { code: 'SESSIONS_UNREADABLE', message: "ClauTime couldn't read x.jsonl." }
  })
  await open()
  generate()
  await screen.findByText(/x\.jsonl/)
  fireEvent.click(screen.getByRole('button', { name: 'Generate anyway' }))
  await screen.findByDisplayValue('Work for A')
  expect(generateLineItems).toHaveBeenLastCalledWith(
    expect.objectContaining({ allowUnreadable: true })
  )
})
