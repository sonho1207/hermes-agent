import type { PluginRestOptions } from '@hermes/plugin-sdk'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Test harness drives the host's request scope, as a connection switch does.
import { setApiRequestConnection, setApiRequestProfile } from '@/api/client'
// Test harness supplies the host's locale registration, as plugin loading does.
import { registerPluginLocales } from '@/i18n/plugin-i18n'

import { $boardSlug, bindApi } from './api'
import { type ApprovalRequest, APPROVE_MARKER } from './approve-button'
import { TaskDrawer } from './drawer'
import { AURA_VI, KANBAN_LOCALES } from './i18n'
import type { KanbanComment, KanbanTaskDetail } from './types'

vi.mock('@/hermes', () => ({ setApiRequestProfile: vi.fn() }))

let ledger: ApprovalRequest[] = []

vi.mock('@/lib/aura-kanban', () => ({
  readAuraRequests: vi.fn(async () => ledger),
  readKanbanAttachmentBytes: vi.fn(async () => new Uint8Array())
}))

const ID = 't_0a1b2c3d'
const A = AURA_VI.approve

let detail: KanbanTaskDetail
let comments: KanbanComment[]
let client: QueryClient
let disposeApi: () => void
let disposeLocales: () => void

const posted: Array<{ body: unknown; path: string }> = []

const rest = vi.fn(async (path: string, options?: PluginRestOptions): Promise<unknown> => {
  if (path.startsWith(`/tasks/${ID}/comments`) && options?.method === 'POST') {
    posted.push({ path, body: options.body })
    // The server stores the comment under the logged-in user ('admin').
    comments = [
      ...comments,
      {
        id: 100 + posted.length,
        author: 'admin',
        body: String((options.body as { body: string }).body),
        created_at: Math.floor(Date.now() / 1000)
      }
    ]

    return { ok: true }
  }

  if (path === `/tasks/${ID}` || path.startsWith(`/tasks/${ID}?`)) {
    return { ...detail, comments }
  }

  if (path.startsWith(`/tasks/${ID}/log?`)) {
    return { exists: false, content: '', size_bytes: 0, truncated: false }
  }

  if (path === '/profiles') {
    return { profiles: [] }
  }

  if (path === '/orchestration') {
    return { default_assignee: '' }
  }

  throw new Error(`Unexpected REST request: ${path}`)
})

function seed(status: string, rows: ApprovalRequest[], extra: Record<string, unknown> = {}) {
  ledger = rows
  comments = [{ id: 5, author: 'marketing', body: 'Bài xong', created_at: 1 }]
  detail = {
    task: { id: ID, title: 'Fanpage | Hạt điều · Bài 1', body: 'Việc', status, current_run_id: null, ...extra },
    comments,
    events: [],
    links: { parents: [], children: [] },
    runs: []
  }
}

const pending = (title: string, body = ''): ApprovalRequest => ({ id: 'a'.repeat(32), title, body, status: 'pending' })

beforeEach(() => {
  posted.length = 0
  $boardSlug.set('default')
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  disposeLocales = registerPluginLocales('kanban', KANBAN_LOCALES)
  disposeApi = bindApi(
    async <T,>(path: string, options?: PluginRestOptions) => (await rest(path, options)) as T,
    { get: (_key, fallback) => fallback, set: vi.fn(), remove: vi.fn() },
    () => vi.fn()
  )
})

afterEach(() => {
  $boardSlug.set('')
  setApiRequestConnection(null)
  setApiRequestProfile(null)
  cleanup()
  client.clear()
  disposeApi()
  disposeLocales()
  vi.clearAllMocks()
})

function openDrawer() {
  return render(
    <QueryClientProvider client={client}>
      <TaskDrawer columns={['ready', 'review', 'done']} id={ID} onClose={vi.fn()} onOpen={vi.fn()} />
    </QueryClientProvider>
  )
}

describe('Duyệt button on a card waiting for the founder', () => {
  it('shows the button and the comment hint on a mapped Review card; click → confirm → exactly the marker comment', async () => {
    seed('review', [pending(`[${ID}] Fanpage | Hạt điều · Bài 1`)])
    openDrawer()
    const button = await screen.findByRole('button', { name: A.button })
    expect(await screen.findByText(A.commentHint)).toBeTruthy()

    fireEvent.click(button)
    const dialog = await screen.findByRole('dialog', { name: A.confirmTitle('Fanpage | Hạt điều · Bài 1') })
    expect(within(dialog).getByText(A.confirmCard)).toBeTruthy()
    const confirm = within(dialog).getByRole('button', { name: A.confirm })
    fireEvent.click(confirm)
    fireEvent.click(confirm)

    await waitFor(() => expect(screen.getByText(A.sent)).toBeTruthy())
    expect(posted).toEqual([{ path: expect.stringContaining(`/tasks/${ID}/comments`), body: { body: APPROVE_MARKER } }])
    const confirmName = { name: A.confirmTitle('Fanpage | Hạt điều · Bài 1') }
    await waitFor(() => expect(screen.queryByRole('dialog', confirmName)).toBeNull())
    const after = screen.getByRole('button', { name: A.button }) as HTMLButtonElement
    await waitFor(() => expect(after.disabled).toBe(true))
    expect(after.textContent).toBe(A.sending)
    // A second press while the marker waits for its reply opens nothing and sends nothing.
    fireEvent.click(after)
    expect(screen.queryByRole('dialog', confirmName)).toBeNull()
    expect(posted).toHaveLength(1)

    // founder_comment answers "[KB#<id>]" and the card leaves Review: the bar confirms, the button is gone.
    comments = [
      ...comments,
      { id: 200, author: 'default', body: '[KB#101] Em hiểu là anh DUYỆT (nút Duyệt trên thẻ).', created_at: 2 }
    ]
    detail = { ...detail, task: { ...detail.task, status: 'scheduled' } }
    await client.invalidateQueries()
    expect(await screen.findByText(A.done)).toBeTruthy()
    expect(screen.queryByRole('button', { name: A.button })).toBeNull()
    expect(screen.queryByText(A.commentHint)).toBeNull()
  })

  it('reopening a card whose marker still waits keeps the button disabled; the "[KB#]" reply re-enables nothing to send', async () => {
    seed('review', [pending(`[${ID}] x`)])
    comments = [
      ...comments,
      { id: 9, author: 'admin', body: APPROVE_MARKER, created_at: Math.floor(Date.now() / 1000) }
    ]
    openDrawer()
    const button = await screen.findByRole('button', { name: A.button })
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true))
    expect(screen.getByText(A.sent)).toBeTruthy()
  })

  it('plan card bound to a "[wf:…]" request: confirm says the workflow continues', async () => {
    seed('review', [pending('[wf:run_0123456789ab:duyet_ke_hoach] Anh duyệt kế hoạch', `Xem thẻ ${ID} trên Kanban`)], {
      idempotency_key: 'wf:run_0123456789ab:ke_hoach:v1'
    })
    openDrawer()
    fireEvent.click(await screen.findByRole('button', { name: A.button }))
    expect(await screen.findByText(A.confirmPlan)).toBeTruthy()
  })

  it('series post card in Review shows the button without a "[<card>]" request', async () => {
    seed('review', [], { idempotency_key: 'wf:run_0123456789ab:dang_theo_lich:2' })
    openDrawer()
    fireEvent.click(await screen.findByRole('button', { name: A.button }))
    expect(await screen.findByText(A.confirmSeries)).toBeTruthy()
  })

  it('no button and no hint when the card is not in Review, has no mapped request, or maps several', async () => {
    seed('ready', [pending(`[${ID}] x`)])
    const view = openDrawer()
    await screen.findByText('Fanpage | Hạt điều · Bài 1', { selector: 'h2' })
    await screen.findByText('Bài xong')
    expect(screen.queryByRole('button', { name: A.button })).toBeNull()
    expect(screen.queryByText(A.commentHint)).toBeNull()
    view.unmount()
    client.clear()

    seed('review', [])
    const view2 = openDrawer()
    await screen.findByText('Bài xong')
    expect(screen.queryByRole('button', { name: A.button })).toBeNull()
    expect(screen.queryByText(A.commentHint)).toBeNull()
    view2.unmount()
    client.clear()

    seed('review', [pending(`[${ID}] x`), pending('[wf:run_0123456789ab:d] y', `Xem thẻ ${ID} trên Kanban`)])
    openDrawer()
    expect(await screen.findByText(A.ambiguous(2))).toBeTruthy()
    expect(screen.queryByRole('button', { name: A.button })).toBeNull()
    expect(screen.queryByText(A.commentHint)).toBeNull()
  })

  it('off the Aura board nothing is shown', async () => {
    seed('review', [pending(`[${ID}] x`)])
    $boardSlug.set('other')
    openDrawer()
    await screen.findByText('Bài xong')
    expect(screen.queryByRole('button', { name: A.button })).toBeNull()
  })
})
