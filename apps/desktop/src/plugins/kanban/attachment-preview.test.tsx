import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { AttachmentPreviews, AUTO_OPEN, previewable, previewKind } from './attachment-preview'
import type { KanbanAttachment } from './types'

const BYTES: Record<string, string> = {
  1: '\u0089PNG fake',
  2: '<html><body><h1>Ưu đãi 30 ngày</h1><script>parent.hacked = true</script></body></html>',
  3: 'Chào anh,\nCaption bài Fanpage.'
}

const read = vi.fn(async (id: number | string) => {
  const text = BYTES[String(id)]

  if (text === undefined) {
    throw new Error('404')
  }

  return new TextEncoder().encode(text)
})

vi.mock('@hermes/plugin-sdk', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readKanbanAttachmentBytes: (id: number | string, _board: string, _signal?: AbortSignal) => read(id)
}))

beforeAll(() => {
  // jsdom has no object URLs.
  Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: () => undefined })
})

afterEach(() => {
  cleanup()
  read.mockClear()
})

const att = (id: number, filename: string, size = 100): KanbanAttachment => ({ filename, id, size })

describe('previewKind / previewable', () => {
  it('classifies content files and keeps others download-only', () => {
    expect(previewKind('HD02.html')).toBe('html')
    expect(previewKind('D04.PNG')).toBe('image')
    expect(previewKind('caption.txt')).toBe('text')
    expect(previewKind('brief.pdf')).toBe('pdf')
    expect(previewKind('tracking.xlsx')).toBeNull()
  })

  it('orders images, then HTML, text and PDF', () => {
    const list = [att(5, 'a.pdf'), att(3, 'c.txt'), att(9, 'x.xlsx'), att(2, 'e.html'), att(1, 'p.png')]
    expect(previewable(list).map(a => a.filename)).toEqual(['p.png', 'e.html', 'c.txt', 'a.pdf'])
  })
})

describe('AttachmentPreviews', () => {
  it('renders image, sandboxed HTML and text in place', async () => {
    const { container } = render(
      <AttachmentPreviews
        attachments={[att(3, 'caption.txt'), att(2, 'HD02.html'), att(1, 'HD02-Desktop.png'), att(4, 'list.xlsx')]}
        board="default"
      />
    )

    await waitFor(() => expect(container.querySelector('[data-preview-image]')).not.toBeNull())
    const frame = container.querySelector('iframe[data-preview-frame=html]')!
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.getAttribute('srcdoc')).toContain('Ưu đãi 30 ngày')
    await waitFor(() => expect(screen.getByText(/Caption bài Fanpage/)).toBeTruthy())
    // xlsx is not previewable: only three items, and its bytes are never read.
    expect(container.querySelectorAll('[data-preview-item]')).toHaveLength(3)
    expect(read).not.toHaveBeenCalledWith(4)
    expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined()
  })

  it('switches the HTML frame to phone width', async () => {
    const { container } = render(<AttachmentPreviews attachments={[att(2, 'HD02.html')]} board="default" />)
    await waitFor(() => expect(container.querySelector('iframe[data-preview-frame=html]')).not.toBeNull())
    fireEvent.click(screen.getAllByText('Điện thoại')[0])
    expect((container.querySelector('iframe[data-preview-frame=html]') as HTMLIFrameElement).style.width).toBe('390px')
  })

  it('opens only the first few automatically and loads the rest on demand', async () => {
    const many = Array.from({ length: AUTO_OPEN + 2 }, (_, i) => att(100 + i, `n${i}.txt`))
    render(<AttachmentPreviews attachments={many} board="default" />)
    await waitFor(() => expect(read).toHaveBeenCalledTimes(AUTO_OPEN))
    fireEvent.click(screen.getAllByText('Xem')[0])
    await waitFor(() => expect(read).toHaveBeenCalledTimes(AUTO_OPEN + 1))
  })

  it('shows a readable error when a file cannot be opened', async () => {
    render(<AttachmentPreviews attachments={[att(404, 'missing.png')]} board="default" />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Không mở được/))
  })

  it('renders nothing when no attachment is previewable', () => {
    const { container } = render(<AttachmentPreviews attachments={[att(4, 'list.xlsx')]} board="default" />)
    expect(container.innerHTML).toBe('')
  })
})
