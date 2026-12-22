import { describe, expect, it } from 'vitest'

import {
  type ApprovalRequest,
  approvalTargets,
  APPROVE_MARKER,
  approveView,
  isApproveMarker,
  isPostBody,
  lastCommentId,
  markerAfter,
  PENDING_TTL
} from './approve-button'
import type { KanbanComment } from './types'

const ID = 't_0a1b2c3d'
const NOW = 1_800_000_000
const POST = 'Fanpage | PMQL\nBài 1/3 · 09:00 ngày 25/12/2026 · Duyệt = đăng đúng lịch\nẢnh #4 · abc\n\nChữ bài.'

const req = (title: string, extra: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: `${title.length}`.padStart(32, 'a'),
  title,
  body: '',
  status: 'pending',
  ...extra
})

const card = (extra: Record<string, unknown> = {}) => ({
  id: ID,
  status: 'review',
  current_run_id: null,
  body: 'Việc nội bộ',
  idempotency_key: null as null | string,
  ...extra
})

const comment = (id: number, author: string, body: string, created_at = NOW - 10): KanbanComment => ({
  id,
  author,
  body,
  created_at
})

describe('APPROVE_MARKER', () => {
  it('is the exact string kanban-ops founder_comment.APPROVE_MARKER approves', () => {
    expect(APPROVE_MARKER).toBe('✅ Duyệt (nút Duyệt trên thẻ)')
  })

  it('matches only the whole trimmed body', () => {
    expect(isApproveMarker(APPROVE_MARKER)).toBe(true)
    expect(isApproveMarker(`  ${APPROVE_MARKER}\n`)).toBe(true)
    expect(isApproveMarker(APPROVE_MARKER.normalize('NFD'))).toBe(true)

    for (const text of [
      'ok',
      'duyệt',
      'Duyệt',
      `${APPROVE_MARKER} nhưng sửa`,
      `ok ${APPROVE_MARKER}`,
      '✅ Duyệt',
      ''
    ]) {
      expect(isApproveMarker(text)).toBe(false)
    }
  })
})

describe('approvalTargets (= founder_comment.targets)', () => {
  it('(a) maps a pending "[<card>] …" request, not other cards or decided rows', () => {
    const rows = [
      req(`[${ID}] Fanpage | Bài 1`),
      req(`[${ID}] cũ`, { status: 'approved' }),
      req(`[${ID}x] khác`),
      req(`[t_ffffffff] khác`)
    ]

    expect(approvalTargets(card(), rows)).toEqual([{ kind: 'card', requestId: rows[0].id, title: rows[0].title }])
  })

  it('(b) maps a "[wf:…]" request whose body points at the card', () => {
    const plan = req('[wf:run_0123456789ab:duyet_ke_hoach] Anh duyệt kế hoạch', {
      body: `Bảng bài…\n\nXem thẻ ${ID} trên Kanban (kế hoạch đầy đủ).`
    })

    const other = req('[wf:run_0123456789ab:duyet] khác', { body: 'Xem thẻ t_ffffffff trên Kanban' })
    const key = 'wf:run_0123456789ab:ke_hoach:v1'

    expect(approvalTargets(card({ idempotency_key: key }), [plan, other])).toEqual([
      { kind: 'plan', requestId: plan.id, title: plan.title }
    ])
  })

  it('engine-owned workflow cards never map a "[<card>]" request; single fanpage.publish post cards do', () => {
    const row = req(`[${ID}] x`)

    expect(approvalTargets(card({ idempotency_key: 'wf:run_0123456789ab:ke_hoach:v1' }), [row])).toEqual([])
    expect(approvalTargets(card({ idempotency_key: 'wf:run_0123456789ab:dang:v2', body: POST }), [row])).toHaveLength(1)
    expect(approvalTargets(card({ idempotency_key: 'other:key' }), [row])).toHaveLength(1)
  })

  it('(c) a series post card maps to the workflow (and never to a "[<card>]" request)', () => {
    const key = 'wf:run_0123456789ab:dang_theo_lich:7:a1:r2'

    expect(approvalTargets(card({ idempotency_key: key, body: POST }), [req(`[${ID}] Duyệt theo đợt tuần 1`)])).toEqual(
      [{ kind: 'series', node: 'dang_theo_lich', run: 'run_0123456789ab', stt: 7 }]
    )
  })

  it('reads a post body like content_flow.is_post', () => {
    expect(isPostBody(POST)).toBe(true)
    expect(isPostBody('Website | x\n10:30 ngày 1/1/2027')).toBe(true)
    expect(isPostBody('Fanpage | x không có giờ')).toBe(false)
    expect(isPostBody('Kế hoạch 09:00 ngày 25/12/2026')).toBe(false)
  })
})

describe('approveView', () => {
  const one = [req(`[${ID}] Fanpage | Bài 1`)]

  it('shows the button only in Review, without a running turn, with exactly one mapped request', () => {
    expect(approveView(card(), [], one, NOW)).toMatchObject({ show: true, ambiguous: 0, sentId: null, stale: false })
    expect(approveView(card({ status: 'ready' }), [], one, NOW).show).toBe(false)
    expect(approveView(card({ status: 'done' }), [], one, NOW).show).toBe(false)
    expect(approveView(card({ current_run_id: 9 }), [], one, NOW).show).toBe(false)
    expect(approveView(card(), [], [], NOW)).toMatchObject({ show: false, ambiguous: 0 })
    expect(approveView(null, [], one, NOW).show).toBe(false)
  })

  it('several mapped requests: no button, the ambiguity is reported', () => {
    const two = [...one, req('[wf:run_0123456789ab:duyet] x', { body: `Xem thẻ ${ID} trên Kanban` })]

    expect(approveView(card(), [], two, NOW)).toMatchObject({ show: false, ambiguous: 2 })
  })

  it('a sent marker waits for its "[KB#id]" reply, then counts as answered', () => {
    const sent = [comment(10, 'admin', APPROVE_MARKER)]

    expect(approveView(card(), sent, one, NOW)).toMatchObject({ show: true, sentId: 10, answeredId: null })

    const answered = [...sent, comment(11, 'default', '[KB#10] Em hiểu là anh DUYỆT (nút Duyệt trên thẻ).')]

    expect(approveView(card(), answered, one, NOW)).toMatchObject({ sentId: null, answeredId: 10 })
    expect(approveView(card({ status: 'scheduled' }), answered, one, NOW)).toMatchObject({
      show: false,
      answeredId: 10
    })
  })

  it('an unanswered marker older than PENDING_TTL is stale and the button is offered again', () => {
    const old = [comment(10, 'admin', APPROVE_MARKER, NOW - PENDING_TTL - 1)]

    expect(approveView(card(), old, one, NOW)).toMatchObject({ show: true, sentId: null, stale: true })
  })

  it('ignores bot comments, typed approvals and markers with extra text', () => {
    const list = [
      comment(10, 'marketing', APPROVE_MARKER),
      comment(11, 'admin', 'ok'),
      comment(12, 'admin', 'duyệt'),
      comment(13, 'admin', `${APPROVE_MARKER} nhưng đổi giờ`)
    ]

    expect(approveView(card(), list, one, NOW)).toMatchObject({ show: true, sentId: null, answeredId: null })
  })

  it('finds the click’s own marker comment by id', () => {
    const list = [comment(4, 'admin', 'ok'), comment(9, 'default', 'x')]

    expect(lastCommentId(list)).toBe(9)
    expect(markerAfter(list, 9)).toBe(false)
    expect(markerAfter([...list, comment(10, 'admin', APPROVE_MARKER)], 9)).toBe(true)
    expect(markerAfter([...list, comment(10, 'marketing', APPROVE_MARKER)], 9)).toBe(false)
  })
})
