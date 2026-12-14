import type { DownloadProgress } from '../shared/types'

/** Count the bytes the parser will see, leaving buffering to arrayBuffer() / blob(). */
export function withDownloadProgress(response: Response, report?: DownloadProgress): Response {
  if (!report || !response.body || typeof TransformStream === 'undefined') return response

  // Fetch already decoded gzip / Brotli. Content-Length counts encoded
  // bytes, and CORS may hide Content-Encoding even when it exposes length.
  const encoding = response.headers.get('Content-Encoding')
  const length = response.type !== 'cors' && (!encoding || encoding === 'identity')
    ? Number(response.headers.get('Content-Length')) || undefined : undefined
  let received = 0
  report(received, length)
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength
      report(received, length)
      controller.enqueue(chunk)
    },
  }))
  return new Response(body, { headers: response.headers })
}
