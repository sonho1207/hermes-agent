/**
 * AuraSoft: read a card's content attachments in place — images, HTML (email/landing),
 * plain text (captions) and PDF render inside the task, no download needed.
 *
 * Bytes come from the authenticated Webapp fetch (`readKanbanAttachmentBytes`). HTML is shown in
 * an iframe with an EMPTY sandbox (no scripts, forms, popups or same-origin access), so a stored
 * email or landing page can never act on the Webapp. Other types keep the sidebar download.
 */
import { Dialog, DialogContent, DialogTitle, readKanbanAttachmentBytes } from '@hermes/plugin-sdk'
import { useEffect, useState } from 'react'

import { AURA_VI } from './i18n'
import type { KanbanAttachment } from './types'
import { Section } from './ui'

const P = AURA_VI.preview

export type PreviewKind = 'html' | 'image' | 'pdf' | 'text'

const KIND_BY_EXT: Record<string, PreviewKind> = {
  csv: 'text',
  gif: 'image',
  htm: 'html',
  html: 'html',
  jpeg: 'image',
  jpg: 'image',
  json: 'text',
  md: 'text',
  pdf: 'pdf',
  png: 'image',
  svg: 'image',
  txt: 'text',
  webp: 'image'
}

const MIME: Record<string, string> = {
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  pdf: 'application/pdf',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp'
}

/** Open automatically up to this many previews, and only files up to this size. */
export const AUTO_OPEN = 6
export const AUTO_OPEN_BYTES = 8 * 1024 * 1024

const ext = (name: string) => (name.split('.').pop() ?? '').toLowerCase()

export function previewKind(name: string): null | PreviewKind {
  return KIND_BY_EXT[ext(name)] ?? null
}

/** Attachments that can be read in place, in display order: images, HTML, text, PDF. */
export function previewable(attachments: readonly KanbanAttachment[]): KanbanAttachment[] {
  const order: PreviewKind[] = ['image', 'html', 'text', 'pdf']

  return attachments
    .filter(a => previewKind(a.filename))
    .sort((a, b) => order.indexOf(previewKind(a.filename)!) - order.indexOf(previewKind(b.filename)!))
}

type Loaded = { kind: 'error' } | { kind: 'text'; text: string } | { kind: 'url'; url: string }

function useAttachmentContent(attachment: KanbanAttachment, board: string, enabled: boolean): Loaded | null {
  const [state, setState] = useState<Loaded | null>(null)
  const kind = previewKind(attachment.filename)

  useEffect(() => {
    if (!enabled) {
      return
    }

    const abort = new AbortController()
    let url = ''
    let live = true

    setState(null)
    readKanbanAttachmentBytes(attachment.id, board, abort.signal)
      .then(bytes => {
        if (!live) {
          return
        }

        if (kind === 'html' || kind === 'text') {
          setState({ kind: 'text', text: new TextDecoder('utf-8').decode(bytes) })

          return
        }

        url = URL.createObjectURL(
          new Blob([bytes as Uint8Array<ArrayBuffer>], { type: MIME[ext(attachment.filename)] ?? '' })
        )
        setState({ kind: 'url', url })
      })
      .catch(() => live && setState({ kind: 'error' }))

    return () => {
      live = false
      abort.abort()

      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [attachment.id, attachment.filename, board, enabled, kind])

  return state
}

const TOOL_BUTTON =
  'rounded px-2 py-0.5 text-[0.6875rem] text-(--ui-text-secondary) hover:bg-(--chrome-action-hover) hover:text-foreground aria-pressed:bg-(--ui-bg-quinary) aria-pressed:text-foreground'

function HtmlFrame({ html, title }: { html: string; title: string }) {
  const [mobile, setMobile] = useState(false)
  const [big, setBig] = useState(false)

  const frame = (height: string) => (
    <iframe
      className="block border-0 bg-white"
      data-preview-frame="html"
      referrerPolicy="no-referrer"
      sandbox=""
      srcDoc={html}
      style={{ height, maxWidth: '100%', width: mobile ? 390 : '100%' }}
      title={title}
    />
  )

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1">
        <button aria-pressed={!mobile} className={TOOL_BUTTON} onClick={() => setMobile(false)} type="button">
          {P.desktop}
        </button>
        <button aria-pressed={mobile} className={TOOL_BUTTON} onClick={() => setMobile(true)} type="button">
          {P.mobile}
        </button>
        <button className={`${TOOL_BUTTON} ml-auto`} onClick={() => setBig(true)} type="button">
          {P.enlarge}
        </button>
      </div>
      <div className="flex justify-center overflow-hidden rounded-md border border-(--ui-stroke-tertiary) bg-white">
        {frame('36rem')}
      </div>
      <Dialog onOpenChange={setBig} open={big}>
        <DialogContent
          aria-describedby={undefined}
          bodyClassName="flex flex-col gap-1.5 p-1.5"
          className="w-[min(72rem,95vw)] max-w-[95vw]"
          showCloseButton={false}
        >
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <div className="flex items-center gap-1">
            <button aria-pressed={!mobile} className={TOOL_BUTTON} onClick={() => setMobile(false)} type="button">
              {P.desktop}
            </button>
            <button aria-pressed={mobile} className={TOOL_BUTTON} onClick={() => setMobile(true)} type="button">
              {P.mobile}
            </button>
            <button className={`${TOOL_BUTTON} ml-auto`} onClick={() => setBig(false)} type="button">
              {P.close}
            </button>
          </div>
          <div className="flex justify-center bg-white">{frame('82vh')}</div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ImageView({ title, url }: { title: string; url: string }) {
  const [big, setBig] = useState(false)

  return (
    <>
      <img
        alt={title}
        className="block h-auto max-h-[40rem] w-full cursor-zoom-in rounded-md border border-(--ui-stroke-tertiary) object-contain"
        data-preview-image
        onClick={() => setBig(true)}
        src={url}
        title={P.enlarge}
      />
      <Dialog onOpenChange={setBig} open={big}>
        <DialogContent
          aria-describedby={undefined}
          bodyClassName="flex flex-col items-end gap-1.5 p-1.5"
          className="w-auto max-w-[95vw]"
          showCloseButton={false}
        >
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <button className={TOOL_BUTTON} onClick={() => setBig(false)} type="button">
            {P.close}
          </button>
          <img alt={title} className="max-h-[82vh] max-w-[91vw] object-contain" onClick={() => setBig(false)} src={url} />
        </DialogContent>
      </Dialog>
    </>
  )
}

function PreviewItem({
  attachment,
  board,
  defaultOpen
}: {
  attachment: KanbanAttachment
  board: string
  defaultOpen: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const kind = previewKind(attachment.filename)!
  const content = useAttachmentContent(attachment, board, open)
  const name = attachment.filename

  let body = null

  if (open) {
    if (!content) {
      body = <p className="text-[0.75rem] text-(--ui-text-tertiary)">{P.loading}</p>
    } else if (content.kind === 'error') {
      body = (
        <p className="text-[0.75rem] text-destructive" role="alert">
          {P.failed}
        </p>
      )
    } else if (content.kind === 'text') {
      body =
        kind === 'html' ? (
          <HtmlFrame html={content.text} title={name} />
        ) : (
          <pre
            className="max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-md border border-(--ui-stroke-tertiary) bg-(--ui-bg-quinary) p-2.5 font-sans text-[0.8125rem] leading-relaxed text-foreground"
            data-preview-text
          >
            {content.text}
          </pre>
        )
    } else if (kind === 'pdf') {
      body = (
        <iframe
          className="block h-[36rem] w-full rounded-md border border-(--ui-stroke-tertiary)"
          data-preview-frame="pdf"
          src={content.url}
          title={name}
        />
      )
    } else {
      body = <ImageView title={name} url={content.url} />
    }
  }

  return (
    <li className="flex flex-col gap-1.5" data-preview-item={kind}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[0.75rem] text-(--ui-text-secondary)" title={name}>
          {name}
        </span>
        <button className={TOOL_BUTTON} onClick={() => setOpen(v => !v)} type="button">
          {open ? P.hide : P.show}
        </button>
      </div>
      {body}
    </li>
  )
}

/** The "Xem nội dung" section of a card: every readable attachment, opened in place. */
export function AttachmentPreviews({ attachments, board }: { attachments: readonly KanbanAttachment[]; board: string }) {
  const items = previewable(attachments)

  if (items.length === 0) {
    return null
  }

  return (
    <Section label={`${P.title} (${items.length})`}>
      <ul className="flex flex-col gap-4" data-attachment-previews>
        {items.map((attachment, i) => (
          <PreviewItem
            attachment={attachment}
            board={board}
            defaultOpen={i < AUTO_OPEN && (attachment.size ?? 0) <= AUTO_OPEN_BYTES}
            key={attachment.id}
          />
        ))}
      </ul>
    </Section>
  )
}
