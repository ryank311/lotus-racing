// Rubber on the road. Cars lay it down where they drive, brake and turn, so
// a circuit's tarmac is darker and smoother along the racing line and dusty
// beside it. Without it a modelled road reads as one flat grey sheet.
//
// The line is worked out from the road itself, the smoothest way round
// between its edges, so it is the same for every lap and driver. Each road
// vertex gets its place against that line in `rubber`:
//   x  metres across from the line
//   y  how much is laid down there, 0–1 (0 without the attribute)
//   z  metres along the road, for the streaks

import * as THREE from 'three'
import type { Across, TrackEdges } from './align'

/** A car's centre keeps this far inside the road's edge. */
const MARGIN_M = 1.15
const STEP_M = 12
// Rough limits of a quick track-day car, m/s and m/s².
const TOP_SPEED = 62, GRIP = 11, BRAKING = 9.5, TRACTION = 3.5

export interface RacingLine {
  /** Per station of the edges: metres left of the centre, how much rubber, and metres along. */
  offset: Float32Array
  rubber: Float32Array
  along: Float32Array
}

export function racingLine(edges: TrackEdges): RacingLine {
  const { n, closed, cx, cz, ax, az, half } = edges
  const along = new Float32Array(n)
  for (let k = 1; k < n; k++) along[k] = along[k - 1] + Math.hypot(cx[k] - cx[k - 1], cz[k] - cz[k - 1])
  const total = along[n - 1] + (closed ? Math.hypot(cx[0] - cx[n - 1], cz[0] - cz[n - 1]) : 0)
  const out: RacingLine = { offset: new Float32Array(n), rubber: new Float32Array(n), along }
  if (n < 8 || total < STEP_M * 8) return out

  // Even stations along the centre, coarse first: a long, gentle move across
  // the road settles in a few passes at 48 m and never at 12 m.
  let m = 0, offset = new Float64Array(0)
  let x = offset, z = offset
  for (const step of [STEP_M * 4, STEP_M * 2, STEP_M]) {
    const count = Math.max(8, Math.round(total / step)), before = offset
    const px = new Float64Array(count), pz = new Float64Array(count), nx = new Float64Array(count), nz = new Float64Array(count), room = new Float64Array(count)
    offset = new Float64Array(count)
    let k = 0
    for (let i = 0; i < count; i++) {
      const s = closed ? i / count * total : i / (count - 1) * total
      while (k < n - 1 && along[k + 1] <= s) k++
      const next = k + 1 < n ? k + 1 : closed ? 0 : k
      const span = (k + 1 < n ? along[k + 1] : total) - along[k], t = span > 0 ? Math.min(1, (s - along[k]) / span) : 0
      px[i] = cx[k] + (cx[next] - cx[k]) * t; pz[i] = cz[k] + (cz[next] - cz[k]) * t
      const ux = ax[k] + (ax[next] - ax[k]) * t, uz = az[k] + (az[next] - az[k]) * t, len = Math.hypot(ux, uz) || 1
      nx[i] = ux / len; nz[i] = uz / len
      room[i] = Math.max(0, half[k] + (half[next] - half[k]) * t - MARGIN_M)
      if (m) offset[i] = before[Math.min(m - 1, Math.round(i / count * m))]
    }
    m = count
    x = new Float64Array(m); z = new Float64Array(m)
    const put = (i: number) => { x[i] = px[i] + nx[i] * offset[i]; z[i] = pz[i] + nz[i] * offset[i] }
    for (let i = 0; i < m; i++) put(i)
    const at = (i: number) => closed ? (i + m) % m : Math.min(m - 1, Math.max(0, i))
    // Least bending: each point moves across to where the fourth difference vanishes.
    for (let pass = 0; pass < 400; pass++) for (let i = 0; i < m; i++) {
      const a = at(i - 2), b = at(i - 1), c = at(i + 1), d = at(i + 2)
      const wx = (4 * (x[b] + x[c]) - x[a] - x[d]) / 6 - px[i], wz = (4 * (z[b] + z[c]) - z[a] - z[d]) / 6 - pz[i]
      offset[i] = Math.min(room[i], Math.max(-room[i], wx * nx[i] + wz * nz[i]))
      put(i)
    }
  }

  // Speed round that line, for where the tyres work hardest.
  const at = (i: number) => closed ? (i + m) % m : Math.min(m - 1, Math.max(0, i))
  const speed = new Float64Array(m), bend = new Float64Array(m), gap = total / m
  for (let i = 0; i < m; i++) {
    const a = at(i - 1), b = at(i + 1)
    const ux = x[i] - x[a], uz = z[i] - z[a], vx = x[b] - x[i], vz = z[b] - z[i]
    bend[i] = 2 * Math.abs(ux * vz - uz * vx) / Math.max(1e-6, Math.hypot(ux, uz) * Math.hypot(vx, vz) * Math.hypot(x[b] - x[a], z[b] - z[a]))
    speed[i] = Math.min(TOP_SPEED, Math.sqrt(GRIP / Math.max(1e-5, bend[i])))
  }
  for (let i = 0; i < 2 * m; i++) { const k = i % m, b = at(k - 1); if (closed || k) speed[k] = Math.min(speed[k], Math.sqrt(speed[b] ** 2 + 2 * TRACTION * gap)) }
  const free = speed.slice()
  for (let i = 2 * m - 1; i >= 0; i--) { const k = i % m, b = at(k + 1); if (closed || k < m - 1) speed[k] = Math.min(speed[k], Math.sqrt(speed[b] ** 2 + 2 * BRAKING * gap)) }
  let work = Float64Array.from(speed, (v, i) => {
    const slip = Math.min(1, v * v * bend[i] / GRIP), braking = free[i] - v > 0.5 ? 1 : 0
    return 0.3 + 0.7 * Math.max(braking, slip * slip)
  })
  for (let pass = 0; pass < 3; pass++) work = work.map((v, i) => (work[at(i - 1)] + 2 * v + work[at(i + 1)]) / 4)

  for (let k = 0; k < n; k++) {
    const s = closed ? along[k] / total * m : along[k] / total * (m - 1)
    const i = Math.floor(s), t = s - i
    out.offset[k] = offset[at(i)] * (1 - t) + offset[at(i + 1)] * t
    out.rubber[k] = work[at(i)] * (1 - t) + work[at(i + 1)] * t
  }
  return out
}

/** Gives the road meshes of a placed track model their `rubber`. */
export function rubberIn(group: THREE.Object3D, edges: TrackEdges) {
  const line = racingLine(edges)
  const p = new THREE.Vector3(), road: Across = { o: 0, half: 0, ax: 0, az: 0 }
  group.traverse(object => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh) return
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
    if (material.userData.surfaceKind !== 'road') return
    const { position } = mesh.geometry.attributes
    const values = new Float32Array(position.count * 3)
    let used = false
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)
      const k = edges.nearest(p.x, p.z, -1)
      if (k < 0) continue
      edges.across(p.x, p.z, k, road)
      values[i * 3] = road.o - line.offset[k]
      // A pit lane or a paddock beside the track has none of its rubber.
      values[i * 3 + 1] = line.rubber[k] * (1 - THREE.MathUtils.smoothstep(Math.abs(road.o), road.half + 1.5, road.half + 4))
      values[i * 3 + 2] = line.along[k]
      used = true
    }
    if (used) mesh.geometry.setAttribute('rubber', new THREE.BufferAttribute(values, 3))
  })
}
