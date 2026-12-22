/**
 * "Open this task" deep link reaches cards the board does not render: a Done
 * card past the first history page and an archived card. Runs the real
 * KanbanBoardPage + TaskDrawer with only the REST layer mocked.
 */
import type { PluginRestOptions } from '@hermes/plugin-sdk'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Test harness supplies the host's locale registration, as plugin loading does.
import { registerPluginLocales } from '@/i18n/plugin-i18n'

import { $boardSlug, bindApi } from './api'
import { KanbanBoardPage } from './board'
import { AURA_VI, KANBAN_LOCALES } from './i18n'
import { $openTaskRequest, bindOpenTaskEvent, OPEN_TASK_EVENT } from './open-task'

vi.mock('@/hermes', () => ({ setApiRequestProfile: vi.fn() }))

// The board ships only these (DONE_PAGE newest Done; archived hidden).
const onBoard = { id: 't_00000001', title: 'Đang làm trên bảng', status: 'running' }

const offBoard: Record<string, { id: string; status: string; title: string }> = {
  t_0000d0e1: { id: 't_0000d0e1', title: 'Báo cáo cũ ngoài 50 thẻ Done', status: 'done' },
  t_000a4c41: { id: 't_000a4c41', title: 'Thẻ đã lưu trữ', status: 'archived' }
}

const detailOf = (task: object) => ({
  task,
  comments: [],
  events: [],
  attachments: [],
  links: { parents: [], children: [] },
  runs: []
})

const rest = vi.fn(async (path: string, _options?: PluginRestOptions): Promise<unknown> => {
  const bare = path.split('?')[0]

  if (bare === '/board') {
    return {
      assignees: [],
      columns: [
        { name: 'running', tasks: [onBoard] },
        { name: 'done', tasks: [], total: 61 }
      ],
      tenants: [],
      latest_event_id: 1
    }
  }

  const task = /^\/tasks\/(t_[0-9a-f]{8})$/.exec(bare)

  if (task) {
    const found = offBoard[task[1]] ?? (task[1] === onBoard.id ? onBoard : null)

    if (!found) {
      throw new Error(`404: {"detail": "task ${task[1]} not found"}`)
    }

    return detailOf(found)
  }

  if (/^\/tasks\/t_[0-9a-f]{8}\/log$/.test(bare)) {
    return { exists: false, content: '', size_bytes: 0, truncated: false }
  }

  if (bare === '/boards') {
    return { boards: [{ name: 'Default', project_id: null, slug: 'default', total: 1 }], current: 'default' }
  }

  if (bare === '/profiles') {
    return { profiles: [] }
  }

  if (bare === '/orchestration') {
    return { default_assignee: '' }
  }

  return {}
})

let client: QueryClient
let disposeApi: () => void
let disposeLocales: () => void
let disposeEvent: () => void
const navigate = vi.fn()

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  disposeLocales = registerPluginLocales('kanban', KANBAN_LOCALES)
  disposeApi = bindApi(
    async <T,>(path: string, options?: PluginRestOptions) => (await rest(path, options)) as T,
    { get: (_key, fallback) => fallback, set: vi.fn(), remove: vi.fn() },
    () => vi.fn()
  )
  disposeEvent = bindOpenTaskEvent(window, navigate)
})

afterEach(() => {
  cleanup()
  disposeEvent()
  disposeApi()
  disposeLocales()
  client.clear()
  $boardSlug.set('')
  $openTaskRequest.set(null)
  vi.clearAllMocks()
})

const page = () =>
  render(
    <QueryClientProvider client={client}>
      <KanbanBoardPage />
    </QueryClientProvider>
  )

const open = (id: string) => {
  const detail: { ack?: boolean; id: string } = { id }
  act(() => {
    window.dispatchEvent(new CustomEvent(OPEN_TASK_EVENT, { detail }))
  })

  return detail
}

describe('kanban open-task deep link', () => {
  it('opens the drawer for a Done card beyond the first history page (board already mounted)', async () => {
    page()
    await screen.findByText(onBoard.title)
    expect(screen.queryByText(offBoard.t_0000d0e1.title)).toBeNull()

    expect(open('t_0000d0e1').ack).toBe(true)

    await screen.findByRole('dialog', { name: offBoard.t_0000d0e1.title })
    expect(navigate).toHaveBeenCalledWith('/kanban')
    expect($openTaskRequest.get()).toBeNull()
  })

  it('opens an archived card when the request is parked before the board mounts', async () => {
    expect(open('t_000a4c41').ack).toBe(true)

    page()

    await screen.findByRole('dialog', { name: offBoard.t_000a4c41.title })
    expect($openTaskRequest.get()).toBeNull()
  })

  it('shows the Vietnamese not-found error for an id the board does not hold', async () => {
    page()
    open('t_ffffffff')

    await screen.findByText(AURA_VI.openTask.notFound('t_ffffffff'))
  })
})
