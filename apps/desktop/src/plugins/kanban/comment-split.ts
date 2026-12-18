/**
 * Founder view of a task's comment thread (AuraSoft): the human's own notes and
 * the bots' direct replies to them stay readable, the newest "[Cho anh]" brief
 * is pinned under the title, and bot-to-bot traffic folds away. Pure so the
 * split and the inbox receipts are tested without rendering the drawer.
 */

import type { KanbanComment, KanbanEvent } from './types'

/** Authors that are the human (the founder), not a bot profile. */
export const HUMAN_AUTHORS: readonly string[] = ['admin', 'dashboard']

/** The bot profiles that answer the founder's inbox on the default board. */
export const INBOX_BOTS: readonly string[] = ['default', 'marketing', 'sales-cskh', 'ke-toan']

/** Only this board runs the founder inbox; '' is the default board's slug. */
const INBOX_BOARDS = new Set(['', 'default'])

/** A read with no reply after this long reads as "waiting", not "working". */
export const READ_WAIT_SECONDS = 900

// `[KB#12] ` addresses a reply to comment 12; `[Cho anh]` marks the brief,
// optionally bolded and optionally after a reply tag.
const BRIEF_RE = /^\s*(?:\[KB#\d+\]\s*)?(?:\*\*)?\[Cho anh\](?:\*\*)?\s*/i
const REPLY_RE = /^\[KB#(\d+)\]/

export const isHumanAuthor = (author: null | string | undefined) => HUMAN_AUTHORS.includes(author ?? '')

/** The brief's body without its `[KB#n] **[Cho anh]**` tag. */
export const stripBriefTag = (body: null | string | undefined) => String(body ?? '').replace(BRIEF_RE, '')

/** The comment id a `[KB#id]` reply addresses, or null. */
export function replyTarget(body: null | string | undefined): null | number {
  const match = REPLY_RE.exec(body ?? '')

  return match ? Number(match[1]) : null
}

export interface CommentSplit {
  /** Newest bot-written "[Cho anh]" brief, pinned under the title. */
  brief: KanbanComment | null
  /** The human's comments and bot replies addressed to them, in thread order. */
  visible: KanbanComment[]
  /** Everything else (bot-to-bot traffic, superseded briefs), oldest first. */
  hidden: KanbanComment[]
}

export function splitComments(list: readonly KanbanComment[]): CommentSplit {
  const humanIds = new Set(list.filter(c => isHumanAuthor(c.author)).map(c => Number(c.id)))
  const visible: KanbanComment[] = []
  const hidden: KanbanComment[] = []
  let brief: KanbanComment | null = null

  for (const comment of list) {
    const human = isHumanAuthor(comment.author)

    // A human typing "[Cho anh]" is still the human talking, not a brief.
    if (!human && BRIEF_RE.test(comment.body ?? '')) {
      if (!brief || Number(comment.id) > Number(brief.id)) {
        if (brief) {
          hidden.push(brief)
        }

        brief = comment
      } else {
        hidden.push(comment)
      }

      continue
    }

    const target = replyTarget(comment.body)

    if (human || (target !== null && humanIds.has(target))) {
      visible.push(comment)
    } else {
      hidden.push(comment)
    }
  }

  hidden.sort((a, b) => Number(a.id) - Number(b.id))

  return { brief, visible, hidden }
}

export type InboxStage = 'processing' | 'readWaiting' | 'received' | 'replied'

export interface InboxReceipt {
  /** The human comment this receipt belongs to. */
  id: number
  /** Where clicking the receipt jumps: the bot's reply, else the comment itself. */
  to: number
  stage: InboxStage
  /** The bot that read or replied ('' while nobody has). */
  bot: string
  /** Unix seconds of the latest step (reply, read, or the comment itself). */
  stamp: number
}

function payloadObject(payload: unknown): Record<string, unknown> {
  if (typeof payload === 'string' && payload) {
    try {
      const parsed: unknown = JSON.parse(payload)

      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
}

/**
 * Delivery status of each human comment on the founder-inbox board: received →
 * processing (a bot logged `inbox_read`) → read-and-waiting (no reply after
 * READ_WAIT_SECONDS) → replied (a bot posted `[KB#id] …`). Empty off that board.
 */
export function inboxReceipts(
  comments: readonly KanbanComment[],
  events: readonly KanbanEvent[],
  board: string,
  nowSeconds = Date.now() / 1000
): Map<number, InboxReceipt> {
  const out = new Map<number, InboxReceipt>()

  if (!INBOX_BOARDS.has(board)) {
    return out
  }

  const replies = new Map<number, KanbanComment>()
  const reads = new Map<number, { bot: string; created_at: number }>()

  for (const comment of comments) {
    const target = /^\[KB#(\d+)\] /.exec(comment.body ?? '')

    if (target && INBOX_BOTS.includes(comment.author) && Number(target[1]) < Number(comment.id)) {
      replies.set(Number(target[1]), comment)
    }
  }

  for (const event of events) {
    if (event.kind !== 'inbox_read') {
      continue
    }

    const payload = payloadObject(event.payload)
    const bot = typeof payload.bot === 'string' ? payload.bot : ''

    if (INBOX_BOTS.includes(bot) && payload.comment_id != null) {
      reads.set(Number(payload.comment_id), { bot, created_at: event.created_at })
    }
  }

  for (const comment of comments) {
    if (!isHumanAuthor(comment.author)) {
      continue
    }

    const id = Number(comment.id)
    const reply = replies.get(id)
    const read = reads.get(id)

    const stage: InboxStage = reply
      ? 'replied'
      : read
        ? nowSeconds - read.created_at > READ_WAIT_SECONDS
          ? 'readWaiting'
          : 'processing'
        : 'received'

    out.set(id, {
      id,
      to: reply ? Number(reply.id) : id,
      stage,
      bot: reply ? reply.author : (read?.bot ?? ''),
      stamp: (reply ?? read ?? comment).created_at
    })
  }

  return out
}
