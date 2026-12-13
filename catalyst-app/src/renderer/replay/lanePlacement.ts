// GPS measures short-term motion well, but its position can drift. Garmin's
// lane reading gives a position across the road, but following it directly
// makes every irregularity in either model edge steer the car. Estimate a
// slowly varying correction to the GPS path, once per lap.
import type { RoadFit } from './align'
import type { LapPath } from './lapPath'
import { laneOffset, type FramePoint, type TrackFrame } from './trackFrame'

// A symmetric triweight kernel with a one-second standard deviation. Working
// in time lets a slow corner use a shorter stretch of road than a straight.
const REACH_S = 3

// Samples are about a metre apart. A timing glitch (e.g. a 1.5 s gap
// followed by many 1 ms samples) must not turn into a jump in the correction.
// Only bound the smoothing window's clock. Playback keeps the original times.
function smoothingTime(lap: LapPath): Float64Array {
  const t = new Float64Array(lap.n)
  for (let i = 1; i < lap.n; i++) {
    const dt = (lap.t[i] - lap.t[i - 1]) / 1000
    t[i] = t[i - 1] + Math.max(0.01, Math.min(0.1, dt))
  }
  return t
}

// Small disagreements are the drift we want to correct. Ease back to
// aligned GPS for large ones: the lane sensor can pick up the wrong side
// at a junction, and a genuine excursion must be able to leave the road.
function correction(errorM: number, widthM: number): number {
  const fraction = Math.abs(errorM) / widthM
  if (!(fraction < 0.4)) return 0
  const t = Math.max(0, (fraction - 0.2) / 0.2)
  return errorM * (1 - t * t * (3 - 2 * t))
}

// Average vectors in world space. Smoothing a scalar and then rotating
// it by each noisy cross-section would still feed bumps into the heading.
// Fit a local straight line to the residual so even a one-sided window
// (start/finish) preserves a constant velocity.
function addSmooth(t: Float64Array, x: Float64Array, z: Float64Array, rx: Float64Array, rz: Float64Array) {
  const n = t.length
  for (let i = 0, start = 0; i < n; i++) {
    while (t[start] < t[i] - REACH_S) start++
    let sx = 0, sz = 0, tx = 0, tz = 0, s0 = 0, s1 = 0, s2 = 0
    for (let j = start; j < n && t[j] <= t[i] + REACH_S; j++) {
      const u = (t[j] - t[i]) / REACH_S
      const k = 1 - u * u
      // Weight by time so faster sections don't dominate under braking.
      const dt = t[Math.min(n - 1, j + 1)] - t[Math.max(0, j - 1)]
      const w = k * k * k * (dt || 1)
      s0 += w; s1 += w * u; s2 += w * u * u
      sx += w * rx[j]; sz += w * rz[j]
      tx += w * u * rx[j]; tz += w * u * rz[j]
    }
    // Intercept of the weighted line at u = 0. A lone sample has no slope.
    const factor = s2 > 0 ? s1 / s2 : 0
    const weight = s0 - factor * s1
    x[i] += (sx - factor * tx) / weight
    z[i] += (sz - factor * tz) / weight
  }
}

/** Apply the same placement rules to the watched lap, a ghost or a rival. */
export function placeLap(lap: LapPath, fit: RoadFit | null, align: boolean, frame: TrackFrame | null, widthM?: number): boolean {
  const { n, lateral, gpsX, gpsZ, lap: record } = lap
  const useLane = frame?.usable && lateral && fit?.applied
  const shift = fit?.applied && (align || useLane)
  const moved = lap.setOffset(shift ? fit.dx : 0, shift ? fit.dz : 0)
  if (!useLane) return lap.place(null, null) || moved

  const t = smoothingTime(lap)
  const x = new Float64Array(n), z = new Float64Array(n)
  const rx = new Float64Array(n), rz = new Float64Array(n)
  const point = {} as FramePoint
  const composite = record.lap === 'optimal' && record.accelY.some(Number.isFinite)
  let vx = 0, vz = 0
  for (let i = 0; i < n; i++) {
    const p = frame.at(lap.d[i], point)
    const gx = gpsX[i] + fit.dx, gz = gpsZ[i] + fit.dz
    const target = laneOffset(p, lateral[i], widthM)
    if (composite) {
      // Garmin's optimal lap splices together different GPS tracks. A
      // splice can move 6 m sideways in 10 m on a straight. Use measured
      // acceleration for the short-term motion instead. The local linear
      // fit to lane positions below absorbs initial position and velocity.
      if (i + 1 < n) {
        const dt = t[i + 1] - t[i]
        // Positive lateral acceleration points right. The road normal points left.
        const ax = p.fx * lap.ax[i] - p.ax * lap.ay[i]
        const az = p.fz * lap.ax[i] - p.az * lap.ay[i]
        x[i + 1] = x[i] + (vx + 0.5 * ax * dt) * dt
        z[i + 1] = z[i] + (vz + 0.5 * az * dt) * dt
        vx += ax * dt; vz += az * dt
      }
      const valid = Number.isFinite(target) && Math.abs(lateral[i] - 0.5) <= 1
      rx[i] = (valid ? p.x + target * p.ax : gx) - x[i]
      rz[i] = (valid ? p.z + target * p.az : gz) - z[i]
    } else {
      // Correct across the road, never snap forward or backward to the
      // projected station. Missing readings contribute zero correction.
      x[i] = gx; z[i] = gz
      const current = (gx - p.x) * p.ax + (gz - p.z) * p.az
      const adjust = correction(target - current, frame.road.widthM)
      rx[i] = p.ax * adjust
      rz[i] = p.az * adjust
    }
  }
  addSmooth(t, x, z, rx, rz)
  return lap.place(x, z, (gx, gz) => frame.distanceOf(gx, gz))
}
