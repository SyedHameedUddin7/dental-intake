/**
 * Calls a route handler the way Nitro would: through a real h3 app, over a
 * real Request, back as a real Response. Asserting on status codes means
 * asserting on what the browser would actually receive, including h3's own
 * translation of `createError` into a status and body.
 */
import { createApp, createRouter, toWebHandler, type EventHandler } from 'h3'

export type ApiResponse<T = unknown> = {
  status: number
  statusMessage: string
  body: T
}

/**
 * @param route  h3 route pattern, e.g. '/api/patients/:id'
 */
export async function callHandler<T = unknown>(
  handler: EventHandler,
  opts: {
    route?: string
    method?: 'get' | 'post' | 'put' | 'patch' | 'delete'
    path?: string
    body?: unknown
    /**
     * Multipart upload. `type` is sent as the part's Content-Type, which is
     * what the handlers validate — so a test can send a real-sized buffer
     * labelled as the wrong format and exercise the rejection path.
     */
    file?: { field: string; filename?: string; type?: string; data: Uint8Array }
    query?: Record<string, string>
  } = {},
): Promise<ApiResponse<T>> {
  const method = opts.method ?? 'get'
  const route = opts.route ?? '/t'
  const app = createApp({ debug: false })
  const router = createRouter()
  router.add(route, handler, method)
  app.use(router)

  const url = new URL(`http://test${opts.path ?? route}`)
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v)

  const init: RequestInit = { method: method.toUpperCase() }
  if (opts.file) {
    const form = new FormData()
    form.append(
      opts.file.field,
      new Blob([opts.file.data as BlobPart], { type: opts.file.type ?? 'application/octet-stream' }),
      opts.file.filename ?? 'upload.bin',
    )
    // No explicit content-type header: fetch sets the multipart boundary.
    init.body = form
  } else if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body)
    init.headers = { 'content-type': 'application/json' }
  }

  const res = await toWebHandler(app)(new Request(url, init))
  const text = await res.text()
  let body: unknown = text
  try { body = text ? JSON.parse(text) : null } catch { /* keep as text */ }

  return {
    status: res.status,
    // h3 puts the createError statusMessage in the JSON error body.
    statusMessage: (body as { statusMessage?: string; message?: string })?.statusMessage
      ?? (body as { message?: string })?.message
      ?? res.statusText,
    body: body as T,
  }
}
