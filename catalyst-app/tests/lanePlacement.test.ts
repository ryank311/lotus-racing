// Replay placement in local metres. Eastbound, so left is negative z.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Group, type Line } from 'three'
import { CAR_PRESETS, type ReplayLap, type ReplayTrack } from '../src/shared/replay'
import { TrackEdges, type RoadFit } from '../src/renderer/replay/align'
import { latAt, lonAt, makeFrame } from '../src/renderer/replay/geo'
import { placeLap } from '../src/renderer/replay/lanePlacement'
import { LapPath, toCarCentre } from '../src/renderer/replay/lapPath'
import { RoadModel } from '../src/renderer/replay/road'
import { TrackFrame } from '../src/renderer/replay/trackFrame'
import { NO_TRACK_DEBUG, TrackDebug } from '../src/renderer/replay/trackDebug'

const local = makeFrame({ south: 36.5, north: 36.51, west: -79.21, east: -79.2 })
const dist = Array.from({ length: 601 }, (_, i) => i)
const line = { dist, lat: dist.map(() => latAt(local, 0)), lon: dist.map(d => lonAt(local, d)) }
const road = new RoadModel({ line, totalDistM: 600, widthM: 10.64 } as ReplayTrack, local)
const off = { metres: 0, maxM: 0 }
const fit: RoadFit = { dx: 0, dz: 0, before: off, after: off, coverage: 1, applied: true }
const lotus = { preset: CAR_PRESETS['LOTUS EXIGE'], fit: null }

function straight(edgesAt: (d: number) => [number, number] = () => [-5, 5]): TrackFrame {
  const left: number[] = [], right: number[] = []
  for (const d of dist) {
    const [l, r] = edgesAt(d)
    left.push(d, l); right.push(d, r)
  }
  return new TrackFrame(road, new TrackEdges(left, right))
}

function path(lateral: (d: number) => number | null, z = (_d: number) => 0, changes: Partial<ReplayLap> = {}): LapPath {
  return new LapPath({
    sessionGuid: 's', lap: 1, label: 'L1', durationMs: 24000, dist, timeMs: dist.map(d => 40 * d),
    lon: line.lon, lat: dist.map(d => latAt(local, z(d))), lateral: dist.map(lateral),
    speedMps: dist.map(() => 25), accelX: dist.map(() => 0), accelY: dist.map(() => 0),
    headingDeg: dist.map(() => 90), altM: dist.map(() => null), car: null, ...changes,
  }, local, road.totalM)
}

function near(actual: number, expected: number, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`)
}

test('fixed width measures from centre and preserves GPS progress, local width follows a broad widening', () => {
  const frame = straight(d => d < 300 ? [-5, 5] : [-7, 7])
  const lap = path(() => 0.4)
  placeLap(lap, { ...fit, dx: 1.75 }, false, frame, road.widthM)
  assert.ok(lap.placed)
  for (const i of [0, 100, 299, 300, 301, 500, 600]) {
    near(lap.z[i], -1.064)
    near(lap.x[i], lap.gpsX[i] + 1.75)
    near(lap.fz[i], 0)
    near(lap.distAt(i * 40), i)
  }
  placeLap(lap, fit, true, frame)
  near(lap.z[100], -1)
  near(lap.z[500], -1.4)
  placeLap(lap, fit, true, frame, frame.stats.meanWidthM)
  near(lap.z[500], -frame.stats.meanWidthM / 10)
})

test('a one-sided junction and bad timestamps cannot put a step in position or heading', () => {
  const frame = straight(d => [-5, d >= 300 && d < 315 ? 9 : 5])
  assert.ok(frame.at(307).z > 1.9, 'a real change of midpoint, wider than the isolated-spike filter')
  const timeMs = dist.map(d => d * 40 + (d < 300 ? 0 : Math.max(0, 1500 - 40 * (d - 300))))
  const lap = path(() => 0.5, undefined, { timeMs })
  placeLap(lap, fit, true, frame, road.widthM)
  assert.deepEqual([...lap.t], timeMs)
  assert.ok(lap.z.every(z => Math.abs(z) < 0.9))
  assert.ok(lap.fz.every(fz => Math.abs(fz) < 0.05))
  assert.ok(lap.z.every((z, i) => !i || Math.abs(z - lap.z[i - 1]) < 0.05))
})

test('corrects the Turn 1 type of false overhang without clamping a genuine excursion', () => {
  const frame = straight(() => [-6.193, 6.193])
  const lap = path(() => 0.2235, d => d < 300 ? -5.715 : -12)
  const clearance = (d: number) => 6.193 + toCarCentre(lap.pose(d * 40), lotus).z - lotus.preset.widthM / 2
  near(clearance(150), -0.687)
  placeLap(lap, fit, true, frame, 10.64)
  assert.ok(clearance(150) > 1)
  near(lap.z[450], -12)
})

test('a wrong-side reading, null or bad lane data fades back to the aligned GPS without dragging the car across', () => {
  const frame = straight()
  const lap = path(d => d < 160 ? 0.14 : d < 350 ? null : d < 480 ? Infinity : 0.65, () => 2)
  placeLap(lap, { ...fit, dz: 0.4 }, true, frame, 10.64)
  for (const i of [50, 270, 400]) near(lap.z[i], 2.4)
  near(lap.z[580], 1.596)
  assert.ok(lap.z.every(z => z > 1.59))
})

test('corrections follow the driven line without time lag and move a suggested line by the same amount', () => {
  const frame = straight()
  const lap = path(d => 0.5 + (d - 300) / 2000)
  const shift = { ...fit, dx: 0.5, dz: 0.3 }
  placeLap(lap, shift, true, frame, 10)
  for (const d of [100, 300, 357, 500]) {
    const offset = (d - 300) / 200
    near(lap.z[d], offset)
    const [x, z] = lap.toLocal(latAt(local, 1.25), lonAt(local, d), undefined, d)
    near(x, d + 0.5)
    near(z, offset + 1.25)
    near(lap.toLocal(latAt(local, 1.25), lonAt(local, d))[1], z)
  }
  // A distant marker has no matching station. Only the global fit applies.
  near(lap.toLocal(latAt(local, 100), lonAt(local, 350))[1], 100 + shift.dz)
  const placed = lap.pose(12200)
  for (let i = 0; i < 3; i++) {
    placeLap(lap, shift, true, null)
    assert.equal(lap.placed, false)
    near(lap.z[300], 0.3)
    near(lap.fz[300], 0)
    placeLap(lap, shift, false, null)
    assert.deepEqual(lap.x, lap.gpsX)
    assert.deepEqual(lap.z, lap.gpsZ)
    placeLap(lap, shift, false, frame, 10)
    assert.deepEqual(lap.pose(12200), placed)
  }
})

test('unavailable lane, road or fit respects the GPS switch', () => {
  const frame = straight(), shift = { ...fit, dz: 1 }
  const missing = path(() => null)
  placeLap(missing, shift, true, frame)
  assert.equal(missing.placed, false)
  near(missing.z[100], 1)
  placeLap(missing, shift, false, frame)
  near(missing.z[100], 0)
  const lap = path(() => 0.55)
  placeLap(lap, shift, true, straight(() => [40, 50]))
  assert.equal(lap.placed, false)
  near(lap.z[100], 1)
  placeLap(lap, { ...shift, applied: false }, true, frame)
  assert.equal(lap.placed, false)
  near(lap.z[100], 0)
})

test('optimal lap joins with a GPS jump keep the lane and speed, including at the ends', () => {
  const lap = path(() => 0.35, d => d < 300 ? -3 : 3, { lap: 'optimal' })
  assert.ok(lap.fz[300] > 0.4)
  placeLap(lap, fit, true, straight(), 10)
  for (const i of [0, 1, 150, 299, 300, 301, 500, 599, 600]) {
    near(lap.z[i], -1.5)
    near(lap.fz[i], 0)
    near(lap.x[i], i, 0.05)
  }
})

test('a composite lap keeps a constant-radius left turn through a GPS splice', () => {
  // 25 m/s through a 100 m bend. Averaging positions directly would cut
  // more than three metres inside the corner with this smoothing window.
  const radius = 100
  const x = (d: number, r = radius) => r * Math.cos(d / radius)
  const z = (d: number, r = radius) => -r * Math.sin(d / radius)
  const edge = (r: number) => dist.flatMap(d => [x(d, r), z(d, r)])
  const arc = { dist, lat: dist.map(d => latAt(local, z(d))), lon: dist.map(d => lonAt(local, x(d))) }
  const road = new RoadModel({ line: arc, totalDistM: 600, widthM: 10 } as ReplayTrack, local)
  const frame = new TrackFrame(road, new TrackEdges(edge(95), edge(105)))
  const lap = path(() => 0.5, d => z(d) + (d < 300 ? -3 : 3), {
    lap: 'optimal', lon: arc.lon, accelY: dist.map(() => -(25 ** 2) / radius),
  })
  placeLap(lap, fit, true, frame, 10)
  assert.ok(lap.placed)
  for (const d of [100, 200, 299, 300, 301, 400, 500]) {
    near(lap.x[d], x(d), 0.05)
    near(lap.z[d], z(d), 0.05)
    near(lap.curv[d], 1 / radius, 0.0001)
  }
})

test('debug overlay and probe follow the mounted car and redraw on width changes', () => {
  const lap = path(() => 0.35)
  const frame = straight(), debug = new TrackDebug()
  const world = { road, group: new Group(), trackEdges: frame.edges }
  debug.setOptions({ ...NO_TRACK_DEBUG, path: true })
  for (const width of [10, 12]) {
    placeLap(lap, fit, true, frame, width)
    assert.equal(debug.sync(world, lap, null, lotus, lotus), true)
    assert.equal(debug.sync(world, lap, null, lotus, lotus), false)
    const line = debug.group.getObjectByName('car-path') as Line
    const pose = toCarCentre(lap.pose(12000), lotus)
    const pos = line.geometry.getAttribute('position')
    near(pos.getX(300), pose.x, 1e-4)
    near(pos.getZ(300), pose.z)
    const probe = debug.probe(world, lap, pose.x, pose.z, pose.dist, 0.865)
    near(probe.shift.dz, -0.15 * width)
    near(probe.model!.carEdgeM, 0.15 * width + 0.3 + 0.865 - 5)
  }
  debug.dispose()
})
