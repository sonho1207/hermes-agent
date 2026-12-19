import { describe, expect, it } from 'vitest'

import {
  auraAlert,
  auraColumns,
  captionRuns,
  decisionLabel,
  decisionLinks,
  fanpageParts,
  formatWait,
  isWaitingInfo,
  NO_RUN_TIME,
  parseFanpagePost,
  phaseStart,
  POST_SEPARATOR,
  runWhen,
  sha256Hex,
  sha256HexSync,
  sortScheduled,
  stripWaitingTag,
  verifyPostImage,
  WAITING_INFO
} from './aura-status'
import type { KanbanEvent, KanbanTask } from './types'

/** Epoch seconds of a Vietnam wall-clock time (UTC+7, no DST). */
const vn = (y: number, mo: number, d: number, h: number, mi: number, s = 0) =>
  Date.UTC(y, mo - 1, d, h - 7, mi, s) / 1000

const task = (over: Partial<KanbanTask> = {}): KanbanTask => ({ id: 't_x', status: 'ready', title: 'Việc', ...over })

const NOW = vn(2026, 12, 19, 10, 0)

describe('scheduled lane', () => {
  it('formats scheduled_until in Vietnam time, seconds only when non-zero', () => {
    expect(runWhen(vn(2026, 12, 19, 7, 30))).toBe('Lịch chạy: 07:30 · 19/12/2026')
    expect(runWhen(vn(2026, 12, 19, 7, 30, 5))).toBe('Lịch chạy: 07:30:05 · 19/12/2026')
    // 17:00 UTC is already the next day in Vietnam.
    expect(runWhen(Date.UTC(2026, 11, 18, 17, 0) / 1000)).toBe('Lịch chạy: 00:00 · 19/12/2026')
  })

  it('says there is no run time when scheduled_until is missing or invalid', () => {
    for (const value of [null, undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(runWhen(value)).toBe(NO_RUN_TIME)
    }

    expect(NO_RUN_TIME).toBe('Chưa có giờ chạy')
  })

  it('sorts nearest run first and cards without a run time last', () => {
    const sorted = sortScheduled([
      task({ created_at: 5, id: 't_none_old', scheduled_until: null }),
      task({ id: 't_late', scheduled_until: vn(2026, 12, 20, 9, 0) }),
      task({ created_at: 9, id: 't_none_new' }),
      task({ id: 't_soon', scheduled_until: vn(2026, 12, 19, 8, 0) })
    ])

    expect(sorted.map(t => t.id)).toEqual(['t_soon', 't_late', 't_none_new', 't_none_old'])
  })

  it('sorts the Scheduled lane and splits "[Chờ thông tin]" into its own lane after Ready', () => {
    const columns = auraColumns([
      {
        name: 'scheduled',
        tasks: [task({ id: 'b', scheduled_until: 200 }), task({ id: 'a', scheduled_until: 100 })]
      },
      {
        name: 'ready',
        tasks: [task({ id: 'r1' }), task({ id: 'w1', title: '[Chờ thông tin] Báo giá' })]
      },
      { name: 'running', tasks: [] }
    ])

    expect(columns.map(c => c.name)).toEqual(['scheduled', 'ready', WAITING_INFO, 'running'])
    expect(columns[0].tasks.map(t => t.id)).toEqual(['a', 'b'])
    expect(columns[1].tasks.map(t => t.id)).toEqual(['r1'])
    expect(columns[2].tasks.map(t => t.id)).toEqual(['w1'])
  })
})

describe('"[Chờ thông tin]" detection', () => {
  it('is ready + unassigned + the title tag at the start', () => {
    expect(isWaitingInfo(task({ title: '[Chờ thông tin] Hợp đồng' }))).toBe(true)
    expect(isWaitingInfo(task({ title: '[chờ thông tin]Hợp đồng' }))).toBe(true)
    expect(isWaitingInfo(task({ assignee: 'sales-cskh', title: '[Chờ thông tin] Hợp đồng' }))).toBe(false)
    expect(isWaitingInfo(task({ status: 'todo', title: '[Chờ thông tin] Hợp đồng' }))).toBe(false)
    expect(isWaitingInfo(task({ title: 'Hợp đồng [Chờ thông tin]' }))).toBe(false)
    expect(stripWaitingTag('[Chờ thông tin]  Hợp đồng')).toBe('Hợp đồng')
  })

  it('reads as blue "Chờ thông tin", never as an error', () => {
    const alert = auraAlert(task({ title: '[Chờ thông tin] Hợp đồng' }), NOW, NOW - 7200)

    expect(alert.tone).toBe('blue')
    expect(alert.text).toBe('Chờ thông tin')
    expect(alert.time).toBe('2 giờ 0 phút')
  })
})

describe('card status / warning label', () => {
  it('formats the wait like the old plugin', () => {
    expect(formatWait(null)).toBe('')
    expect(formatWait(0)).toBe('dưới 1 phút')
    expect(formatWait(59)).toBe('dưới 1 phút')
    expect(formatWait(60)).toBe('1 phút')
    expect(formatWait(3599)).toBe('59 phút')
    expect(formatWait(3660)).toBe('1 giờ 1 phút')
  })

  it('a failed update is red with no duration', () => {
    const alert = auraAlert(task({ status: 'blocked' }), NOW, NOW - 100, true)

    expect(alert).toMatchObject({ text: 'Cập nhật không thành công · mở thẻ để kiểm tra', time: '', tone: 'red' })
  })

  it('done/archived carry no label', () => {
    expect(auraAlert(task({ status: 'done' }), NOW, NOW - 100).text).toBe('')
    expect(auraAlert(task({ status: 'archived' }), NOW, null).tone).toBe('')
  })

  it('review is blue "Chờ duyệt" counted from entering review, tooltip in Vietnam time', () => {
    const since = vn(2026, 12, 19, 9, 55)
    const alert = auraAlert(task({ status: 'review' }), NOW, since)

    expect(alert).toMatchObject({ at: since, text: 'Chờ duyệt', time: '5 phút', tone: 'blue' })
    expect(alert.tip).toBe('Chờ duyệt · 5 phút (từ 09:55:00 19/12/2026 giờ Việt Nam)')
  })

  it('a missing phase timestamp omits the duration', () => {
    const alert = auraAlert(task({ status: 'review' }), NOW, null)

    expect(alert).toMatchObject({ at: null, text: 'Chờ duyệt', time: '', tip: 'Chờ duyệt', tone: 'blue' })
  })

  it('blocked: needs_input is blue information, anything else a red blocker', () => {
    expect(auraAlert(task({ block_kind: 'needs_input', status: 'blocked' }), NOW, NOW - 60)).toMatchObject({
      text: 'Chờ thông tin',
      tone: 'blue'
    })
    expect(auraAlert(task({ block_kind: 'capability', status: 'blocked' }), NOW, NOW - 7380)).toMatchObject({
      text: 'Bị chặn · cần gỡ vướng',
      time: '2 giờ 3 phút',
      tone: 'red'
    })
  })

  it('overdue only on evidence (a due_at in the past)', () => {
    expect(auraAlert(task({ due_at: NOW - 120, status: 'todo' }), NOW, null)).toMatchObject({
      at: NOW - 120,
      text: 'Quá hạn',
      time: '2 phút',
      tone: 'red'
    })
    expect(auraAlert(task({ due_at: null, status: 'todo' }), NOW, null).tone).toBe('')
  })

  it('running: over the run budget is red, counted from the budget end', () => {
    const alert = auraAlert(
      task({ current_run_started_at: NOW - 4000, max_runtime_seconds: 3600, status: 'running' }),
      NOW,
      null
    )

    expect(alert).toMatchObject({ at: NOW - 400, text: 'Lượt chạy vượt thời gian cho phép', tone: 'red' })
  })

  it('running: a lapsed lease is red unless a heartbeat landed after it', () => {
    const base = { claim_expires: NOW - 300, current_run_started_at: NOW - 900, status: 'running' }

    expect(auraAlert(task({ ...base, last_heartbeat_at: NOW - 400 }), NOW, null)).toMatchObject({
      text: 'Lượt xử lý đã hết hạn',
      tone: 'red'
    })
    expect(auraAlert(task({ ...base, last_heartbeat_at: NOW - 30 }), NOW, null).text).toBe(
      'Đang thực hiện · lượt hiện tại'
    )
  })

  it('running: no new signal for 10 minutes is amber, from the last heartbeat', () => {
    const alert = auraAlert(
      task({ current_run_started_at: NOW - 1800, last_heartbeat_at: NOW - 660, status: 'running' }),
      NOW,
      null
    )

    expect(alert).toMatchObject({ at: NOW - 660, text: 'Chưa thấy tín hiệu mới', time: '11 phút', tone: 'amber' })
  })

  it('running: a healthy run is untinted and counts from the CURRENT run start', () => {
    const alert = auraAlert(
      task({
        current_run_started_at: NOW - 125,
        last_heartbeat_at: NOW - 5,
        started_at: NOW - 99999,
        status: 'running'
      }),
      NOW,
      null
    )

    expect(alert).toMatchObject({ text: 'Đang thực hiện · lượt hiện tại', time: '2 phút', tone: '' })
  })

  it('running without a run start: no duration, never stale', () => {
    const alert = auraAlert(task({ last_heartbeat_at: NOW - 5000, status: 'running' }), NOW, null)

    expect(alert).toMatchObject({ text: 'Đang thực hiện · lượt hiện tại', time: '', tone: '' })
  })

  it('ready after a failed run is red', () => {
    expect(auraAlert(task({ consecutive_failures: 2, last_failure_error: 'boom' }), NOW, NOW - 10)).toMatchObject({
      text: 'Lượt trước gặp lỗi · chờ chạy lại',
      tone: 'red'
    })
    expect(auraAlert(task({ consecutive_failures: 2, last_failure_error: null }), NOW, NOW - 10).text).toBe(
      'Chờ bắt đầu'
    )
  })

  it('ready turns amber after an hour, todo after a week; unknown start never does', () => {
    expect(auraAlert(task(), NOW, NOW - 1800)).toMatchObject({ text: 'Chờ bắt đầu', time: '30 phút', tone: '' })
    expect(auraAlert(task(), NOW, NOW - 3600)).toMatchObject({ text: 'Chờ bắt đầu', tone: 'amber' })
    expect(auraAlert(task(), NOW, null)).toMatchObject({ text: 'Chờ bắt đầu', time: '', tone: '' })
    expect(auraAlert(task({ status: 'todo' }), NOW, NOW - 8 * 86400)).toMatchObject({
      text: 'Chưa bắt đầu',
      time: '192 giờ 0 phút',
      tone: 'amber'
    })
    expect(auraAlert(task({ status: 'todo' }), NOW, NOW - 86400).tone).toBe('')
    expect(auraAlert(task({ status: 'todo' }), NOW, null).tone).toBe('')
  })
})

describe('phase start', () => {
  const ev = (id: number, kind: string, created_at: number, payload: unknown = null): KanbanEvent => ({
    created_at,
    id,
    kind,
    payload
  })

  it('takes the newest event that entered the current status', () => {
    const events = [ev(1, 'created', 10), ev(2, 'promoted', 20), ev(3, 'claimed', 30), ev(4, 'reclaimed', 40)]

    expect(phaseStart(task({ created_at: 10 }), events)).toBe(40)
    expect(phaseStart(task({ status: 'review' }), [ev(1, 'review_requested', 77)])).toBe(77)
  })

  it('reads a status event payload, JSON string or object', () => {
    expect(phaseStart(task({ status: 'blocked' }), [ev(1, 'status', 50, '{"status":"blocked"}')])).toBe(50)
    expect(phaseStart(task({ status: 'todo' }), [ev(1, 'status', 60, { status: 'todo' })])).toBe(60)
  })

  it('falls back to creation only for a never-started, never-moved task', () => {
    expect(phaseStart(task({ created_at: 10, status: 'todo' }), [ev(1, 'created', 10)])).toBe(10)
    expect(phaseStart(task({ created_at: 10, started_at: 20, status: 'ready' }), [])).toBeNull()
    expect(phaseStart(task({ created_at: 10, status: 'ready' }), [ev(1, 'claimed', 30)])).toBeNull()
  })

  it('has no phase for running/scheduled/done', () => {
    expect(phaseStart(task({ created_at: 10, status: 'running' }), [])).toBeNull()
    expect(phaseStart(task({ created_at: 10, status: 'scheduled' }), [])).toBeNull()
  })
})

describe('approval tickets', () => {
  const id = (n: number) => String(n).repeat(32).slice(0, 32)
  const rows = [
    { id: id(1), profile: 'marketing', status: 'pending', title: '[t_abc] Bài đăng tuần' },
    { id: id(2), profile: 'marketing', status: 'approved', title: '[t_abc] Bản cũ' },
    { id: 'not-hex', profile: 'ke-toan', status: 'approved', title: '[t_def] Phiếu chi' },
    { id: id(3), profile: 'ke-toan', status: 'revision', title: 'Không gắn thẻ' },
    { id: id(4), profile: 'sales-cskh', status: 'rejected', title: '[t_ghi] Báo giá' }
  ]

  it('keys tickets by the task id in the title; the first row wins; invalid ids are skipped', () => {
    const links = decisionLinks(rows)

    expect(Object.keys(links).sort()).toEqual(['t_abc', 't_ghi'])
    expect(links.t_abc.status).toBe('pending')
  })

  it('labels the status only on the Aura board for the ticket owner', () => {
    const links = decisionLinks(rows)

    expect(decisionLabel({ assignee: 'marketing', id: 't_abc' }, links, '')).toBe('Chờ anh duyệt')
    expect(decisionLabel({ assignee: 'marketing', id: 't_abc' }, links, 'default')).toBe('Chờ anh duyệt')
    expect(decisionLabel({ assignee: 'sales-cskh', id: 't_ghi' }, links, '')).toBe('Đã từ chối')
    expect(decisionLabel({ assignee: 'default', id: 't_abc' }, links, '')).toBeNull()
    expect(decisionLabel({ assignee: 'marketing', id: 't_abc' }, links, 'other-board')).toBeNull()
    expect(
      decisionLabel(
        { assignee: 'a', id: 't_q' },
        decisionLinks([{ ...rows[0], profile: 'a', status: 'revision', title: '[t_q] x' }]),
        ''
      )
    ).toBe('Yêu cầu sửa')
    expect(decisionLinks(null)).toEqual({})
  })
})

describe('Fanpage body splitting', () => {
  const post = `Fanpage | AuraSoft\nĐăng 09:00 · 20/12/2026\nẢnh #7 · ${'a'.repeat(64)}\n\nDòng 1\n✅ Ý chính\n#AuraSoft #giải_pháp`

  it('previews only on the default board', () => {
    expect(fanpageParts(post, 'marketing-board')).toBeNull()
    expect(fanpageParts(post, '')).toEqual([{ kind: 'post', text: post }])
    expect(fanpageParts(post, 'default')).toEqual([{ kind: 'post', text: post }])
    expect(fanpageParts('Ghi chú thường', '')).toBeNull()
    expect(fanpageParts(null, '')).toBeNull()
  })

  it('splits on the separator: later parts starting "Fanpage | " are posts, the rest markdown', () => {
    const body = ['**Yêu cầu**', post, 'Ghi chú cuối', 'Fanpage | B\nx\nẢnh #1 · bad\n\ny'].join(POST_SEPARATOR)
    const parts = fanpageParts(body, '')!

    expect(parts.map(p => p.kind)).toEqual(['markdown', 'post', 'markdown', 'post'])
    expect(parts[0].text).toBe('**Yêu cầu**')
    expect(parts[1].text).toBe(post)
  })

  it('keeps the first part as markdown even when it starts "Fanpage | "; no post part = no preview', () => {
    expect(fanpageParts([post, 'tail'].join(POST_SEPARATOR), '')).toBeNull()
    expect(fanpageParts(['a', 'b'].join(POST_SEPARATOR), '')).toBeNull()
  })

  it('parses the post header (CRLF tolerated) and keeps caption line breaks', () => {
    expect(parseFanpagePost(post.replace(/\n/g, '\r\n'))).toEqual({
      caption: 'Dòng 1\n✅ Ý chính\n#AuraSoft #giải_pháp',
      imageId: '7',
      meta: 'Đăng 09:00 · 20/12/2026',
      name: 'AuraSoft',
      sha256: 'a'.repeat(64)
    })
    expect(parseFanpagePost('Fanpage | thiếu ảnh')).toEqual({ caption: 'Fanpage | thiếu ảnh' })
  })

  it('marks Vietnamese hashtags', () => {
    const runs = captionRuns('Xem #AuraSoft và #giải_pháp2!')

    expect(runs.filter((_, i) => i % 2)).toEqual(['#AuraSoft', '#giải_pháp2'])
    expect(runs.join('')).toBe('Xem #AuraSoft và #giải_pháp2!')
  })
})

describe('post image verification', () => {
  it('portable SHA-256 matches the standard vectors and WebCrypto', async () => {
    const abc = new TextEncoder().encode('abc')

    expect(sha256HexSync(new Uint8Array())).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256HexSync(abc)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    const long = new Uint8Array(1000).map((_, i) => i % 251)
    expect(sha256HexSync(long)).toBe(await sha256Hex(long))
  })

  it('accepts PNG/JPEG bytes with the named digest, refuses anything else', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
    const digest = sha256HexSync(png)

    await expect(verifyPostImage(png, digest)).resolves.toBe('image/png')
    await expect(verifyPostImage(png, 'f'.repeat(64))).rejects.toThrow('digest')
    const gif = new TextEncoder().encode('GIF89a')
    await expect(verifyPostImage(gif, sha256HexSync(gif))).rejects.toThrow('type')
    await expect(verifyPostImage(new Uint8Array(), digest)).rejects.toThrow('size')
  })
})
