/**
 * AuraSoft reads the bundled Kanban plugin needs beyond its own JSON REST door
 * (exported through @hermes/plugin-sdk, the plugin fence):
 *
 * - the founder's approval ledger (`GET /api/aura/requests`) — read-only JSON,
 *   refused (403) unless the session is the founder's; callers treat any
 *   failure as "no tickets";
 * - a Kanban attachment's raw bytes (`GET /api/plugins/kanban/attachments/:id`)
 *   for the Fanpage post preview. The plugin REST door decodes text/JSON only,
 *   so the Webapp's authenticated fetch (same base path + credentials as every
 *   gateway route) returns the body as bytes. The Electron shell has no binary
 *   REST door, so there the read rejects and the preview says so.
 */

import { hermesApi } from '@/api/client'
import { browserBootstrap, browserFetchBlob } from '@/lib/browser-transport'

export function readAuraRequests<T>(): Promise<T> {
  return hermesApi<T>({ passive: true, path: '/api/aura/requests', timeoutMs: 9_000 })
}

export async function readKanbanAttachmentBytes(
  id: number | string,
  board: string,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const bootstrap = browserBootstrap()

  if (!bootstrap) {
    throw new Error('attachment bytes are only readable in the Webapp')
  }

  const path = `/api/plugins/kanban/attachments/${encodeURIComponent(String(id))}?board=${encodeURIComponent(board)}`
  const blob = await browserFetchBlob(bootstrap, { path, signal, timeoutMs: 30_000 })

  return new Uint8Array(await blob.arrayBuffer())
}
