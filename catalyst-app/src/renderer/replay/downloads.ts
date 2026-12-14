import type { DownloadProgress, DownloadSource } from '../../shared/types'

interface FileProgress {
  received: number
  length?: number
  source: DownloadSource
  lastByteAt: number
  done: boolean
}

export interface Download<T> {
  data: Promise<T>
  progress: FileProgress
}

/** The download and its counter are shared by the early fetch and the scene builder. */
export function download<T>(read: (report: DownloadProgress) => Promise<T>, length?: number): Download<T> {
  const progress: FileProgress = { received: 0, length, source: 'network', lastByteAt: performance.now(), done: false }
  const data = read((received, size, source = 'network') => {
    if (source !== progress.source || received > progress.received) progress.lastByteAt = performance.now()
    progress.source = source
    progress.received = received
    progress.length = size ?? progress.length
  }).finally(() => { progress.done = true })
  return { data, progress }
}

export interface DownloadStatus {
  label: string
  received: number
  total: number | null
  secondsLeft: number | null
  waiting: number
}

/** A single job, e.g. just the chosen layout, shared base and footprint.
 * Keep counters only, so a finished job never retains the model buffers. */
export class DownloadGroup {
  private files = new Map<string, FileProgress>()
  private samples: { time: number; bytes: number; active: number }[] = []

  constructor(readonly label: string, private readonly asset?: string) {}

  get cachedAsset() {
    return this.files.size && [...this.files.values()].every(f => f.source === 'cache') ? this.asset : undefined
  }

  clear() {
    this.files.clear()
    this.samples = []
  }

  watch<T>(key: string, file: Download<T>): Promise<T> {
    if (this.files.get(key) !== file.progress) this.samples = []
    this.files.set(key, file.progress)
    return file.data
  }

  /** Sample a few times a second while the loader is visible, never per packet. */
  sample(now = performance.now()): DownloadStatus | null {
    let received = 0, length = 0, lastByteAt = 0, active = 0
    let known = true
    for (const file of this.files.values()) {
      // Wait for lookups to settle so a local base doesn't count toward the
      // percentage or inflate the estimated speed of a new layout.
      if (file.source === 'checking') return null
      if (file.source === 'cache') continue
      received += file.received
      lastByteAt = Math.max(lastByteAt, file.lastByteAt)
      if (file.done) length += file.received
      else {
        active++
        if (file.length && file.length >= file.received) length += file.length
        else known = false
      }
    }
    if (!active) return null
    const total = known ? length : null
    const idle = Math.floor((now - lastByteAt) / 1000)
    // A fast cached layout finishing can make the big base file look much
    // faster than it is. Relearn the rate when the set of transfers changes.
    if (this.samples[0]?.active !== active || idle >= 4) this.samples = []
    while (this.samples.length && now - this.samples[0].time > 3000) this.samples.shift()
    const first = this.samples[0]
    if (idle < 4 && (!first || now - this.samples[this.samples.length - 1].time >= 200)) this.samples.push({ time: now, bytes: received, active })
    const secondsLeft = total && !idle && first && now - first.time >= 1500 && received > first.bytes
      ? Math.ceil((total - received) * (now - first.time) / (received - first.bytes) / 1000) : null
    return { label: this.label, received, total, secondsLeft, waiting: idle >= 4 ? idle : 0 }
  }
}
