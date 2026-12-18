import { describe, expect, it } from 'vitest'

import { inboxReceipts, READ_WAIT_SECONDS, splitComments, stripBriefTag } from './comment-split'
import type { KanbanComment, KanbanEvent } from './types'

const comment = (id: number, author: string, body: string, created_at = id * 10): KanbanComment => ({
  id,
  author,
  body,
  created_at
})

const ids = (list: KanbanComment[]) => list.map(c => c.id)

describe('splitComments', () => {
  const thread = [
    comment(1, 'default', 'log'),
    comment(2, 'marketing', 'handoff'),
    comment(3, 'admin', 'question'),
    comment(4, 'default', '[KB#3] reply'),
    comment(5, 'default', '[Cho anh] old'),
    comment(6, 'marketing', 'internal'),
    comment(7, 'default', '**[Cho anh]** new'),
    comment(8, 'admin', '[Cho anh] typed by human')
  ]

  it('pins the newest bot brief, keeps human talk visible and folds bot-to-bot traffic', () => {
    const split = splitComments(thread)

    expect(split.brief?.id).toBe(7)
    expect(ids(split.visible)).toEqual([3, 4, 8])
    expect(ids(split.hidden)).toEqual([1, 2, 5, 6])
  })

  it('does not depend on arrival order to choose the newest brief', () => {
    const split = splitComments([...thread].reverse())

    expect(split.brief?.id).toBe(7)
    expect(ids(split.hidden)).toEqual([1, 2, 5, 6])
  })

  it('treats a reply to a bot comment as bot-to-bot traffic', () => {
    const split = splitComments([comment(1, 'default', 'plan'), comment(2, 'marketing', '[KB#1] ack')])

    expect(split.visible).toEqual([])
    expect(ids(split.hidden)).toEqual([1, 2])
  })

  it('accepts a brief addressed as a reply and the dashboard author as human', () => {
    const split = splitComments([comment(1, 'dashboard', 'hi'), comment(2, 'sales-cskh', '[KB#1] [Cho anh] done')])

    expect(split.brief?.id).toBe(2)
    expect(ids(split.visible)).toEqual([1])
  })

  it('strips the brief tag in every accepted form', () => {
    expect(stripBriefTag('[Cho anh] Xong')).toBe('Xong')
    expect(stripBriefTag('**[Cho anh]** Xong')).toBe('Xong')
    expect(stripBriefTag('[KB#12] [cho anh] Xong')).toBe('Xong')
    expect(stripBriefTag('Không có tag')).toBe('Không có tag')
  })
})

describe('inboxReceipts', () => {
  const now = 10_000
  const human = comment(10, 'admin', 'Kiểm tra giúp anh', now - 2_000)

  const read = (commentId: number, createdAt: number, bot = 'marketing'): KanbanEvent => ({
    id: commentId,
    kind: 'inbox_read',
    payload: { bot, comment_id: commentId },
    created_at: createdAt
  })

  it('marks an unread human comment as received', () => {
    const receipt = inboxReceipts([human], [], 'default', now).get(10)

    expect(receipt).toMatchObject({ stage: 'received', bot: '', to: 10, stamp: human.created_at })
  })

  it('moves to processing on a bot read, then to waiting once the read goes stale', () => {
    expect(inboxReceipts([human], [read(10, now - 60)], 'default', now).get(10)).toMatchObject({
      stage: 'processing',
      bot: 'marketing'
    })
    expect(inboxReceipts([human], [read(10, now - READ_WAIT_SECONDS - 1)], '', now).get(10)?.stage).toBe('readWaiting')
  })

  it('reads JSON-string payloads and ignores reads by unknown bots', () => {
    const stringRead = { ...read(10, now - 60), payload: JSON.stringify({ bot: 'ke-toan', comment_id: 10 }) }

    expect(inboxReceipts([human], [stringRead], 'default', now).get(10)?.bot).toBe('ke-toan')
    expect(inboxReceipts([human], [read(10, now - 60, 'stranger')], 'default', now).get(10)?.stage).toBe('received')
  })

  it('points a replied comment at the bot reply', () => {
    const reply = comment(11, 'sales-cskh', '[KB#10] Đã gửi báo giá', now - 30)

    expect(inboxReceipts([human, reply], [read(10, now - 60)], 'default', now).get(10)).toMatchObject({
      stage: 'replied',
      bot: 'sales-cskh',
      to: 11,
      stamp: reply.created_at
    })
  })

  it('only runs on the default board', () => {
    expect(inboxReceipts([human], [], 'marketing-board', now).size).toBe(0)
  })
})
