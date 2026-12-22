/**
 * AuraSoft "Duyệt" button (Founder 23/12/2026): on a card waiting for the
 * founder's decision, the button approves; every comment he types there is a
 * revision request. Pure (no React, no fetch) so every rule is unit-tested;
 * aura-ui.tsx renders it.
 *
 * The button writes ONE comment whose whole body is APPROVE_MARKER through the
 * existing comment API (the server records the logged-in user as author).
 * kanban-ops `founder_comment.py` approves only a comment by `admin` whose
 * trimmed body equals the same marker on a card in Review with exactly one
 * mapped pending request — keep both strings identical (a kanban-ops test reads
 * this file and compares).
 *
 * Mapping mirrors founder_comment.targets():
 *  (a) a pending ledger request titled "[<card id>] …" — not for cards the
 *      workflow engine decides itself (key "wf:run_…", except single
 *      fanpage.publish post cards);
 *  (b) a pending "[wf:…]" request whose body says "Xem thẻ <card id> trên Kanban";
 *  (c) a series post card (key "wf:run_<x>:<node>:<stt>[:a<n>][:r<n>]") — the
 *      workflow decides that one post.
 */

import { isHumanAuthor, replyTarget } from './comment-split'
import type { KanbanComment, KanbanTask } from './types'

export const APPROVE_MARKER = '✅ Duyệt (nút Duyệt trên thẻ)'

/** Seconds a sent approval may stay unanswered before the button is offered again. */
export const PENDING_TTL = 5 * 60

/** `GET /api/aura/requests` row (only the fields read here). */
export interface ApprovalRequest {
  id: string
  title: string
  body?: null | string
  status: string
}

export type ApprovalTarget =
  | { kind: 'card' | 'plan'; requestId: string; title: string }
  | { kind: 'series'; node: string; run: string; stt: number }

type CardFields = Pick<KanbanTask, 'current_run_id' | 'id' | 'status'> & {
  body?: null | string
  idempotency_key?: null | string
}

const SERIES_KEY = /^wf:(run_[0-9a-f]+):([A-Za-z0-9_-]+):(\d+)(?::a\d+)?(?::r\d+)?$/
const SINGLE_KEY = /^wf:run_[0-9a-f]+:[A-Za-z0-9_-]+:v\d+(:r\d+)?$/
const POST_HEAD = /^(Fanpage|Email|Website) \| /
const POST_WHEN = /\d:\d\d ngày \d+\/\d+\/\d{4}/

/** content_flow.is_post: a channel line + a "HH:MM ngày D/M/YYYY" time. */
export const isPostBody = (body: null | string | undefined) => POST_HEAD.test(body ?? '') && POST_WHEN.test(body ?? '')

/** content_flow.engine_decides: workflow cards whose decision the engine applies itself (no "[<card>]" request). */
function engineDecides(card: CardFields): boolean {
  const key = card.idempotency_key ?? ''

  if (!key.startsWith('wf:run_') || SERIES_KEY.test(key)) {
    return false
  }

  return !(isPostBody(card.body) && SINGLE_KEY.test(key))
}

/** Card in Review without a running turn — the only state founder_comment decides. */
export const isWaitingCard = (card: Pick<KanbanTask, 'current_run_id' | 'status'>) =>
  card.status === 'review' && !card.current_run_id

/** Every pending approval this card maps to (founder_comment.targets). */
export function approvalTargets(
  card: CardFields,
  requests: readonly ApprovalRequest[] | null | undefined
): ApprovalTarget[] {
  const pending = (requests ?? []).filter(row => row && row.status === 'pending' && typeof row.title === 'string')
  const series = SERIES_KEY.exec(card.idempotency_key ?? '')
  const out: ApprovalTarget[] = []

  if (!series && !engineDecides(card)) {
    for (const row of pending) {
      if (row.title.startsWith(`[${card.id}] `)) {
        out.push({ kind: 'card', requestId: row.id, title: row.title })
      }
    }
  }

  const see = `Xem thẻ ${card.id} trên Kanban`

  for (const row of pending) {
    if (row.title.startsWith('[wf:') && (row.body ?? '').includes(see)) {
      out.push({ kind: 'plan', requestId: row.id, title: row.title })
    }
  }

  if (series) {
    out.push({ kind: 'series', node: series[2], run: series[1], stt: Number(series[3]) })
  }

  return out
}

export const isApproveMarker = (body: null | string | undefined) =>
  String(body ?? '')
    .normalize('NFC')
    .trim() === APPROVE_MARKER

export interface ApproveView {
  /** Card waits for the founder and exactly one request maps: show the button + the comment hint. */
  show: boolean
  /** Waiting card with several mapped requests: no button (founder_comment refuses), point to Telegram. */
  ambiguous: number
  target: ApprovalTarget | null
  /** Newest marker comment still waiting for its "[KB#id]" reply (button disabled meanwhile). */
  sentId: null | number
  /** That marker is older than PENDING_TTL: say so and offer the button again. */
  stale: boolean
  /** The system answered the newest marker comment ("[KB#id] …"). */
  answeredId: null | number
}

const HIDDEN: ApproveView = { show: false, ambiguous: 0, target: null, sentId: null, stale: false, answeredId: null }

/** What the drawer shows for the Duyệt button, from the card, its comments and the ledger rows. */
export function approveView(
  card: CardFields | null | undefined,
  comments: readonly KanbanComment[] | null | undefined,
  requests: readonly ApprovalRequest[] | null | undefined,
  now: number
): ApproveView {
  if (!card) {
    return HIDDEN
  }

  const list = comments ?? []
  const answered = new Set(list.filter(c => !isHumanAuthor(c.author)).map(c => replyTarget(c.body)))
  const marker = list
    .filter(c => isHumanAuthor(c.author) && isApproveMarker(c.body))
    .reduce<KanbanComment | null>((a, c) => (!a || Number(c.id) > Number(a.id) ? c : a), null)
  const markerId = marker ? Number(marker.id) : null
  const replied = markerId != null && answered.has(markerId)

  if (!isWaitingCard(card)) {
    return { ...HIDDEN, answeredId: replied ? markerId : null }
  }

  const targets = approvalTargets(card, requests)

  if (targets.length !== 1) {
    return { ...HIDDEN, ambiguous: targets.length > 1 ? targets.length : 0, answeredId: replied ? markerId : null }
  }

  const sent = markerId != null && !replied
  const stale = sent && now - Number(marker!.created_at || 0) > PENDING_TTL

  return {
    show: true,
    ambiguous: 0,
    target: targets[0],
    sentId: sent && !stale ? markerId : null,
    stale,
    answeredId: replied ? markerId : null
  }
}

/** Highest comment id on the card (a click remembers it to spot its own marker comment). */
export const lastCommentId = (comments: readonly KanbanComment[] | null | undefined) =>
  (comments ?? []).reduce((max, c) => Math.max(max, Number(c.id) || 0), 0)

/** A marker comment newer than `after` exists (the click's own comment reached the card). */
export const markerAfter = (comments: readonly KanbanComment[] | null | undefined, after: number) =>
  (comments ?? []).some(c => Number(c.id) > after && isHumanAuthor(c.author) && isApproveMarker(c.body))
