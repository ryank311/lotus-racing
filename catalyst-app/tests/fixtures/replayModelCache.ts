// Run in the smoke test's isolated browser profile, using real Cache Storage.
import { ModelCache } from '../../src/renderer/modelCache'

function check(ok: unknown, message: string) {
  if (!ok) throw new Error(message)
}

export async function checkModelCache() {
  const tracks = '/api/track-models/', cars = '/api/car-models/'
  const base = tracks + 'example/base.glb', layout = tracks + 'example/full.glb', car = cars + 'car.glb'
  const calls: string[] = []
  const immutable = 'private, max-age=31536000, immutable'
  let policy = immutable, status = 200
  const fetchFile = async (url: string) => {
    calls.push(url)
    const bytes = Uint8Array.of(url.endsWith('v=2') ? 2 : 1)
    return new Response(bytes, { status, headers: { 'Cache-Control': policy, 'Content-Type': 'model/gltf-binary' } })
  }
  const visit = (version = '1') => {
    const library = new ModelCache(location.origin, fetchFile)
    library.setListing(tracks, [{ path: base, version: '1', sizeBytes: 1 }, { path: layout, version, sizeBytes: 1 }])
    library.setListing(cars, [{ path: car, version: '1', sizeBytes: 1 }])
    return library
  }

  const first = visit()
  await Promise.all([first.read(base), visit().read(base), first.read(car), first.read(layout)])
  check(calls.length === 3, 'Two readers downloaded the same base')
  calls.length = 0
  const next = visit()
  await Promise.all([next.read(base), next.read(car), next.read(layout)])
  check(!calls.length, 'A new visit fetched unchanged models')

  const changed = visit('2')
  const [data] = await Promise.all([changed.read(layout), changed.read(base), changed.read(car)])
  check(calls.length === 1 && calls[0] === layout + '?v=2' && new Uint8Array(data)[0] === 2, 'Wrong file replaced')
  check(!await caches.match(layout + '?v=1'), 'Obsolete layout retained')
  changed.clearListing()
  await changed.read(car)
  check(calls.at(-1) === car, 'Read persisted car without a current listing')

  // A response for a version that changed during the request is revalidated.
  policy = 'private, no-cache'
  const mismatch = visit('3')
  await mismatch.read(layout)
  check(!await caches.match(layout + '?v=3'), 'Stored an unconfirmed version')
  policy = immutable
  status = 206
  await mismatch.read(layout)
  check(!await caches.match(layout + '?v=3'), 'Stored a partial response')
  status = 200
  mismatch.setListing(tracks, [{ path: base, version: '1', sizeBytes: 2 }])
  await mismatch.read(base)
  check(calls.at(-1) === base + '?v=1', 'Accepted cached data with the wrong length')
  check(!await caches.match(base + '?v=1'), 'Kept a file that failed the length check')

  // Private browsing and full disks must leave ordinary playback available.
  const unavailable = visit()
  const open = CacheStorage.prototype.open, put = Cache.prototype.put
  try {
    Cache.prototype.put = async () => { throw new DOMException('Full', 'QuotaExceededError') }
    check((await unavailable.read(layout)).byteLength === 1, 'Quota blocked playback')
    CacheStorage.prototype.open = async () => { throw new DOMException('Blocked', 'SecurityError') }
    check((await unavailable.read(base)).byteLength === 1 && calls.at(-1) === base + '?v=1', 'Storage access blocked playback')
  } finally {
    Cache.prototype.put = put
    CacheStorage.prototype.open = open
  }
}
