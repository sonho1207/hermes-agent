/**
 * Open one task's drawer by id from ANYWHERE — the deep link other plugins use
 * without importing kanban internals. Same parked-request shape as
 * `$newTaskLane`: the entry point navigates to `/kanban` and drops the id in
 * `$openTaskRequest`; the board page consumes it on arrival (mounted already or
 * mounting now), opens its drawer and clears it.
 *
 * The drawer fetches the task by id itself, so this reaches cards the board is
 * not rendering: Done beyond the first history page, archived cards, collapsed
 * lanes, cards hidden by a search/assignee filter.
 *
 * Public contract (window CustomEvent, route independent):
 *
 *   const detail = { id: 't_0123abcd', board: 'default' }   // board optional
 *   window.dispatchEvent(new CustomEvent('hermes:kanban:open-task', { detail }))
 *   detail.ack === true   // set synchronously when the kanban plugin took it
 *
 * `window.__hermesKanbanOpenTaskReady === true` while the listener is bound.
 */

import { atom } from '@hermes/plugin-sdk'

export const OPEN_TASK_EVENT = 'hermes:kanban:open-task'
export const OPEN_TASK_READY_FLAG = '__hermesKanbanOpenTaskReady'
export const TASK_ID_PATTERN = /^t_[0-9a-f]{8}$/
const BOARD_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

export type OpenTaskRequest = { board?: string; id: string }

/** One-shot request; ephemeral (never persisted) so a remount can't reopen it. */
export const $openTaskRequest = atom<null | OpenTaskRequest>(null)

export const isTaskId = (value: unknown): value is string => typeof value === 'string' && TASK_ID_PATTERN.test(value)

/** Validate an untrusted `{id, board?}` payload; null when it is not a task deep link. */
export function parseOpenTask(detail: unknown): null | OpenTaskRequest {
  if (!detail || typeof detail !== 'object') {
    return null
  }

  const { board, id } = detail as { board?: unknown; id?: unknown }

  if (!isTaskId(id)) {
    return null
  }

  if (board === undefined || board === null || board === '') {
    return { id }
  }

  return typeof board === 'string' && BOARD_SLUG_PATTERN.test(board) ? { board, id } : null
}

/** Park the request and go to the board. Returns whether it was accepted. */
export function requestOpenTask(detail: unknown, navigate: (path: string) => void): boolean {
  const request = parseOpenTask(detail)

  if (!request) {
    return false
  }

  $openTaskRequest.set(request)
  navigate('/kanban')

  return true
}

/** Which board the request should switch to, or null to stay on the current
 *  one. `''` is the "server's current board" selection, treated as `default`. */
export function boardSwitchFor(request: OpenTaskRequest, currentSlug: string): null | string {
  if (!request.board) {
    return null
  }

  return request.board === (currentSlug || 'default') ? null : request.board
}

/** Bind the window CustomEvent entry point; returns the disposer. */
export function bindOpenTaskEvent(target: EventTarget, navigate: (path: string) => void): () => void {
  const flags = target as unknown as Record<string, unknown>

  const onEvent = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail

    if (requestOpenTask(detail, navigate) && detail && typeof detail === 'object') {
      try {
        ;(detail as { ack?: boolean }).ack = true
      } catch {
        // Frozen detail — the request is parked anyway; the ready flag still answers.
      }
    }
  }

  target.addEventListener(OPEN_TASK_EVENT, onEvent)
  flags[OPEN_TASK_READY_FLAG] = true

  return () => {
    target.removeEventListener(OPEN_TASK_EVENT, onEvent)
    delete flags[OPEN_TASK_READY_FLAG]
  }
}
