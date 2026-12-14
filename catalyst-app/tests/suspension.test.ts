import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { CAR_PRESETS } from '../src/shared/replay'
import { LapPath, toCarCentre } from '../src/renderer/replay/lapPath'
import { RoadModel } from '../src/renderer/replay/road'
import { Suspension, type RideSurface } from '../src/renderer/replay/suspension'
import { circuit } from './fixtures/replayCircuit'

const car = { preset: CAR_PRESETS['LOTUS EXIGE'], fit: null }
const at = 2400
const step = 1000 / 240
const deg = 180 / Math.PI

/** The car travels at 25 m/s. Express test surfaces relative to the car at 2.4 s. */
function drive(height: (left: number, ahead: number) => number, ax = 0, ay = 0) {
  const { track, frame, lap: raw } = circuit()
  raw.accelX.fill(ax)
  raw.accelY.fill(ay)
  const lap = new LapPath(raw, frame, 0)
  const road = new RoadModel(track, frame)
  road.setFlatHeights(new Float32Array(road.n))
  const p = toCarCentre(lap.pose(at), car)
  const world: RideSurface = { road, surface: (x, z) => height((x - p.x) * p.fz - (z - p.z) * p.fx, (x - p.x) * p.fx + (z - p.z) * p.fz) }
  const ride = new Suspension()
  ride.fit(car.preset)
  const q = new THREE.Quaternion()
  function sample(time: number) {
    const pose = toCarCentre(lap.pose(time), car)
    const y = ride.update(world, car, lap, time, pose, q)
    const roll = Math.asin(new THREE.Vector3(1, 0, 0).applyQuaternion(q).y) * deg
    const pitch = -Math.asin(new THREE.Vector3(0, 0, 1).applyQuaternion(q).y) * deg
    return { y, roll, pitch, travel: [0, 1, 2, 3].map(ride.lift) }
  }
  return { world, lap, ride, sample }
}

const kerb = (left: number, ahead: number) => left > 0.4 && left < 1.4 && ahead > 0.8 && ahead < 1.55 ? 0.065 : 0

test('the front wheel takes a short kerb before the rear, with little chassis lift and no prolonged bounce', () => {
  const { sample } = drive(kerb)
  const hits = Array.from({ length: 144 }, (_, i) => sample(at - 50 + i * step))
  const peak = (wheel: number) => Math.max(...hits.map(h => h.travel[wheel]))
  const first = (wheel: number) => hits.findIndex(h => h.travel[wheel] > 0.035)
  assert.ok(peak(0) > 0.045 && peak(2) > 0.045)
  assert.ok(peak(1) < 0.012 && peak(3) < 0.012)
  assert.ok(Math.abs((first(2) - first(0)) * step - 1000 * car.preset.wheelbaseM / 25) < 8)
  assert.ok(hits.every(h => Math.abs(h.y) < 0.015 && Math.abs(h.roll) < 1.1 && Math.abs(h.pitch) < 0.6))
  const settled = sample(at + 950)
  assert.ok(Math.abs(settled.y) < 0.0005 && Math.abs(settled.roll) < 0.02)
})

test('braking and cornering reserve travel at the loaded front wheel before the bump stop engages', () => {
  const loaded = drive(kerb, -8.5, 10)
  const flat = drive(kerb)
  const t = at + 10
  const lift = loaded.sample(t).travel[0]
  const { pitch, roll } = loaded.ride
  assert.ok(roll < 0 && pitch > 0)
  const combined = lift + pitch * (car.preset.wheelbaseM / 2) - roll * ((car.preset.widthM - 0.25) / 2)
  assert.ok(lift < flat.sample(t).travel[0])
  assert.ok(combined <= 0.066 && combined > 0.05)
  assert.ok(Math.abs(loaded.sample(at + 1000).roll) < 0.02)
})

test('riding sawtooth kerbing does not transmit each tooth to the body', () => {
  const { sample } = drive((x, z) => x > 0.1 && z > -1 && z < 7 && (z + 1) % 0.7 < 0.43 ? 0.065 : 0)
  const frame = Array.from({ length: 72 }, (_, i) => sample(at - 200 + i * 1000 / 60))
  assert.ok(frame.some(h => h.roll > 1 && h.y > 0.015), 'sustained banking reaches the body')
  for (let i = 1; i < frame.length; i++) {
    assert.ok(Math.abs(frame[i].roll - frame[i - 1].roll) < 0.4)
    assert.ok(Math.abs(frame[i].pitch - frame[i - 1].pitch) < 0.3)
    assert.ok(Math.abs(frame[i].y - frame[i - 1].y) < 0.008)
  }
})

test('follows a banked climb without lagging behind the road, and falls back through holes in the mesh', () => {
  const { sample, world } = drive((x, z) => 12 + 0.035 * x + 0.085 * z)
  const slope = sample(at)
  assert.ok(Math.abs(slope.y - 12) < 0.008)
  assert.ok(Math.abs(slope.roll - Math.atan(0.035) * deg) < 0.25)
  assert.ok(Math.abs(slope.pitch + Math.atan(0.085) * deg) < 0.25)
  assert.ok(slope.travel.every(t => Math.abs(t) < 0.008))
  world.surface = () => NaN
  assert.deepEqual(sample(at - 400).travel, [0, 0, 0, 0])
})

test('suspension follows lap time across pause, slow motion, frame rates, seeks and realignment', () => {
  const t = at + 12.375
  const { sample, lap, ride } = drive(kerb)
  const expected = sample(t)
  assert.deepEqual(sample(t), expected)
  for (const fps of [24, 60, 144]) {
    for (let n = Math.ceil(fps * 2.3); n > 0; n--) sample(t - n * 1000 / fps)
    assert.deepEqual(sample(t), expected)
  }
  sample(t + 500)
  assert.deepEqual(sample(t), expected)
  assert.ok(expected.travel[0] > 0.035)
  lap.setOffset(20, 20)
  assert.deepEqual(sample(t).travel, [0, 0, 0, 0])
  lap.setOffset(0, 0)
  assert.deepEqual(sample(t), expected)
  lap.place(lap.x.map(x => x + 5), lap.z)
  assert.deepEqual(sample(t).travel, [0, 0, 0, 0])
  lap.place(null, null)
  assert.deepEqual(sample(t), expected)
  ride.fit(car.preset, [{ x: -0.75, z: 1.15 }, { x: 0.75, z: 1.15 }, { x: 0.75, z: -1.15 }, { x: -0.75, z: -1.15 }].map(p => ({ ...p, radiusM: 0.3 })))
  assert.ok(sample(t).travel[1] > 0.035, 'a refitted model can have a different wheel order')
})
