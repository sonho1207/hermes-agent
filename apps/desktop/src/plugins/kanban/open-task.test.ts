import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  $openTaskRequest,
  bindOpenTaskEvent,
  boardSwitchFor,
  OPEN_TASK_EVENT,
  OPEN_TASK_READY_FLAG,
  parseOpenTask,
  requestOpenTask
} from './open-task'

// The public deep link other plugins (aura-workflows "Mở thẻ") use to open a
// task's drawer by id, whatever the board happens to render.

let dispose: (() => void) | undefined
// Stands in for `window` (this file runs in the node project).
let target = new EventTarget()
const flag = () => (target as unknown as Record<string, unknown>)[OPEN_TASK_READY_FLAG]

afterEach(() => {
  dispose?.()
  dispose = undefined
  $openTaskRequest.set(null)
  target = new EventTarget()
})

const fire = (detail: unknown) => target.dispatchEvent(new CustomEvent(OPEN_TASK_EVENT, { detail }))

describe('parseOpenTask', () => {
  it('accepts a task id with an optional board slug', () => {
    expect(parseOpenTask({ id: 't_0123abcd' })).toEqual({ id: 't_0123abcd' })
    expect(parseOpenTask({ id: 't_0123abcd', board: 'default' })).toEqual({ board: 'default', id: 't_0123abcd' })
    expect(parseOpenTask({ id: 't_0123abcd', board: '' })).toEqual({ id: 't_0123abcd' })
  })

  it.each([
    null,
    'Mở thẻ',
    {},
    { id: 't_0123ABCD' },
    { id: 't_0123abc' },
    { id: 't_0123abcde' },
    { id: ' t_0123abcd' },
    { id: 'x_0123abcd' },
    { id: 12345678 },
    { id: 't_0123abcd', board: '../etc' },
    { id: 't_0123abcd', board: 7 }
  ])('rejects %j', detail => {
    expect(parseOpenTask(detail)).toBeNull()
  })
})

describe('requestOpenTask', () => {
  it('parks the request and navigates to the board', () => {
    const navigate = vi.fn()

    expect(requestOpenTask({ id: 't_deadbeef' }, navigate)).toBe(true)
    expect($openTaskRequest.get()).toEqual({ id: 't_deadbeef' })
    expect(navigate).toHaveBeenCalledWith('/kanban')
  })

  it('ignores an invalid id without navigating or parking', () => {
    const navigate = vi.fn()

    expect(requestOpenTask({ id: 'not-a-task' }, navigate)).toBe(false)
    expect($openTaskRequest.get()).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe('boardSwitchFor', () => {
  it('stays on the current board unless another one is named', () => {
    expect(boardSwitchFor({ id: 't_deadbeef' }, 'ops')).toBeNull()
    expect(boardSwitchFor({ id: 't_deadbeef', board: 'ops' }, 'ops')).toBeNull()
    // '' = the server's current board, which is `default` here.
    expect(boardSwitchFor({ id: 't_deadbeef', board: 'default' }, '')).toBeNull()
    expect(boardSwitchFor({ id: 't_deadbeef', board: 'default' }, 'ops')).toBe('default')
  })
})

describe('window event entry point', () => {
  it('acknowledges a valid request synchronously and raises the ready flag', () => {
    const navigate = vi.fn()

    dispose = bindOpenTaskEvent(target, navigate)
    expect(flag()).toBe(true)

    const detail: { ack?: boolean; board: string; id: string } = { board: 'default', id: 't_0a1b2c3d' }
    fire(detail)

    expect(detail.ack).toBe(true)
    expect($openTaskRequest.get()).toEqual({ board: 'default', id: 't_0a1b2c3d' })
    expect(navigate).toHaveBeenCalledWith('/kanban')
  })

  it('does not acknowledge an invalid id', () => {
    const navigate = vi.fn()
    dispose = bindOpenTaskEvent(target, navigate)

    const detail: { ack?: boolean; id: string } = { id: 'Mở thẻ báo cáo' }
    fire(detail)

    expect(detail.ack).toBeUndefined()
    expect($openTaskRequest.get()).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('unbinds on dispose', () => {
    const navigate = vi.fn()
    bindOpenTaskEvent(target, navigate)()

    const detail: { ack?: boolean; id: string } = { id: 't_0a1b2c3d' }
    fire(detail)

    expect(detail.ack).toBeUndefined()
    expect(navigate).not.toHaveBeenCalled()
    expect(flag()).toBeUndefined()
  })
})
