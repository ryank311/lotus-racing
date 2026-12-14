// A trackside operator stays put during a shot, following the passing car
// with a pan and a zoom. Choose the shot from lap time so a seek, a replay
// at half speed and normal playback all use the same camera positions.
import * as THREE from 'three'
import type { CarPreset } from '../../shared/replay'
import type { LapPath, LapPose } from './lapPath'
import type { RoadModel } from './road'

interface Ground {
  road: RoadModel
  surface?: (x: number, z: number, refY: number) => number
}

const SHOTS = [
  { pass: 0.64, setback: 6, height: 2.4 },
  { pass: 0.37, setback: 9, height: 5.5 },
  { pass: 0.72, setback: 5, height: 1.7 },
  { pass: 0.55, setback: 8, height: 3.2 },
]

export class TracksideCamera {
  private mount = new THREE.Vector3()
  private index = -1

  reset() { this.index = -1 }

  private place(world: Ground, lap: LapPath, start: number, duration: number, index: number) {
    const { road, surface } = world
    const shot = SHOTS[index % SHOTS.length]
    const anchor = lap.pose(start + duration * shot.pass)
    const station = road.nearestFrom(anchor.x, anchor.z, road.stationAt(anchor.dist))
    // Shoot across the inside of a bend. Average the heading change over
    // the pass so small steering corrections on a straight don't pick a side.
    const a = lap.pose(start + duration * 0.2), b = lap.pose(start + duration * 0.8)
    const turn = a.fz * b.fx - a.fx * b.fz
    const left = Math.abs(turn) > 0.1 ? turn > 0 : index % 2 === 0
    const edge = left ? road.left[station] : -road.right[station]
    const ground = (px: number, pz: number, hint: number) => {
      const base = road.surface(px, pz, hint).h
      const h = surface?.(px, pz, base) ?? NaN
      return Number.isFinite(h) ? h : base
    }
    const level = ground(anchor.x, anchor.z, station)
    // Clear crests along the lines of sight to the car throughout the shot.
    // Near a high embankment, move in to the road edge so the camera can
    // see through a bridge opening. Only probe the terrain on a cut.
    for (const setback of [shot.setback, 0]) {
      const [x, z] = road.pointAt(station, edge + (left ? setback : -setback))
      const base = Math.max(ground(x, z, station), level)
      let y = base + (setback ? shot.height : 3.4)
      for (let i = 0; i <= 4; i++) {
        const p = lap.pose(start + duration * i / 4)
        const s = road.stationAt(p.dist)
        const target = ground(p.x, p.z, s) + 0.35
        const steps = Math.min(64, Math.ceil(Math.hypot(x - p.x, z - p.z) / 3))
        for (let j = 1; j < steps; j++) {
          const f = j / steps, px = p.x + (x - p.x) * f, pz = p.z + (z - p.z) * f
          const hint = road.stationAt(p.dist + (anchor.dist - p.dist) * f)
          const h = ground(px, pz, road.nearestFrom(px, pz, hint))
          y = Math.max(y, target + (h + 0.25 - target) / f)
        }
      }
      if (setback && y > level + shot.height + 2.4) continue
      this.mount.set(x, Math.min(y, base + 10), z)
      break
    }
    this.index = index
  }

  update(view: THREE.PerspectiveCamera, world: Ground, lap: LapPath, time: number,
    position: THREE.Vector3, pose: LapPose, preset: CarPreset | null) {
    const count = Math.max(1, Math.round(lap.durationMs / 4100))
    const duration = Math.max(1, lap.durationMs / count)
    const index = THREE.MathUtils.clamp(Math.floor(time / duration), 0, count - 1)
    if (index !== this.index) this.place(world, lap, index * duration, duration, index)
    view.position.copy(this.mount)
    view.up.set(0, 1, 0)
    const height = preset?.heightM ?? 1.35
    view.lookAt(position.x + pose.fx * 0.65, position.y + height * 0.55, position.z + pose.fz * 0.65)
    // Hold some space ahead of the car and let the approach grow in frame.
    // On portrait screens the car's length limits the zoom when broadside.
    const d = Math.max(1, this.mount.distanceTo(position))
    const frame = Math.max(5.3, 4 * height, 2.55 * (preset?.lengthM ?? 4.5) / view.aspect)
    const span = frame * Math.pow(THREE.MathUtils.clamp(d / 24, 0.72, 6), 0.2)
    view.fov = THREE.MathUtils.clamp(2 * Math.atan(span / (2 * d)) * 180 / Math.PI, 2.5, 115)
    view.updateProjectionMatrix()
  }
}
