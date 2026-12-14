// Moves a rigged car (wheels.ts) each frame: the wheels roll by the distance
// travelled and the fronts steer (by the steering channel, else the path's
// curvature, with Ackermann geometry). Suspension supplies the travel of
// each wheel. The body adds roll and pitch from the lap's g-forces.

import * as THREE from 'three'
import type { CarDynamics } from '../../shared/replay'
import { interp, type LapPath, type LapPose } from './lapPath'
import { RIG } from './wheels'
import type { Suspension, WheelContact } from './suspension'

const DEG = Math.PI / 180
const TAU = 2 * Math.PI
// The body rolls and pitches about axes this high above the ground (m).
const ROLL_AXIS_M = 0.08
const MAX_STEER = 35 * DEG

/** Visual cue only. A recorded pedal, including an explicit zero, always
 * wins. Without it require sustained deceleration. Average the accelerometer
 * and the change in speed over the same interval to reject kerb strikes.
 * Sampling lap time keeps scrubbing and the compared car independent. */
export function brakeLight(lap: LapPath, timeMs: number, pose: LapPose): number {
  if (lap.hasChannel('brake')) return THREE.MathUtils.smoothstep(lap.channel('brake', pose.dist) ?? 0, 0.2, 1)
  if (pose.speedMps < 3) return 0
  const a = Math.max(0, timeMs - 160), b = Math.min(lap.durationMs, timeMs + 160)
  const dv = interp(lap.t, lap.speed, b) - interp(lap.t, lap.speed, a)
  const ax = (interp(lap.t, lap.ax, a) + 2 * pose.accelX + interp(lap.t, lap.ax, b)) * 0.25
  return THREE.MathUtils.smoothstep(-0.5 * (ax + 1000 * dv / Math.max(1, b - a)), 2.7, 4.2)
}

interface Wheel extends WheelContact {
  hub: THREE.Object3D
  steer: THREE.Object3D
  spin: THREE.Object3D
  /** Tyre radius in the frame's units. */
  radius: number
  front: boolean
  left: boolean
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export class CarMotion {
  /** False holds the wheels straight and the body level. */
  enabled = true
  private carFromFrame = new THREE.Matrix4()
  private frameFromCar = new THREE.Matrix4()
  // The car's axle (+x) and up (+y) in the frame.
  private axle = new THREE.Vector3(1, 0, 0)
  private up = new THREE.Vector3(0, 1, 0)
  private wheelbase = 2.4
  private track = 1.5
  private midZ = 0
  private forward = new THREE.Vector3()
  private camber = new THREE.Quaternion()
  private posed = false
  private sway = new THREE.Matrix4()
  private euler = new THREE.Euler()
  private v = new THREE.Vector3()
  private steeringWheel?: THREE.Object3D
  private speedNeedle?: THREE.Object3D
  private column = new THREE.Vector3()

  private constructor(private body: THREE.Object3D, private frame: THREE.Object3D, private sprung: THREE.Object3D, private wheels: Wheel[]) {
    this.steeringWheel = sprung.children.find(c => c.userData[RIG] === 'steering-wheel')
    this.speedNeedle = sprung.getObjectByName('coupe-speed-needle')
    if (this.steeringWheel) this.column.fromArray(this.steeringWheel.userData.axis)
    this.refresh()
  }

  /** The rig in a car body (a rigged model or the placeholder), or null when it has none. */
  static find(body: THREE.Object3D | null): CarMotion | null {
    let frame: THREE.Object3D | null = null
    body?.traverse(o => { if (!frame && o.userData[RIG] === 'frame') frame = o })
    if (!body || !frame) return null
    const children = (frame as THREE.Object3D).children
    const sprung = children.find(c => c.userData[RIG] === 'sprung')
    const wheels: Wheel[] = []
    for (const hub of children) {
      if (hub.userData[RIG] !== 'hub') continue
      const steer = hub.children.find(c => c.userData[RIG] === 'steer'), spin = steer?.children.find(c => c.userData[RIG] === 'spin')
      if (steer && spin) wheels.push({ hub, steer, spin, x: 0, z: 0, radius: Number(hub.userData.radius) || 0.3, radiusM: 0.3, front: false, left: false })
    }
    return sprung && wheels.length === 4 ? new CarMotion(body, frame, sprung, wheels) : null
  }

  // The frame's placement in the car (the fit's scale, yaw and offset).
  private measure() {
    const m = this.carFromFrame.identity()
    for (let o: THREE.Object3D | null = this.frame; o; o = o.parent) {
      if (o.matrixAutoUpdate) o.updateMatrix()
      m.premultiply(o.matrix)
      if (o === this.body) break
    }
    this.frameFromCar.copy(m).invert()
    this.axle.set(1, 0, 0).transformDirection(this.frameFromCar)
    this.up.set(0, 1, 0).transformDirection(this.frameFromCar)
    this.forward.set(0, 0, 1).transformDirection(this.frameFromCar)
  }

  /** Re-measure after a refit: which wheels are at the front and left, the tyres in metres, wheelbase and track. */
  refresh() {
    this.rest()
    this.measure()
    const scale = this.carFromFrame.getMaxScaleOnAxis()
    let meanX = 0, meanZ = 0
    for (const w of this.wheels) { const p = this.v.copy(w.hub.position).applyMatrix4(this.carFromFrame); meanX += p.x / 4; meanZ += p.z / 4 }
    let front = 0, rear = 0, left = 0, right = 0
    for (const w of this.wheels) {
      const p = this.v.copy(w.hub.position).applyMatrix4(this.carFromFrame)
      w.x = p.x; w.z = p.z
      w.front = p.z > meanZ; w.left = p.x > meanX
      w.radiusM = Math.max(0.05, w.radius * scale)
      if (w.front) { front += p.z / 2; if (w.left) left = p.x; else right = p.x } else rear += p.z / 2
    }
    this.wheelbase = Math.max(1, front - rear)
    this.track = Math.max(0.8, left - right)
    this.midZ = (front + rear) / 2
  }

  /** Wheels straight and unturned, body level, travel centred. */
  rest() {
    for (const w of this.wheels) { w.spin.quaternion.identity(); w.steer.quaternion.identity(); w.steer.position.setScalar(0) }
    this.sprung.matrix.identity()
    this.sway.identity()
    this.steeringWheel?.quaternion.identity()
    if (this.speedNeedle) this.speedNeedle.rotation.z = 2.25
    this.sprung.matrixWorldNeedsUpdate = true
    this.posed = false
  }

  get contacts(): readonly WheelContact[] { return this.wheels }

  /** Transform from the resting body to the sprung body in car metres. */
  get bodyTransform() { return this.sway }

  /** Bottom of the tyre in car metres, including its suspension travel. */
  contactPoint(i: number, out: THREE.Vector4) {
    const w = this.wheels[i]
    const p = this.v.addVectors(w.hub.position, w.steer.position).applyMatrix4(this.carFromFrame)
    out.set(p.x, p.y - w.radiusM, p.z, w.radiusM)
  }

  /** Wheel axis and hub in camera space after the frame was drawn, for the shutter pass. */
  wheelInView(i: number, view: THREE.Matrix4, hub: THREE.Vector4, axis: THREE.Vector3) {
    const wheel = this.wheels[i]
    this.v.setFromMatrixPosition(wheel.steer.matrixWorld).applyMatrix4(view)
    hub.set(this.v.x, this.v.y, this.v.z, wheel.radiusM)
    axis.copy(this.axle).transformDirection(wheel.steer.matrixWorld).transformDirection(view)
  }

  /**
   * Turn the wheels without a lap (a model preview): rolled as if driven
   * `distanceM` metres, the fronts steered by `steerRad` (positive left).
   */
  turnWheels(distanceM: number, steerRad = 0) {
    this.measure()
    for (const w of this.wheels) {
      w.spin.quaternion.setFromAxisAngle(this.axle, (distanceM / w.radiusM) % TAU)
      if (w.front) w.steer.quaternion.setFromAxisAngle(this.up, steerRad)
    }
  }

  /** Travel moves the entire upright, including the brake, before steering and spin. */
  update(lap: LapPath, pose: LapPose, spec: CarDynamics, ride: Suspension) {
    if (!this.enabled) { if (this.posed || !this.sprung.matrix.equals(IDENTITY)) this.rest(); return }
    this.posed = true
    this.measure()
    // Steer: the mean front-wheel angle, as a curvature, splits into the
    // inner and outer wheels' (Ackermann).
    const steering = lap.steeringAt(pose.dist)
    const mean = clamp(steering != null ? steering * DEG / spec.steeringRatio : Math.atan(this.wheelbase * pose.curvature), -MAX_STEER, MAX_STEER)
    const curvature = Math.tan(mean) / this.wheelbase
    const half = clamp(curvature * this.track / 2, -0.8, 0.8)
    const leftAngle = Math.atan(this.wheelbase * curvature / (1 - half)), rightAngle = Math.atan(this.wheelbase * curvature / (1 + half))
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i], lift = ride.lift(i)
      const side = w.left ? 1 : -1, units = w.radius / w.radiusM
      // As a wishbone compresses the top of the tyre tucks into the arch.
      const compression = clamp(lift + ride.pitch * (w.z - this.midZ) - ride.roll * w.x, -0.02, 0.065)
      w.steer.position.copy(this.up).multiplyScalar(lift * units).addScaledVector(this.axle, -side * compression * 0.1 * units)
      w.steer.quaternion.setFromAxisAngle(this.up, w.front ? (w.left ? leftAngle : rightAngle) : 0)
      w.steer.quaternion.multiply(this.camber.setFromAxisAngle(this.forward, side * compression * 0.9))
      w.spin.quaternion.setFromAxisAngle(this.axle, (pose.dist / w.radiusM) % TAU)
    }
    if (this.speedNeedle) this.speedNeedle.rotation.z = 2.25 * (1 - clamp(pose.speedMps * 3.6 / 150, 0, 2))
    // The wheel in the cockpit turns about its own inclined column.
    this.steeringWheel?.quaternion.setFromAxisAngle(this.column, mean * spec.steeringRatio)
    // About the roll and pitch axes: p' = R(p − c) + c.
    const sway = this.sway.makeRotationFromEuler(this.euler.set(ride.pitch, 0, ride.roll))
    const c = this.v.set(0, ROLL_AXIS_M, this.midZ).applyMatrix4(sway)
    sway.setPosition(-c.x, ROLL_AXIS_M - c.y, this.midZ - c.z)
    this.sprung.matrix.multiplyMatrices(this.frameFromCar, sway).multiply(this.carFromFrame)
    this.sprung.matrixWorldNeedsUpdate = true
  }
}

const IDENTITY = new THREE.Matrix4()
