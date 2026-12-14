import type { DownloadProgress } from '../shared/types'
import { withDownloadProgress } from './download'

// Only the binaries from the signed-in, shared model libraries go here.
// Use Cache Storage directly so even the first visit can save a large file.
const CACHE = 'catalyst-replay-models-v1'
interface ModelFile { path: string; version?: string; sizeBytes: number }
interface VersionedFile { url: string; size: number }

async function openCache(): Promise<Cache | undefined> {
  try { return await globalThis.caches?.open(CACHE) } catch { return undefined }
}

export class ModelCache {
  private files = new Map<string, VersionedFile>()

  constructor(private readonly server: string, private readonly fetchFile: (path: string) => Promise<Response>) {}

  /** Each fresh library listing authorizes just its current, versioned files. */
  setListing(prefix: string, files: ModelFile[]) {
    for (const path of this.files.keys()) if (path.startsWith(prefix)) this.files.delete(path)
    for (const { path, version, sizeBytes } of files) {
      if (version && sizeBytes > 0) this.files.set(path, { url: `${path}?v=${encodeURIComponent(version)}`, size: sizeBytes })
    }
    void this.prune(prefix).catch(() => { /* storage is optional */ })
  }

  clearListing() { this.files = new Map() }

  /** Use the same identity for in-flight reads, parsed models and disk. */
  key(path: string) { return this.files.get(path)?.url ?? path }

  private async prune(prefix: string) {
    const listing = this.files
    const cache = await openCache()
    if (!cache) return
    const keys = await cache.keys()
    if (listing !== this.files) return
    const current = new Set([...this.files.values()].map(file => this.server + file.url))
    await Promise.all(keys.filter(key => key.url.startsWith(this.server + prefix) && !current.has(key.url))
      .map(key => cache.delete(key)))
  }

  async read(path: string, report?: DownloadProgress): Promise<ArrayBuffer> {
    const file = this.files.get(path)
    if (!file) return withDownloadProgress(await this.fetchFile(path), report).arrayBuffer()

    report?.(0, file.size, 'checking')
    const cache = await openCache()
    // Two tabs opening a cold track should share one transfer. The second
    // reader checks disk after the first has committed this particular file.
    if (cache) {
      let entered = false
      try {
        const locks = globalThis.navigator?.locks
        if (locks) return await locks.request(CACHE + ':' + this.server + file.url, () => {
          entered = true
          return this.load(path, file, cache, report)
        })
      } catch (error) {
        if (entered) throw error // A request error, not a blocked lock API.
      }
    }
    return this.load(path, file, cache, report)
  }

  private async load(path: string, { url, size }: VersionedFile, cache?: Cache, report?: DownloadProgress) {
    const key = this.server + url
    if (cache) {
      try {
        const saved = await cache.match(key)
        if (saved) {
          const bytes = await saved.arrayBuffer()
          if (saved.status === 200 && bytes.byteLength === size) {
            report?.(size, size, 'cache')
            return bytes
          }
          await cache.delete(key)
        }
      } catch { /* A failed disk read can still use the regular request. */ }
    }

    report?.(0, size, 'network')
    const response = await this.fetchFile(url)
    const body = withDownloadProgress(response, report)
    // The NAS only marks the response immutable when ?v still matches.
    // A file replaced between the listing and GET must not poison this key.
    const policy = response.headers.get('Cache-Control') ?? ''
    const type = response.headers.get('Content-Type') ?? ''
    if (!cache || response.status !== 200 || response.headers.has('Content-Range') || response.redirected ||
        !/^(model\/gltf-binary|image\/(png|jpeg|webp)|application\/octet-stream)(;|$)/i.test(type) ||
        !/\bimmutable\b/i.test(policy) || /\bno-store\b/i.test(policy)) {
      return body.arrayBuffer()
    }

    // Buffer once as a Blob. Cache the decoded bytes without the original
    // wire encoding/length, and let the parser read them while storage writes.
    const blob = await body.blob()
    if (blob.size !== size || this.key(path) !== url) return blob.arrayBuffer()
    const [bytes] = await Promise.all([
      blob.arrayBuffer(),
      cache.put(key, new Response(blob)).catch(() => { /* quota or private browsing */ }),
    ])
    return bytes
  }
}
