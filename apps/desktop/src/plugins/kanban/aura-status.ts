/**
 * AuraSoft board semantics ported from the old dashboard Kanban plugin: the
 * Scheduled lane's run time, the card status/warning label with its duration,
 * the "[Chờ thông tin]" lane, approval-ticket status, and the Fanpage post
 * split of a task body. Pure (no React, no fetch) so every rule is unit-tested;
 * aura-ui.tsx renders it. All times are Vietnam time (UTC+7).
 */

import { AURA_VI } from './i18n'
import type { KanbanColumn, KanbanEvent, KanbanTask } from './types'

const A = AURA_VI.alert

export const VN_TIME_ZONE = 'Asia/Ho_Chi_Minh'

/** Boards that carry the founder's AuraSoft workflow; '' is the server's default board. */
const AURA_BOARDS = new Set(['', 'default'])

export const isAuraBoard = (board: null | string | undefined) => AURA_BOARDS.has(board ?? '')

// ── Scheduled lane ──────────────────────────────────────────────────────────

export const NO_RUN_TIME = AURA_VI.noRunTime

const validEpoch = (ts: unknown): ts is number =>
  typeof ts === 'number' && Number.isFinite(ts) && ts > 0 && Number.isFinite(new Date(ts * 1000).getTime())

function vnParts(ts: number): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: '2-digit',
    second: '2-digit',
    timeZone: VN_TIME_ZONE,
    year: 'numeric'
  }).formatToParts(ts * 1000)

  return Object.fromEntries(parts.map(part => [part.type, part.value]))
}

/** "Lịch chạy: HH:MM[:SS] · dd/mm/yyyy" from `scheduled_until` (never created_at). */
export function runWhen(scheduledUntil: null | number | undefined): string {
  if (!validEpoch(scheduledUntil)) {
    return NO_RUN_TIME
  }

  const v = vnParts(scheduledUntil)

  return `${AURA_VI.runAt}: ${v.hour}:${v.minute}${v.second === '00' ? '' : `:${v.second}`} · ${v.day}/${v.month}/${v.year}`
}

const runKey = (task: KanbanTask) => (validEpoch(task.scheduled_until) ? task.scheduled_until : Infinity)

/** Nearest run first; cards without a run time last (display only — the dispatcher keeps its order). */
export function sortScheduled(tasks: readonly KanbanTask[]): KanbanTask[] {
  return [...tasks].sort(
    (a, b) => runKey(a) - runKey(b) || (b.created_at ?? 0) - (a.created_at ?? 0) || a.id.localeCompare(b.id)
  )
}

// ── "[Chờ thông tin]" lane ──────────────────────────────────────────────────

export const WAITING_INFO = 'waiting_info'

const WAITING_RE = /^\[Chờ thông tin\]\s*/i

/** Ready, unassigned and titled "[Chờ thông tin] …": parked for the founder's data, not broken. */
export const isWaitingInfo = (task: Pick<KanbanTask, 'assignee' | 'status' | 'title'>) =>
  task.status === 'ready' && !task.assignee && WAITING_RE.test(task.title || '')

export const stripWaitingTag = (title: string) => title.replace(WAITING_RE, '')

/** Scheduled sorted by run time; ready split into Ready + a virtual "Chờ thông tin" lane after it. */
export function auraColumns(columns: readonly KanbanColumn[]): KanbanColumn[] {
  return columns.flatMap(col => {
    if (col.name === 'scheduled') {
      return [{ ...col, tasks: sortScheduled(col.tasks) }]
    }

    if (col.name !== 'ready') {
      return [col]
    }

    return [
      { ...col, tasks: col.tasks.filter(task => !isWaitingInfo(task)) },
      { name: WAITING_INFO, tasks: col.tasks.filter(isWaitingInfo) }
    ]
  })
}

// ── card status / warning label ─────────────────────────────────────────────

export type AlertTone = '' | 'amber' | 'blue' | 'red'

export interface AuraAlert {
  tone: AlertTone
  text: string
  /** "dưới 1 phút" / "N phút" / "H giờ M phút"; '' when the start is unknown. */
  time: string
  /** Tooltip: the text, duration and the Vietnam-time start. */
  tip: string
  /** Epoch seconds the duration counts from, or null. */
  at: null | number
}

export const ALERT_HUE: Record<Exclude<AlertTone, ''>, string> = {
  amber: '#d97706',
  blue: '#2563eb',
  red: '#dc2626'
}

export function formatWait(seconds: null | number): string {
  if (seconds === null) {
    return ''
  }

  const { hours, minutes, underMinute } = AURA_VI.wait

  if (seconds < 60) {
    return underMinute
  }

  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)} ${minutes}`
  }

  return `${Math.floor(seconds / 3600)} ${hours} ${Math.floor((seconds % 3600) / 60)} ${minutes}`
}

/** "HH:MM:SS dd/mm/yyyy" in Vietnam time, as vi-VN prints it. */
export function vnStamp(ts: number): string {
  const v = vnParts(ts)

  return `${v.hour}:${v.minute}:${v.second} ${v.day}/${v.month}/${v.year}`
}

/** Fields the alert reads that the board payload carries (asdict(Task)). */
export type AlertTask = Pick<
  KanbanTask,
  | 'assignee'
  | 'block_kind'
  | 'claim_expires'
  | 'consecutive_failures'
  | 'current_run_started_at'
  | 'due_at'
  | 'last_failure_error'
  | 'last_heartbeat_at'
  | 'max_runtime_seconds'
  | 'status'
  | 'title'
>

const positive = (n: null | number | undefined): n is number => typeof n === 'number' && n > 0

/**
 * The old plugin's card label, rule for rule. `since` is when the task entered
 * its current status (phaseStart); a running task counts from the current
 * run's start. A missing timestamp omits the duration and never marks overdue.
 * Blue = waiting for approval/information, amber = waiting long / no new
 * signal, red = operation error, real blocker or evidence-based overdue.
 */
export function auraAlert(task: AlertTask, now: number, since: null | number, failed = false): AuraAlert {
  const run = task.status === 'running'
  const start = run ? (task.current_run_started_at ?? null) : since

  const label = (tone: AlertTone, text: string, at: null | number = start): AuraAlert => {
    const sec = positive(at) ? Math.max(0, Math.floor(now - at)) : null
    const time = formatWait(sec)
    const tip = text + (time && positive(at) ? ` · ${time} (từ ${vnStamp(at)} ${AURA_VI.wait.since})` : '')

    return { at: positive(at) ? at : null, text, time, tip, tone }
  }

  if (failed) {
    return label('red', A.failed, null)
  }

  if (task.status === 'done' || task.status === 'archived') {
    return label('', '', null)
  }

  if (task.status === 'review') {
    return label('blue', A.review)
  }

  if (isWaitingInfo(task) || (task.status === 'blocked' && task.block_kind === 'needs_input')) {
    return label('blue', A.waitingInfo)
  }

  if (task.status === 'blocked') {
    return label('red', A.blocked)
  }

  if (positive(task.due_at) && task.due_at < now) {
    return label('red', A.overdue, task.due_at)
  }

  if (run) {
    if (positive(start) && positive(task.max_runtime_seconds) && now > start + task.max_runtime_seconds) {
      return label('red', A.overRuntime, start + task.max_runtime_seconds)
    }

    if (
      positive(task.claim_expires) &&
      now > task.claim_expires + 120 &&
      !((task.last_heartbeat_at ?? 0) > task.claim_expires)
    ) {
      return label('red', A.leaseExpired, task.claim_expires)
    }

    const last = positive(start) ? Math.max(start, task.last_heartbeat_at ?? 0) : null

    if (last && now - last >= 600) {
      return label('amber', A.noSignal, last)
    }

    return label('', A.running)
  }

  if (task.status === 'ready' && (task.consecutive_failures ?? 0) > 0 && task.last_failure_error) {
    return label('red', A.retryAfterError)
  }

  if (task.status === 'ready') {
    return label(since && now - since >= 3600 ? 'amber' : '', A.readyWaiting)
  }

  if (task.status === 'todo') {
    return label(since && now - since >= 604800 ? 'amber' : '', A.todoWaiting)
  }

  return label('', '', null)
}

// ── when the task entered its current status ────────────────────────────────

/** Event kinds that put a task INTO each waiting status. */
export const PHASE_KINDS: Record<string, readonly string[]> = {
  blocked: ['blocked'],
  ready: ['promoted', 'unblocked', 'promoted_manual', 'reclaimed', 'changes_requested'],
  review: ['review_requested'],
  todo: ['dependency_wait']
}

export const hasPhase = (status: string) => status in PHASE_KINDS

function payloadStatus(payload: unknown): unknown {
  let value = payload

  if (typeof value === 'string' && value) {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }

  return value && typeof value === 'object' ? (value as Record<string, unknown>).status : undefined
}

/**
 * Start of the current status from the task's event log: the newest event that
 * moved it into this status. A task that never started and was never moved
 * counts from creation; anything else unknown is null (no duration, no alarm).
 */
export function phaseStart(
  task: Pick<KanbanTask, 'created_at' | 'started_at' | 'status'>,
  events: readonly KanbanEvent[]
): null | number {
  const kinds = PHASE_KINDS[task.status]

  if (!kinds) {
    return null
  }

  const entered = [...events]
    .reverse()
    .find(
      event => kinds.includes(event.kind) || (event.kind === 'status' && payloadStatus(event.payload) === task.status)
    )

  if (entered?.created_at) {
    return entered.created_at
  }

  const moved = events.some(event =>
    ['blocked', 'claimed', 'review_requested', 'scheduled', 'status'].includes(event.kind)
  )

  return !task.started_at && !moved ? (task.created_at ?? null) : null
}

// ── approval tickets (Telegram decisions) ───────────────────────────────────

export interface DecisionLink {
  id: string
  profile: string
  status: string
}

export interface DecisionRow {
  id: string
  title: string
  profile: string
  status: string
}

/** The approval ledger's rows keyed by the task id their title starts with ("[t_…] "); first row wins. */
export function decisionLinks(rows: readonly DecisionRow[] | null | undefined): Record<string, DecisionLink> {
  const links: Record<string, DecisionLink> = {}

  for (const row of rows ?? []) {
    const match = /^\[(t_[a-z0-9_-]+)\] /i.exec(row?.title ?? '')

    if (!match || links[match[1]] || !/^[a-f0-9]{32}$/i.test(row.id ?? '')) {
      continue
    }

    links[match[1]] = { id: row.id, profile: row.profile, status: row.status }
  }

  return links
}

export const DECISION_LABEL: Record<string, string> = {
  approved: AURA_VI.decision.approved,
  pending: AURA_VI.decision.pending,
  rejected: AURA_VI.decision.rejected,
  revision: AURA_VI.decision.revision
}

/** The ticket's status text for a card — only on the Aura board, only when the ticket's bot owns the card. */
export function decisionLabel(
  task: Pick<KanbanTask, 'assignee' | 'id'>,
  links: Record<string, DecisionLink>,
  board: string
): null | string {
  const link = isAuraBoard(board) ? links[task.id] : undefined

  return link && link.profile === task.assignee ? (DECISION_LABEL[link.status] ?? null) : null
}

// ── Fanpage post preview ────────────────────────────────────────────────────

export const POST_SEPARATOR = '\n---AURA-POST---\n'
const POST_PREFIX = 'Fanpage | '

export type BodyPart = { kind: 'markdown'; text: string } | { kind: 'post'; text: string }

/**
 * A default-board body as the old plugin rendered it: a body that starts with
 * "Fanpage | " is one post; with the separator, every part after the first
 * that starts with "Fanpage | " is a post and the rest stays markdown. Null =
 * nothing to preview (render the body as markdown).
 */
export function fanpageParts(body: null | string | undefined, board: string): BodyPart[] | null {
  const text = body ?? ''

  if (!isAuraBoard(board)) {
    return null
  }

  if (text.includes(POST_SEPARATOR)) {
    const parts = text
      .split(POST_SEPARATOR)
      .map<BodyPart>((part, i) =>
        i && part.startsWith(POST_PREFIX) ? { kind: 'post', text: part } : { kind: 'markdown', text: part }
      )

    return parts.some(part => part.kind === 'post') ? parts : null
  }

  return text.startsWith(POST_PREFIX) ? [{ kind: 'post', text }] : null
}

export interface FanpagePost {
  /** Page name, meta line, attachment id and sha256 — absent when the header doesn't parse. */
  name?: string
  meta?: string
  imageId?: string
  sha256?: string
  caption: string
}

const POST_RE = /^Fanpage \| ([^\n]+)\n([^\n]+)\nẢnh #([1-9]\d*) · ([a-f0-9]{64})\n\n([\s\S]+)$/

export function parseFanpagePost(body: string): FanpagePost {
  const match = POST_RE.exec(body.replace(/\r/g, ''))

  if (!match) {
    return { caption: body }
  }

  const [, name, meta, imageId, sha256, caption] = match

  return { caption, imageId, meta, name, sha256 }
}

/** Caption split into plain runs and hashtags (odd indices are hashtags). */
export const captionRuns = (caption: string) => caption.split(/(#[\p{L}\p{N}_]+)/gu)

export const MAX_POST_IMAGE_BYTES = 8_388_608

/** PNG/JPEG by magic byte, as the old preview accepted; '' = refuse. */
export function imageType(bytes: Uint8Array): '' | 'image/jpeg' | 'image/png' {
  return bytes[0] === 137 ? 'image/png' : bytes[0] === 255 ? 'image/jpeg' : ''
}

// SHA-256 for the image check where WebCrypto is unavailable (plain-http LAN origin).
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

export function sha256HexSync(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bitLength / 2 ** 32))
  view.setUint32(padded.length - 4, bitLength >>> 0)

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ])
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4)
    }

    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }

    let [a, b, c, d, e, f, g, hh] = h

    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      hh = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }

    h[0] += a
    h[1] += b
    h[2] += c
    h[3] += d
    h[4] += e
    h[5] += f
    h[6] += g
    h[7] += hh
  }

  return [...h].map(word => word.toString(16).padStart(8, '0')).join('')
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle

  if (subtle) {
    try {
      const digest = new Uint8Array(await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))

      return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('')
    } catch {
      // fall through to the portable digest
    }
  }

  return sha256HexSync(bytes)
}

/**
 * The image bytes the post may show: within size, the exact sha256 the body
 * names, PNG/JPEG. Throws otherwise (the preview then says it can't verify).
 */
export async function verifyPostImage(bytes: Uint8Array, sha256: string): Promise<'image/jpeg' | 'image/png'> {
  if (!bytes.length || bytes.length > MAX_POST_IMAGE_BYTES) {
    throw new Error('size')
  }

  if ((await sha256Hex(bytes)) !== sha256.toLowerCase()) {
    throw new Error('digest')
  }

  const type = imageType(bytes)

  if (!type) {
    throw new Error('type')
  }

  return type
}
