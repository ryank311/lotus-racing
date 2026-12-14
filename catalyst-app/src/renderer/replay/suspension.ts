// Vertical dynamics only. The measured lap still owns position, speed and
// heading. Four wheel masses support one chassis with heave, roll and pitch.
// Everything is measured relative to static ride height, in metres and seconds.
import * as THREE from 'three'
import type { AxleSuspension, CarDynamics, CarPreset } from '../../shared/replay'
import { toCarCentre, type LapPath, type LapPose, type PathCar } from './lapPath'
import type { RoadModel, SurfacePoint } from './road'

export interface WheelContact { x: number; z: number; radiusM: number }
export interface RideSurface {
  road: RoadModel
  /** Track model or generated kerbs near the reference height. NaN in gaps. */
  surface?: (x: number, z: number, refY: number) => number
}

const HZ = 240
const DT = 1 / HZ
const WARM_TICKS = 2 * HZ
const MASS_RATIO = 7 // sprung corner mass / wheel assembly mass
const TYRE_W = 2 * Math.PI * 13
const TYRE_K = TYRE_W ** 2
const TYRE_C = 2 * 0.28 * TYRE_W
const G = 9.80665
const PRELOAD = G * (1 + MASS_RATIO)
const HEAD_RESPONSE = 1 - Math.exp(-DT / 0.075)
const MAX_SQUASH_M = 0.016
const { clamp, lerp, DEG2RAD } = THREE.MathUtils

/** Lean due to load transfer. Keep it separate from the road's attitude
 * so the body can pivot about its roll centre while the tyres stay put. */
class Lean {
  angle = 0
  prev = 0
  rate = 0

  reset(target: number) {
    this.rate = 0
    this.prev = this.angle = target
  }

  step(target: number, k: number, c: number) {
    this.prev = this.angle
    this.rate += (k * (target - this.angle) - c * this.rate) * DT
    this.angle += this.rate * DT
  }
}

class Corner implements WheelContact {
  x = 0
  z = 0
  radiusM = 0.31
  dx = 0 // lever arms about the centre of the four contact patches
  dz = 0
  road = 0
  lastRoad = 0
  y = 0 // hub height minus its static tyre radius
  prevY = 0
  velocity = 0
  stroke = 0
  limit = 0
  private k = 0
  private compression = 0
  private fastCompression = 0
  private rebound = 0
  private bumpStart = 0
  private droopStart = 0

  tune(axle: AxleSuspension | undefined, k: number, c: number) {
    const omega = axle ? 2 * Math.PI * axle.rideHz : 0
    this.k = axle ? omega ** 2 : k
    this.compression = axle ? 2 * omega * axle.compression : c
    this.fastCompression = axle ? 2 * omega * axle.fastCompression : 0.14 * c
    this.rebound = axle ? 2 * omega * axle.rebound : c
    const arch = clamp(0.21 * this.radiusM, 0.05, 0.075)
    this.limit = Math.min(arch, axle?.travelM ?? arch)
    this.bumpStart = axle ? 0.55 * this.limit : 0.032
    this.droopStart = axle ? 0.8 * this.limit : 0.05
  }

  load(stroke: number, rate: number, transfer: number) {
    // Three-way damping uses hub speed relative to the body.
    // Continue from the low-speed force at the compression knee
    // so a fast kerb strike can move the wheel without a force step.
    const slow = clamp(rate, -0.24, 0.14)
    const damper = rate > 0
      ? this.compression * slow + this.fastCompression * (rate - slow)
      : this.rebound * (0.14 * rate + 0.86 * slow)
    // A loaded wheel reaches its progressive stop earlier in a turn.
    const total = stroke + transfer
    const bump = Math.min(25, 15000 * Math.max(0, total - this.bumpStart) ** 2)
    const droop = Math.max(-0.12, 4 * Math.min(0, total + this.droopStart))
    return this.k * (stroke + droop) + damper + bump
  }
}

export class Suspension {
  /** Body angles about its roll and pitch axes, positive left up / nose down. */
  roll = 0
  pitch = 0
  readonly headCorrection = new THREE.Quaternion()
  private headEuler = new THREE.Euler()
  private headBank = 0
  private headGrade = 0
  private lastHeadBank = 0
  private lastHeadGrade = 0
  private lean = new Lean()
  private dive = new Lean()
  private dynamics?: CarDynamics
  private wheels = [new Corner(), new Corner(), new Corner(), new Corner()]
  private cx = 0
  private cz = 0
  private inertiaX = 0
  private inertiaZ = 0
  private k = 0
  private c = 0
  private angularDamping = 0
  private y = 0
  private bank = 0 // rise per metre to the left
  private grade = 0 // rise per metre forward
  private vy = 0
  private bankRate = 0
  private gradeRate = 0
  private prevY = 0
  private prevBank = 0
  private prevGrade = 0

  private lap?: LapPath
  private world?: RideSurface
  private revision = -1
  private offsetX = 0
  private offsetZ = 0
  private tick = 0
  private pose = {} as LapPose
  private point = {} as SurfacePoint
  private forward = new THREE.Vector3()
  private left = new THREE.Vector3()
  private up = new THREE.Vector3()
  private basis = new THREE.Matrix4()

  constructor() { this.fit(null) }

  reset() {
    this.lap = undefined
    this.world = undefined
  }

  /** A refit can move the wheel centres, change tyre scale or even swap ends. */
  fit(preset: CarPreset | null, contacts?: readonly WheelContact[], animate = true) {
    this.reset()
    this.dynamics = animate ? preset?.dynamics : undefined
    const halfTrack = ((preset?.widthM ?? 1.75) - 0.25) / 2
    const halfBase = (preset?.wheelbaseM ?? 2.4) / 2
    const omega = 2 * Math.PI * (preset?.dynamics.rideHz ?? 1.8)
    this.k = omega * omega
    this.c = 2 * omega * (preset?.dynamics.damping ?? 0.65)
    this.angularDamping = omega * 2 / 3
    this.cx = this.cz = this.inertiaX = this.inertiaZ = 0
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i], at = contacts?.[i]
      w.x = at?.x ?? (i % 2 === 0 ? halfTrack : -halfTrack)
      w.z = at?.z ?? (i < 2 ? halfBase : -halfBase)
      w.radiusM = at?.radiusM ?? 0.31
      this.cx += w.x / 4
      this.cz += w.z / 4
    }
    for (const w of this.wheels) {
      w.dx = w.x - this.cx
      w.dz = w.z - this.cz
      // The model's fitted wheel positions determine the axle, even
      // when a refit turns the original mesh around.
      const axles = preset?.dynamics.axles
      w.tune(w.dz > 0 ? axles?.front : axles?.rear, this.k, this.c)
      this.inertiaX += w.dz ** 2
      this.inertiaZ += w.dx ** 2
    }
    this.inertiaX = Math.max(1, this.inertiaX)
    this.inertiaZ = Math.max(0.5, this.inertiaZ)
  }

  /** Travel of a wheel relative to the chassis, positive in compression. */
  readonly lift = (index: number) => this.wheels[index].stroke

  /** Step on a fixed lap-time grid. Interpolate the last two samples even
   * while paused. Reconstruct only a short history after a seek or refit. */
  update(world: RideSurface, car: PathCar, lap: LapPath, timeMs: number, pose: LapPose, orientation: THREE.Quaternion): number {
    const q = Math.max(0, timeMs) * HZ / 1000, next = Math.floor(q) + 1
    if (this.lap !== lap || this.world !== world || this.revision !== lap.placementRevision ||
        this.offsetX !== lap.offsetX || this.offsetZ !== lap.offsetZ || next < this.tick || next - this.tick > WARM_TICKS) {
      this.lap = lap
      this.world = world
      this.revision = lap.placementRevision
      this.offsetX = lap.offsetX
      this.offsetZ = lap.offsetZ
      this.tick = Math.max(0, next - 1 - WARM_TICKS)
      this.start(world, car, lap)
    }
    while (this.tick < next) {
      this.tick++
      this.advance(world, car, lap)
    }
    const f = q - (next - 1)
    this.roll = lerp(this.lean.prev, this.lean.angle, f)
    this.pitch = lerp(this.dive.prev, this.dive.angle, f)
    const y = lerp(this.prevY, this.y, f)
    const bank = lerp(this.prevBank, this.bank, f), grade = lerp(this.prevGrade, this.grade, f)
    for (const w of this.wheels) {
      const body = y + bank * w.dx + grade * w.dz
      const transfer = this.pitch * w.dz - this.roll * w.dx
      w.stroke = clamp(lerp(w.prevY, w.y, f) - body + transfer, -w.limit, w.limit) - transfer
    }
    // A driver's gaze filters short vibrations, while a fixed dashcam
    // feels the full movement. The eye point stays with the seat.
    const headGrade = lerp(this.lastHeadGrade, this.headGrade, f)
    const headBank = lerp(this.lastHeadBank, this.headBank, f)
    this.headCorrection.setFromEuler(this.headEuler.set(0.8 * (grade - headGrade), 0, 0.8 * (headBank - bank)))
    this.forward.set(pose.fx, grade, pose.fz).normalize()
    this.left.set(pose.fz, bank, -pose.fx)
    this.up.crossVectors(this.forward, this.left).normalize()
    this.left.crossVectors(this.up, this.forward).normalize()
    orientation.setFromRotationMatrix(this.basis.makeBasis(this.left, this.up, this.forward))
    return y - this.cx * bank - this.cz * grade
  }

  private sample(world: RideSurface, car: PathCar, lap: LapPath, tick: number) {
    const p = toCarCentre(lap.pose(tick * 1000 / HZ, this.pose), car)
    const { road, surface } = world
    const hint = road.nearestFrom(p.x, p.z, road.stationAt(p.dist), 12)
    for (const w of this.wheels) {
      const x = p.x + p.fx * w.z + p.fz * w.x, z = p.z + p.fz * w.z - p.fx * w.x
      const ref = road.surface(x, z, road.nearestFrom(x, z, hint, 5), this.point).h
      w.lastRoad = w.road
      w.road = ref
      if (!surface) continue
      const mid = surface(x, z, ref)
      if (Number.isFinite(mid)) w.road = mid
      // A round tyre bridges a narrow groove. Use the highest support under
      // its tread, allowing for the circular profile and rounded shoulders.
      const a = 0.33 * w.radiusM, b = 0.22 * w.radiusM
      for (let sign = -1; sign <= 1; sign += 2) {
        const end = surface(x + sign * a * p.fx, z + sign * a * p.fz, ref) - 0.056 * w.radiusM
        const edge = surface(x + sign * b * p.fz, z - sign * b * p.fx, ref) - 0.005
        if (end > w.road) w.road = end
        if (edge > w.road) w.road = edge
      }
    }
  }

  private weightTransfer(initial: boolean) {
    const spec = this.dynamics
    // Garmin's lateral acceleration is positive in a right turn.
    const ahead = clamp(this.pose.accelX / G, -2.5, 2.5)
    const left = clamp(-this.pose.accelY / G, -2.5, 2.5)
    const roll = spec ? spec.rollDegPerG * left * DEG2RAD : 0
    const pitch = spec ? -(ahead < 0 ? spec.diveDegPerG : spec.squatDegPerG) * ahead * DEG2RAD : 0
    if (initial) {
      this.lean.reset(roll)
      this.dive.reset(pitch)
    } else {
      this.lean.step(roll, this.k, this.c)
      this.dive.step(pitch, this.k, this.c)
    }
  }

  private start(world: RideSurface, car: PathCar, lap: LapPath) {
    // Start on the local plane, already climbing at the road's vertical
    // speed. Starting stationary on a steep grade gives a false first bump.
    this.sample(world, car, lap, this.tick + 12)
    this.sample(world, car, lap, this.tick)
    this.y = this.bank = this.grade = this.vy = this.gradeRate = this.bankRate = 0
    for (const w of this.wheels) {
      this.vy += (w.lastRoad - w.road) * HZ / 12 / 4
      this.y += w.road / 4
      w.y = w.road
    }
    for (const w of this.wheels) {
      this.bank += (w.y - this.y) * w.dx / this.inertiaZ
      this.grade += (w.y - this.y) * w.dz / this.inertiaX
      w.velocity = this.vy
    }
    this.weightTransfer(true)
    this.headBank = this.bank
    this.headGrade = this.grade
  }

  private advance(world: RideSurface, car: PathCar, lap: LapPath) {
    this.sample(world, car, lap, this.tick)
    this.weightTransfer(false)
    let force = 0, roll = 0, pitch = 0
    for (const w of this.wheels) {
      const stroke = w.y - (this.y + this.bank * w.dx + this.grade * w.dz)
      const rate = w.velocity - (this.vy + this.bankRate * w.dx + this.gradeRate * w.dz)
      const load = w.load(stroke, rate, this.dive.prev * w.dz - this.lean.prev * w.dx)
      force += load
      roll += load * w.dx
      pitch += load * w.dz
      // The road can only push up. Once unloaded, the tyre has to touch
      // down again before its damper can act. Limit the damping impulse
      // from a vertical mesh edge and the squash visible at the rim.
      const touching = w.y - Math.max(w.road, w.lastRoad) <= PRELOAD / TYRE_K
      const speed = (w.road - w.lastRoad) * HZ - w.velocity
      const tyre = touching ? TYRE_K * (w.lastRoad - w.y) + TYRE_C * clamp(speed, -1.2, 1.2) : -PRELOAD
      w.prevY = w.y
      w.velocity += (Math.max(-PRELOAD, tyre) - MASS_RATIO * load) * DT
      w.y = Math.max(w.road - MAX_SQUASH_M, w.y + w.velocity * DT)
    }
    this.prevY = this.y
    this.prevBank = this.bank
    this.prevGrade = this.grade
    this.vy += force * DT / 4
    // Approximate the chassis moments of inertia from the measured
    // axle spacing. Dampen rotation separately so an unloaded wheel
    // doesn't keep the whole body rocking after leaving a kerb.
    this.bankRate += (0.8 * roll / this.inertiaZ - this.angularDamping * this.bankRate) * DT
    this.gradeRate += (0.7 * pitch / this.inertiaX - this.angularDamping * this.gradeRate) * DT
    this.y += this.vy * DT
    this.bank += this.bankRate * DT
    this.grade += this.gradeRate * DT
    this.lastHeadBank = this.headBank
    this.lastHeadGrade = this.headGrade
    this.headBank += (this.bank - this.headBank) * HEAD_RESPONSE
    this.headGrade += (this.grade - this.headGrade) * HEAD_RESPONSE
  }
}
