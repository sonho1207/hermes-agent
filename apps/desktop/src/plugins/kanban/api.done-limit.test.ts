import { type PluginStorage, queryClient } from '@hermes/plugin-sdk'
import { afterEach, expect, it, vi } from 'vitest'

import { $boardSlug, $doneLimit, bindApi, DONE_PAGE, fetchBoard, showMoreDone } from './api'

// The board ships only the newest page of finished cards; "Xem thêm" pages in the rest.
const storage: PluginStorage = {
  get: <T>(key: string, fallback: T) => (key === 'boardSlug' ? ('ops' as T) : fallback),
  remove: vi.fn(),
  set: vi.fn()
}

let dispose: (() => void) | undefined

function bind(): string[] {
  const paths: string[] = []

  dispose = bindApi(
    async <T>(path: string) => {
      paths.push(path)

      return { columns: [], latest_event_id: 1 } as T
    },
    storage,
    () => vi.fn()
  )

  return paths
}

afterEach(() => {
  dispose?.()
  dispose = undefined
  $boardSlug.set('')
  $doneLimit.set(DONE_PAGE)
  queryClient.clear()
})

it('requests one page of history by default', async () => {
  const paths = bind()
  await fetchBoard(false)
  expect(paths.at(-1)).toBe(`/board?done_limit=${DONE_PAGE}&board=ops`)
})

it('keeps the archived flag and raises the limit page by page', async () => {
  const paths = bind()
  showMoreDone()
  showMoreDone()
  await fetchBoard(true)
  expect(paths.at(-1)).toBe(`/board?include_archived=true&done_limit=${DONE_PAGE * 3}&board=ops`)
})

it('jumps straight to a requested size and never shrinks', () => {
  showMoreDone(533)
  expect($doneLimit.get()).toBe(533)
  showMoreDone(10)
  expect($doneLimit.get()).toBe(533)
})
