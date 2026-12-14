import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withDownloadProgress } from '../src/renderer/download'
import { download, DownloadGroup } from '../src/renderer/replay/downloads'
import type { DownloadProgress } from '../src/shared/types'

test('fetch reports decoded bytes even when gzip or Brotli Content-Length is smaller', async () => {
  for (const encoding of ['gzip', 'br']) {
    // Response.body already contains the decoded chunks in a browser.
    const response = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(1, 2))
        controller.enqueue(Uint8Array.of(3, 4, 5))
        controller.close()
      },
    }), { headers: { 'Content-Encoding': encoding, 'Content-Length': '3' } })
    const counts: number[] = []
    const bytes = await withDownloadProgress(response, (received, size) => {
      counts.push(received)
      assert.equal(size, undefined)
    }).arrayBuffer()
    assert.deepEqual(counts, [0, 2, 5])
    assert.deepEqual([...new Uint8Array(bytes)], [1, 2, 3, 4, 5])
  }
})

test('an uncompressed aerial image keeps its length, MIME type and bytes', async () => {
  const response = new Response('image', { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '5' } })
  assert.equal(withDownloadProgress(response), response)
  const counts: number[][] = []
  const blob = await withDownloadProgress(response, (n, size) => counts.push([n, size!])).blob()
  assert.equal(blob.type, 'image/jpeg')
  assert.equal(await blob.text(), 'image')
  assert.deepEqual(counts, [[0, 5], [5, 5]])
})

function pending(size?: number) {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  let report: DownloadProgress
  const file = download(callback => { report = callback; return promise }, size)
  return { file, report: report!, resolve, reject }
}

test('a layout counts each shared download once, weighted by bytes, even after a file finishes', async () => {
  const group = new DownloadGroup('Track')
  const base = pending(90), layout = pending(10)
  group.watch('base', base.file)
  group.watch('layout', layout.file)
  base.report(30)
  layout.report(10)
  layout.resolve()
  await layout.file.data
  assert.equal(group.watch('base', base.file), base.file.data)
  assert.deepEqual(group.sample(), { label: 'Track', received: 40, total: 100, secondsLeft: null, waiting: 0 })
  base.report(90)
  base.resolve()
  await base.file.data
  assert.equal(group.sample(), null, 'leave the download phase as soon as the files arrive')
})

test('cached files never show a download or count toward a changed layout’s progress', () => {
  const track = new DownloadGroup('Downloading track', 'track')
  const base = pending(90), layout = pending(10)
  base.report(0, 90, 'checking')
  track.watch('base', base.file)
  assert.equal(track.sample(), null)
  base.report(90, 90, 'cache')
  assert.equal(track.cachedAsset, 'track')
  assert.equal(track.sample(), null)
  track.watch('layout', layout.file)
  layout.report(5, 10, 'network')
  assert.equal(track.cachedAsset, undefined)
  assert.deepEqual(track.sample(), { label: 'Downloading track', received: 5, total: 10, secondsLeft: null, waiting: 0 })
  base.resolve()
  layout.resolve()
})

test('missing and stale sizes do not produce misleading percentages, failures and retries are isolated', async () => {
  const group = new DownloadGroup('Terrain')
  const first = pending()
  group.watch('grid', first.file)
  first.report(5)
  assert.equal(group.sample()?.total, null)
  first.report(10, 8)
  assert.equal(group.sample()?.total, null)
  const retry = pending(50)
  group.watch('grid', retry.file)
  retry.report(12)
  first.reject(new Error('network error'))
  await assert.rejects(first.file.data, /network error/)
  assert.equal(group.sample()?.received, 12)
  assert.equal(group.sample()?.total, 50)
  group.clear()
  retry.report(42)
  retry.resolve()
  await retry.file.data
  assert.equal(group.sample(), null)
})

test('time estimates relearn the rate after a fast layout finishes or the connection stalls', async t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const group = new DownloadGroup('Track')
  const base = pending(100), layout = pending(50)
  group.watch('base', base.file)
  group.watch('layout', layout.file)
  assert.equal(group.sample()?.secondsLeft, null)
  now = 1500
  layout.report(50)
  base.report(15)
  layout.resolve()
  await layout.file.data
  assert.equal(group.sample()?.secondsLeft, null)
  now = 3500
  base.report(35)
  assert.equal(group.sample()?.secondsLeft, 7)
  now = 8500
  assert.equal(group.sample()?.waiting, 5)
  assert.equal(group.sample()?.secondsLeft, null)
  base.report(40)
  assert.equal(group.sample()?.waiting, 0)
  assert.equal(group.sample()?.secondsLeft, null)
  now = 10500
  base.report(80)
  assert.equal(group.sample()?.secondsLeft, 1)
  base.resolve()
  await base.file.data
})
