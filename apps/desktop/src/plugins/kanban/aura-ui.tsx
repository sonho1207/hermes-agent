/**
 * AuraSoft board UI (rules in aura-status.ts): the Scheduled run time line,
 * the card status/warning label, the approval-ticket status text, and the
 * Fanpage post preview. Built from the app's own primitives and tokens; the
 * only fixed palette is the post card, which mirrors how Facebook shows it.
 */

import {
  Dialog,
  DialogContent,
  DialogTitle,
  readAuraRequests,
  readKanbanAttachmentBytes,
  useQuery
} from '@hermes/plugin-sdk'
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { fetchTask, routedToScope } from './api'
import {
  type ApprovalRequest,
  approveView,
  isPostBody,
  isWaitingCard,
  lastCommentId,
  markerAfter,
  PENDING_TTL
} from './approve-button'
import {
  ALERT_HUE,
  type AuraAlert,
  auraAlert,
  captionRuns,
  type DecisionLink,
  decisionLinks,
  type DecisionRow,
  hasPhase,
  isAuraBoard,
  parseFanpagePost,
  phaseStart,
  runWhen,
  verifyPostImage
} from './aura-status'
import type { KanbanComment, KanbanTask, KanbanTaskFull } from './types'
import { errText, useKanban } from './ui'

// ── a shared minute clock ───────────────────────────────────────────────────
// Labels recompute every minute while the tab is visible and at once when it
// becomes visible again. Only a timestamp changes, so components re-render in
// place: drafts typed in the drawer (local state) are untouched.

let nowSeconds = Math.floor(Date.now() / 1000)
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined

function tick() {
  nowSeconds = Math.floor(Date.now() / 1000)
  listeners.forEach(listener => listener())
}

const onVisibility = () => {
  if (!document.hidden) {
    tick()
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)

  if (listeners.size === 1) {
    nowSeconds = Math.floor(Date.now() / 1000)
    timer = setInterval(() => !document.hidden && tick(), 60_000)
    document.addEventListener('visibilitychange', onVisibility)
  }

  return () => {
    listeners.delete(listener)

    if (listeners.size === 0) {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }
}

export const useNowSeconds = () => useSyncExternalStore(subscribe, () => nowSeconds)

// ── when the card entered its current status ────────────────────────────────
// One detail read per waiting card, at most three in flight; only the
// timestamp is cached, keyed by status + run so a move re-reads it.

let inFlight = 0
const queue: Array<() => void> = []

function limited<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      inFlight++
      job()
        .then(resolve, reject)
        .finally(() => {
          inFlight--
          queue.shift()?.()
        })
    }

    if (inFlight < 3) {
      run()
    } else {
      queue.push(run)
    }
  })
}

export function usePhaseStart(task: KanbanTask, scope: string, board: string): null | number {
  const { data } = useQuery({
    enabled: query => hasPhase(task.status) && routedToScope(query),
    gcTime: 10 * 60_000,
    queryFn: () =>
      limited(async () => {
        const detail = await fetchTask(task.id)

        // Unknown phase age must not raise an alarm.
        return detail.task.status === task.status ? phaseStart(task, detail.events) : null
      }).catch(() => null),
    queryKey: ['kanban', 'phase', scope, board, task.id, task.status, task.current_run_id ?? null],
    retry: false,
    staleTime: Infinity
  })

  return data ?? null
}

/** The card label for a task, recomputed with the shared minute clock. */
export function useAuraAlert(task: KanbanTask, since: null | number, failed: boolean): AuraAlert {
  return auraAlert(task, useNowSeconds(), since, failed)
}

// ── approval tickets (decided on Telegram; status only) ─────────────────────

// One ledger read (GET /api/aura/requests, founder session only) feeds both the
// ticket status text and the Duyệt button; any failure reads as "no tickets".
export const auraRequestsKey = (scope: string) => ['kanban', 'aura-requests', scope] as const

const readRequests = () =>
  readAuraRequests<ApprovalRequest[]>().then(
    rows => (Array.isArray(rows) ? rows : []),
    () => []
  )

export function useDecisionLinks(scope: string, board: string): Record<string, DecisionLink> {
  const { data } = useQuery({
    enabled: query => isAuraBoard(board) && routedToScope(query),
    queryFn: readRequests,
    queryKey: auraRequestsKey(scope),
    refetchInterval: 12_000,
    retry: false,
    select: rows => decisionLinks(rows as DecisionRow[])
  })

  return data ?? {}
}

/** The ledger rows themselves (title, body, status) for the Duyệt button mapping. */
export function useAuraRequests(scope: string, board: string): ApprovalRequest[] {
  const { data } = useQuery({
    enabled: query => isAuraBoard(board) && routedToScope(query),
    queryFn: readRequests,
    queryKey: auraRequestsKey(scope),
    refetchInterval: 12_000,
    retry: false
  })

  return data ?? []
}

// ── the Duyệt button (rules in approve-button.ts) ───────────────────────────

const APPROVE_BLUE = '#175ce5'

/**
 * A prominent "Duyệt" on a card in Review with exactly one pending approval:
 * confirm → one marker comment through the normal comment API → "Đã gửi duyệt"
 * while the card is re-read every 5 s until the system's "[KB#id]" reply (or a
 * status change) arrives. Disabled while a marker waits for its reply, so a
 * second click (or reopening the card) never sends twice.
 */
export function ApproveBar({
  comments,
  onPoll,
  onSend,
  requests,
  task
}: {
  comments: readonly KanbanComment[]
  onPoll: () => void
  onSend: () => Promise<unknown>
  requests: readonly ApprovalRequest[]
  task: KanbanTaskFull
}) {
  const k = useKanban()
  const a = k.aura.approve
  const now = useNowSeconds()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [after, setAfter] = useState<null | number>(null)
  const [sentAt, setSentAt] = useState(0)
  const [failed, setFailed] = useState('')
  const lock = useRef(false)
  const view = approveView(task, comments, requests, now)
  const ownSeen = after != null && markerAfter(comments, after)
  const confirmed = after != null && ownSeen && (view.answeredId != null || !isWaitingCard(task))
  // This tab's own click waits on the browser clock (server and browser clocks may differ).
  const ownWaiting = after != null && Math.floor(Date.now() / 1000) - sentAt < PENDING_TTL
  const waiting = !confirmed && (busy || ownWaiting || view.sentId != null)
  const stale = !confirmed && !waiting && (view.stale || after != null)

  // The drawer instance is reused across cards: forget the previous card's click.
  useEffect(() => {
    setAfter(null)
    setFailed('')
    setOpen(false)
  }, [task.id])

  useEffect(() => {
    if (!waiting) {
      return
    }

    const timer = setInterval(onPoll, 5_000)

    return () => clearInterval(timer)
  }, [waiting, onPoll])

  // Once confirmed, re-read the ledger at once so the ticket status text follows without waiting 12 s.
  useEffect(() => {
    if (confirmed) {
      onPoll()
    }
  }, [confirmed, onPoll])

  if (!view.show && !view.ambiguous && !waiting && !confirmed) {
    return null
  }

  const send = async () => {
    if (lock.current) {
      return
    }

    lock.current = true
    setBusy(true)
    setFailed('')
    setAfter(lastCommentId(comments))
    setSentAt(Math.floor(Date.now() / 1000))

    try {
      await onSend()
      setOpen(false)
      onPoll()
    } catch (err) {
      setAfter(null)
      setFailed(a.failed(errText(err)))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const target = view.target
  const what =
    target?.kind === 'plan'
      ? a.confirmPlan
      : target?.kind === 'series'
        ? a.confirmSeries
        : isPostBody(task.body)
          ? a.confirmPost
          : a.confirmCard
  const status = confirmed
    ? { tone: '#15803d', text: a.done }
    : waiting
      ? { tone: APPROVE_BLUE, text: a.sent }
      : failed
        ? { tone: '#b91c1c', text: failed }
        : stale
          ? { tone: '#b45309', text: a.stale }
          : view.ambiguous
            ? { tone: '#475569', text: a.ambiguous(view.ambiguous) }
            : null

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-aura-approve="true">
      {view.show && !confirmed && (
        <button
          aria-label={a.button}
          className="inline-flex h-10 min-w-28 shrink-0 items-center justify-center gap-1.5 rounded-lg px-5 text-[0.875rem] font-semibold text-white transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60 max-sm:h-11 max-sm:w-full"
          data-aura-approve-button="true"
          disabled={waiting}
          onClick={() => setOpen(true)}
          style={{ backgroundColor: APPROVE_BLUE, outlineColor: APPROVE_BLUE }}
          title={a.tip}
          type="button"
        >
          {waiting ? a.sending : a.button}
        </button>
      )}
      {status && (
        <span
          className="min-w-0 text-[0.8125rem] font-medium leading-snug [overflow-wrap:anywhere]"
          data-aura-approve-status={
            confirmed ? 'done' : waiting ? 'sent' : failed ? 'failed' : stale ? 'stale' : 'ambiguous'
          }
          role="status"
          style={{ color: status.tone }}
        >
          {status.text}
        </span>
      )}
      <Dialog onOpenChange={next => !busy && setOpen(next)} open={open}>
        <DialogContent
          aria-describedby={undefined}
          bodyClassName="flex flex-col gap-3 p-5"
          className="w-[min(30rem,92vw)] max-w-none"
          showCloseButton={false}
        >
          <DialogTitle className="leading-snug [overflow-wrap:anywhere]">
            {a.confirmTitle(task.title || task.id)}
          </DialogTitle>
          <p className="text-[0.875rem] leading-relaxed text-(--ui-text-secondary)" data-aura-approve-what="true">
            {what}
          </p>
          <p className="text-[0.8125rem] leading-relaxed text-(--ui-text-tertiary)">{a.confirmRevise}</p>
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button
              className="inline-flex h-10 items-center rounded-lg border px-4 text-[0.875rem] font-medium hover:bg-[#eff6ff] disabled:opacity-60 max-sm:h-11 max-sm:flex-1"
              disabled={busy}
              onClick={() => setOpen(false)}
              style={{ backgroundColor: '#fff', borderColor: '#CBD5E1', color: '#334155' }}
              type="button"
            >
              {a.cancel}
            </button>
            <button
              className="inline-flex h-10 items-center justify-center rounded-lg px-5 text-[0.875rem] font-semibold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60 max-sm:h-11 max-sm:flex-1"
              data-aura-approve-confirm="true"
              disabled={busy || waiting}
              onClick={() => void send()}
              style={{ backgroundColor: APPROVE_BLUE }}
              type="button"
            >
              {busy ? a.sending : a.confirm}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ── pieces ──────────────────────────────────────────────────────────────────

/** "Lịch chạy: …" (Scheduled only), Vietnam time. */
export function ScheduleLine({ detail = false, task }: { detail?: boolean; task: KanbanTask }) {
  const k = useKanban()

  if (task.status !== 'scheduled') {
    return null
  }

  return (
    <div
      className={
        detail
          ? 'rounded-sm py-1.5 pr-2 pl-2 text-[0.8125rem] font-semibold leading-snug text-foreground'
          : 'rounded-sm py-1 pr-1.5 pl-1.5 text-[0.75rem] font-semibold leading-snug text-foreground'
      }
      data-aura-schedule={detail ? 'detail' : 'card'}
      style={{ backgroundColor: 'rgba(66,142,238,.11)', borderLeft: '3px solid #3781e5' }}
      title={k.aura.vnTime}
    >
      {runWhen(task.scheduled_until)}
    </div>
  )
}

/** The tinted status label; untinted states only live in the tooltip, as before. */
export function AlertLine({ alert }: { alert: AuraAlert }) {
  if (!alert.tone) {
    return null
  }

  const hue = ALERT_HUE[alert.tone]

  return (
    <div
      className="pl-1.5 text-[0.75rem] font-semibold leading-snug [overflow-wrap:anywhere]"
      data-aura-alert={alert.tone}
      style={{ borderLeft: `3px solid ${hue}`, color: hue }}
      title={alert.tip}
    >
      {alert.text}
      {alert.time ? ` · ${alert.time}` : ''}
    </div>
  )
}

export function DecisionText({ label }: { label: null | string }) {
  const k = useKanban()

  if (!label) {
    return null
  }

  return (
    <span
      className="w-fit text-[0.75rem] font-semibold leading-snug"
      data-aura-decision="true"
      style={{ color: ALERT_HUE.blue }}
      title={k.aura.decision.via}
    >
      {label}
    </span>
  )
}

// ── Fanpage post preview (port of web/src/PostPreview.tsx) ──────────────────

const POST_BOARD = 'default'

function PostImage({ imageId, name, sha256 }: { imageId?: string; name?: string; sha256?: string }) {
  const k = useKanban()
  const [pic, setPic] = useState('')
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const abort = new AbortController()
    let url = ''
    let live = true

    setPic('')
    setFailed(false)

    const read = async () => {
      if (!imageId || !sha256) {
        throw new Error('no image')
      }

      const bytes = await readKanbanAttachmentBytes(imageId, POST_BOARD, abort.signal)
      const type = await verifyPostImage(bytes, sha256)

      if (live) {
        url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }))
        setPic(url)
      }
    }

    read().catch(() => live && setFailed(true))

    return () => {
      live = false
      abort.abort()

      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [imageId, sha256])

  if (failed) {
    return (
      <div className="p-3.5" role="alert" style={{ color: '#ad2514' }}>
        {k.aura.post.failed}
      </div>
    )
  }

  if (!pic) {
    return <div className="p-3">{k.aura.post.checking}</div>
  }

  return (
    <>
      <img
        alt={`${k.aura.post.imageAlt} ${name ?? ''}`.trim()}
        className="block h-auto w-full cursor-zoom-in"
        onClick={() => setOpen(true)}
        onError={() => setFailed(true)}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setOpen(true)
          }
        }}
        role="button"
        src={pic}
        tabIndex={0}
        title={k.aura.post.enlarge}
      />
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent
          aria-describedby={undefined}
          bodyClassName="flex flex-col items-end gap-1.5 p-1.5"
          className="w-auto max-w-[95vw]"
          showCloseButton={false}
        >
          <DialogTitle className="sr-only">{k.aura.post.fullImage}</DialogTitle>
          <button
            className="rounded px-2 py-0.5 text-[0.8125rem] text-(--ui-text-secondary) hover:bg-(--chrome-action-hover)"
            onClick={() => setOpen(false)}
            type="button"
          >
            {k.aura.post.close}
          </button>
          <img
            alt={k.aura.post.fullImage}
            className="max-h-[82vh] max-w-[91vw] object-contain"
            onClick={() => setOpen(false)}
            src={pic}
          />
        </DialogContent>
      </Dialog>
    </>
  )
}

/** A "Fanpage | …" body rendered the way the post will look on Facebook. */
export function FanpagePostPreview({ body }: { body: string }) {
  const post = parseFanpagePost(body)

  return (
    <div
      className="mx-auto my-3.5 box-border w-full min-w-0 max-w-[550px] overflow-hidden rounded-[14px] text-left [overflow-wrap:anywhere]"
      data-fb-post=""
      style={{ background: '#fff', border: '1px solid #dbe1ea', color: '#18202c', fontSize: 15, lineHeight: 1.46 }}
    >
      <div className="flex items-center gap-2.5 p-3.5">
        <span
          aria-hidden
          className="shrink-0 rounded-full font-bold"
          style={{ background: '#136453', color: 'white', padding: '10px 12px' }}
        >
          A
        </span>
        <div className="min-w-0">
          <b>{post.name}</b>
          <div style={{ color: '#526174', fontSize: 13 }}>{post.meta}</div>
        </div>
      </div>
      <div className="px-3.5 pb-3.5 whitespace-pre-wrap" data-caption="">
        {captionRuns(post.caption).map((run, i): ReactNode =>
          i % 2 ? (
            <span key={i} style={{ color: '#0866cc' }}>
              {run}
            </span>
          ) : (
            run
          )
        )}
      </div>
      <PostImage imageId={post.imageId} name={post.name} sha256={post.sha256} />
    </div>
  )
}
