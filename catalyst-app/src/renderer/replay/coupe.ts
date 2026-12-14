// A generic closed-cockpit track car for a lap without a model. The
// profile is in fractions of the preset's dimensions. Suspension, tyres,
// arches and trim are in metres, in the same +z-forward frame as a GLB.
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { TessellateModifier } from 'three/addons/modifiers/TessellateModifier.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { CarPreset } from '../../shared/replay'
import { rigFrame, RIG } from './wheels'

type Point = [number, number, number]
const SIDES = [-1, 1]
const { clamp, lerp, smoothstep } = THREE.MathUtils
const metal = (color: number, roughness: number, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness })

/** A surface between cross sections. Winding is reversed on the other side of the car. */
function panel(rows: number, cols: number, at: (i: number, j: number) => Point, reverse = false, omit?: (i: number, j: number) => boolean) {
  const positions: number[] = [], index: number[] = []
  for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) {
    positions.push(...at(i, j))
    if (i === rows || j === cols || omit?.(i, j)) continue
    const a = i * (cols + 1) + j, b = a + cols + 1
    if (reverse) index.push(a, a + 1, b, b, a + 1, b + 1)
    else index.push(a, b, a + 1, b, b + 1, a + 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

// Sweep the bumpers and all their trim around the same corner radius.
// Split long triangles on the end caps and lights so their edges follow
// the curve. Carry smooth normals through the bend (inverse transpose).
function sweepEnds({ widthM: width, lengthM: length, heightM: height }: CarPreset) {
  const split = new TessellateModifier(0.117, 7)
  const normal = new THREE.Vector3()
  const blend = length * 0.119
  return (geometry: THREE.BufferGeometry) => {
    geometry.computeBoundingBox()
    const { min, max } = geometry.boundingBox!
    if (min.y > height * 0.57 || Math.max(-min.z, max.z) < length * 0.37) return geometry
    if (max.z - min.z < 0.5 && max.x - min.x > 0.17) {
      geometry = split.modify(geometry)
      geometry.setIndex(Array.from({ length: geometry.attributes.position.count }, (_, i) => i))
    }
    const { position: p, normal: n } = geometry.attributes
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i), u = clamp((Math.abs(z) - length * 0.37) / blend, 0, 1)
      if (u === 0) continue
      const x = 2 * p.getX(i) / width, y = p.getY(i) / height - 0.34
      const s = Math.sign(z) * u * u * (3 - 2 * u)
      const setback = width * (0.045 * x ** 2 + 0.099 * x ** 6) + 0.28 * y ** 2
      p.setZ(i, z - s * setback)
      const nz = n.getZ(i) / Math.max(0.2, 1 - 6 * u * (1 - u) * setback / blend)
      normal.set(n.getX(i) + 2 * s * (0.09 * x + 0.594 * x ** 5) * nz,
        n.getY(i) + 0.56 * s * y * nz / height, nz).normalize()
      n.setXYZ(i, normal.x, normal.y, normal.z)
    }
    geometry.boundingBox = geometry.boundingSphere = null
    return geometry
  }
}

// Batch static parts by finish. Even the small parts on the wheels share
// a draw with the rest of the same alloy.
class Parts {
  private batches = new Map<THREE.Material, THREE.BufferGeometry[]>()

  add(m: THREE.Material, g: THREE.BufferGeometry) {
    g.deleteAttribute('uv')
    if (!g.index) g.setIndex(Array.from({ length: g.attributes.position.count }, (_, i) => i))
    if (!this.batches.has(m)) this.batches.set(m, [])
    this.batches.get(m)!.push(g)
    return g
  }

  box(m: THREE.Material, w: number, h: number, d: number, bevel = 0) {
    return this.add(m, bevel ? new RoundedBoxGeometry(w, h, d, 1, bevel) : new THREE.BoxGeometry(w, h, d))
  }

  trim(m: THREE.Material, points: Point[], radius: number) {
    const path = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)))
    this.add(m, new THREE.TubeGeometry(path, Math.max(8, points.length * 2), radius, 5))
  }

  build(group: THREE.Group, shape?: (g: THREE.BufferGeometry) => THREE.BufferGeometry) {
    for (const [m, pieces] of this.batches) {
      const parts = shape ? pieces.map(shape) : pieces
      const mesh = new THREE.Mesh(parts.length > 1 ? mergeGeometries(parts) : parts[0], m)
      mesh.name = m.name
      group.add(mesh)
    }
  }
}

/** Turn the tread and rim sections around the axle. Left wheel, mirrored as a unit on the right. */
function wheel(radius: number, width: number) {
  const spin = new THREE.Group(), parts = new Parts()
  const tyre = metal(0x202122, 0.78), alloy = metal(0x777574, 0.27, 0.79), rotor = metal(0x4e4944, 0.47, 0.64)
  const turn = (m: THREE.Material, profile: number[][]) => {
    const points = profile.map(([r, x]) => new THREE.Vector2(radius * r, x * width))
    parts.add(m, new THREE.LatheGeometry(points, 48).rotateZ(-Math.PI / 2))
  }
  turn(tyre, [
    [0.69, -0.44], [0.86, -0.5], [0.95, -0.48], [0.993, -0.41],
    ...[-0.23, 0, 0.23].flatMap(x => [[1, x - 0.02], [0.984, x - 0.012], [0.984, x + 0.012], [1, x + 0.02]]),
    [0.993, 0.41], [0.975, 0.46], [0.93, 0.495], [0.86, 0.51], [0.75, 0.5], [0.71, 0.47], [0.69, 0.44],
  ])
  turn(alloy, [[0.63, -0.44], [0.71, -0.44], [0.72, 0.47], [0.718, 0.49], [0.68, 0.49], [0.67, 0.46], [0.64, 0.45], [0.63, -0.44]])
  turn(rotor, [[0.1, 0.1], [0.55, 0.1], [0.56, 0.2], [0.55, 0.22], [0.3, 0.22], [0.22, 0.29], [0, 0.29]])
  turn(alloy, [[0.1, 0.15], [0.215, 0.33], [0.195, 0.41], [0.1, 0.41], [0.08, 0.46], [0, 0.46]])
  for (let k = 0; k < 5; k++) {
    const a = k * 2 * Math.PI / 5
    for (const side of SIDES) {
      parts.box(alloy, width * 0.13, radius * 0.57, radius * 0.078, 0.004)
        .rotateZ(-0.11).rotateX(0.18 * side).translate(width * 0.395, 0.42 * radius, 0.095 * side * radius).rotateX(a)
    }
    parts.add(tyre, new THREE.CylinderGeometry(0.01, 0.01, 0.012, 6).rotateZ(Math.PI / 2)
      .translate(width * 0.413, radius * 0.145, 0).rotateX(a + Math.PI / 5))
  }
  parts.build(spin)
  return spin
}

/** Instruments behind the rim. Both scales share one sweep and the needle
 * uses the replay speed, so a car without an RPM trace still has a live dial. */
function speedometer(group: THREE.Group, x: number, y: number, z: number) {
  if (typeof document === 'undefined') return
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 384
  const c = canvas.getContext('2d')!
  c.fillStyle = '#11171d'
  c.fillRect(0, 0, 384, 384)
  c.translate(192, 192)
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  const arc = 2.25
  for (let i = 0; i <= 60; i++) {
    const a = arc * (i / 30 - 1), major = i % 5 === 0
    c.save()
    c.rotate(a)
    c.fillStyle = '#d9edff'
    c.fillRect(major ? -2.5 : -1.5, -174, major ? 5 : 3, major ? 23 : 10)
    c.restore()
    if (major) {
      c.font = 'bold 23px sans-serif'
      c.fillStyle = '#ffffff'
      c.fillText(String(i * 5), 131 * Math.sin(a), -131 * Math.cos(a))
    }
  }
  c.font = 'bold 18px sans-serif'
  c.fillText('km/h', 0, 85)
  c.fillStyle = '#70dbc6'
  c.font = 'bold 16px sans-serif'
  for (let mph = 0; mph < 190; mph += 20) {
    const a = arc * (mph * 1.609344 / 150 - 1)
    c.fillText(String(mph), 91 * Math.sin(a), -91 * Math.cos(a))
  }
  c.fillText('mph', 0, 59)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  const dial = new THREE.Mesh(new THREE.CircleGeometry(0.067, 48), new THREE.MeshBasicMaterial({ map }))
  dial.position.set(x, y, z)
  dial.rotation.y = Math.PI
  const needle = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.068, 0.002).translate(0, 0.025, 0.002),
    new THREE.MeshBasicMaterial({ color: 0xff471c }))
  needle.name = 'coupe-speed-needle'
  needle.rotation.z = arc
  dial.add(needle)
  group.add(dial)
}

function cabin(group: THREE.Group, parts: Parts, preset: CarPreset, carbon: THREE.Material, dark: THREE.Material,
  metalwork: THREE.Material, mirror: THREE.Material, canopy: (u: number, v: number) => Point) {
  const { widthM: W, heightM: H, lengthM: L } = preset
  const [x, eye, seat] = preset.fit.eyeM
  const y = eye - 0.236, z = seat + 0.69
  // Cowl, instrument hood and the two circular air outlets.
  const leather = metal(0x181819, 0.82)
  parts.box(leather, 0.775 * W, 0.28, 0.46, 0.052).translate(0, 0.441 * H, z + 0.263)
  parts.box(leather, 0.72 * W, 0.38, 0.12).translate(0, 0.368 * H, z + 0.23)
  parts.box(leather, 0.71 * W, 0.08, L * 0.36).translate(0, 0.305 * H, -0.072 * L)
  parts.box(dark, W * 0.754, 0.112, 0.407, 0.043).translate(0, 0.482 * H, z + 0.2)
  parts.box(dark, 0.385, 0.195, 0.17, 0.069).translate(x, y, z + 0.089)
  parts.add(carbon, new THREE.TorusGeometry(0.073, 0.01, 8, 48).translate(x, y, z))
  parts.add(metalwork, new THREE.TorusGeometry(0.068, 0.002, 6, 48).translate(x, y, z - 0.009))
  speedometer(group, x, y, z - 0.007)
  // Console, switches and a short shifter below the instrument binnacle.
  parts.box(leather, 0.285, 0.264, 0.173, 0.024).rotateX(0.16).translate(0, 0.379 * H, z + 0.072)
  parts.box(carbon, 0.23, 0.211, 0.247 * L, 0.035).translate(0, 0.259 * H, z - 0.117 * L)
  parts.add(dark, new THREE.CylinderGeometry(0.033, 0.083, 0.081, 24).translate(0, 0.348 * H, z - 0.252))
  parts.add(metalwork, new THREE.CylinderGeometry(0.014, 0.016, 0.084, 16).translate(0, 0.39 * H, z - 0.252))
  parts.add(leather, new THREE.SphereGeometry(0.044, 22, 16).translate(0, 0.441 * H, z - 0.252))
  for (let i = -2; i <= 2; i++) {
    const u = i * 0.043
    parts.add(metalwork, new THREE.CylinderGeometry(0.012, 0.012, 0.016, 12).rotateX(Math.PI / 2)
      .translate(u, 0.401 * H, z - 0.019))
    parts.box(dark, 0.008, 0.021, 0.016, 0.003).rotateX(0.25).translate(u, 0.401 * H + 0.004, z - 0.03)
  }
  for (const dx of [-0.096, 0, 0.096]) {
    parts.add(carbon, new THREE.TorusGeometry(0.033, 0.006, 8, 28).translate(dx, 0.479 * H, z - 0.005))
    for (let i = -2; i <= 2; i++) parts.box(carbon, 0.05, 0.0025, 0.014).translate(dx, 0.479 * H + i * 0.009, z - 0.008)
  }
  for (const side of SIDES) {
    const edge = Array.from({ length: 17 }, (_, i) => {
      const p = canopy(5 + 3.9 * i / 16, side)
      return [p[0] - 0.016 * side, p[1] - 0.014, p[2] - 0.01] as Point
    })
    parts.trim(leather, edge, 0.037)
    parts.trim(leather, [[side * 0.283 * W, H * 0.63, 0.136 * L], [side * 0.312 * W, H * 0.595, 0.109 * L],
      [side * 0.34 * W, H * 0.565, 0.073 * L]], 0.056)
    parts.box(leather, 0.45, 0.57, 0.136, 0.066).rotateX(-0.23).translate(side * x, 0.592 * H, seat - 0.186)
    parts.box(dark, 0.262, 0.225, 0.121, 0.059).translate(side * x, 0.803 * H, seat - 0.213)
    parts.box(leather, 0.44, 0.086, 0.439, 0.04).translate(side * x, 0.305 * H, seat + 0.039)
    parts.box(dark, 0.095, 0.34, 0.43 * L, 0.039).translate(side * W * 0.355, 0.416 * H, -0.054 * L)
    parts.box(carbon, 0.08, 0.057, 0.4 * L, 0.023).translate(side * W * 0.348, 0.58 * H, -0.061 * L)
    parts.box(metalwork, 0.022, 0.022, 0.153, 0.009).translate(side * W * 0.306, eye - 0.26, seat + 0.25)
    parts.trim(carbon, [[side * W * 0.318, eye - 0.228, seat + 0.43], [side * W * 0.314, eye - 0.21, seat + 0.335],
      [side * W * 0.314, eye - 0.21, seat + 0.18]], 0.012)
  }
  parts.box(dark, 0.74 * W, 0.53, 0.12).translate(0, 0.435 * H, -0.246 * L)
  parts.box(carbon, 0.28, 0.088, 0.038, 0.018).rotateY(-0.255).translate(0, 0.855 * H, 0.155)
  parts.box(mirror, 0.261, 0.072, 0.006, 0.003).translate(0, 0, -0.019).rotateY(-0.255).translate(0, 0.855 * H, 0.155)
  parts.box(dark, 0.029, 0.115, 0.034).translate(0, 0.927 * H, 0.174)

  const rim = new THREE.Group(), trim = new Parts(), tilt = 0.32
  rim.name = 'steering-wheel'
  rim.userData[RIG] = 'steering-wheel'
  rim.userData.axis = [0, Math.sin(tilt), -Math.cos(tilt)]
  rim.position.set(x, eye - 0.266, seat + 0.465)
  trim.add(dark, new THREE.TorusGeometry(0.148, 0.019, 12, 64))
  const stripe = metal(0xffb219, 0.52)
  trim.add(stripe, new THREE.TorusGeometry(0.148, 0.0205, 12, 6, 0.114).rotateZ(Math.PI / 2 - 0.057))
  for (const angle of [0.07, Math.PI - 0.07, -Math.PI / 2]) {
    trim.box(carbon, 0.145, 0.038, 0.023, 0.007).translate(0.075, 0, 0).rotateZ(angle)
    trim.box(metalwork, 0.063, 0.004, 0.006).translate(0.079, 0.009, -0.011).rotateZ(angle)
  }
  trim.add(dark, new THREE.CylinderGeometry(0.052, 0.055, 0.05, 28).rotateX(Math.PI / 2))
  for (const side of SIDES) {
    trim.add(carbon, new THREE.TorusGeometry(0.142, 0.026, 10, 11, 0.49).rotateZ((side < 0 ? Math.PI : 0) - 0.245))
    trim.add(side < 0 ? stripe : metal(0xb32e1a, 0.4), new THREE.CylinderGeometry(0.011, 0.011, 0.012, 16)
      .rotateX(Math.PI / 2).translate(side * 0.107, 0.003, -0.013))
    trim.box(metalwork, 0.024, 0.115, 0.008, 0.004).rotateZ(-side * 0.12).translate(side * 0.099, 0.032, 0.061)
  }
  trim.add(carbon, new THREE.TorusGeometry(0.049, 0.003, 6, 24).translate(0, 0, -0.024))
  for (let i = 0; i < 6; i++) {
    trim.add(metalwork, new THREE.CylinderGeometry(0.003, 0.003, 0.006, 8).rotateX(Math.PI / 2)
      .translate(0, 0.036, -0.025).rotateZ(i * Math.PI / 3))
  }
  trim.build(rim, g => g.rotateX(tilt))
  group.add(rim)
}

export function buildPlaceholder(preset: CarPreset, paint: THREE.ColorRepresentation): THREE.Group {
  const { lengthM: L, widthM: W, heightM: H, wheelbaseM: WB } = preset
  const half = W / 2, radius = 0.27 * H, tread = W * 0.14, arch = radius + 0.049
  const front = WB / 2 + 0.012 * L, rear = front - WB
  const group = new THREE.Group(), parts = new Parts()
  group.name = 'placeholder-car'
  const body = new THREE.MeshPhysicalMaterial({ name: 'Bodywork', color: paint, roughness: 0.25, metalness: 0.23, clearcoat: 0.95, clearcoatRoughness: 0.095 })
  const glass = metal(0x101825, 0.095, 0.47)
  const carbon = metal(0x242628, 0.37, 0.22), recess = metal(0x09090a, 0.64)
  const chrome = metal(0xb1b5b6, 0.23, 0.84)
  const mirror = metal(0xe6eef7, 0.035, 0.99)
  mirror.name = 'Mirror'
  const tail = metal(0xb00b08, 0.16)
  tail.name = 'Brake lamp'
  const led = metal(0xe2f3ff, 0.19)
  led.emissive.setRGB(1.2, 1.4, 1.6)

  // Cross sections from the crown of the bonnet through a raised fender
  // to the sill. Even spacing keeps highlights smooth over the arches.
  const end = 0.491 * L
  const zs = Array.from({ length: 241 }, (_, i) => lerp(-end, end, i / 240))
  for (const sign of SIDES) for (const d of [0.001, 0.004, 0.008]) zs.push(sign * (end - d))
  zs.sort((a, b) => a - b)
  const section = (z: number) => {
    const t = z / L
    const d = Math.min(Math.abs(z - front), Math.abs(z - rear))
    const bevel = 0.022 * (1 - Math.sqrt(1 - clamp((Math.abs(z) - end + 0.046) / 0.046, 0, 1) ** 2))
    const flare = Math.exp(-(((d / L) / 0.144) ** 2))
    const width = half * (0.909 + 0.091 * flare - 0.124 * smoothstep(Math.abs(t), 0.39, 0.516) ** 2) - bevel
    const crown = H * (0.603 - 0.041 * t - 0.194 * smoothstep(t, 0, 0.51) - 0.041 * smoothstep(-t, 0.425, 0.507)) - bevel
    const peak = crown + H * (0.012 + lerp(0.089, 0.168, smoothstep(t, -0.11, 0.11)) * flare)
    const archY = radius + Math.sqrt(Math.max(0, arch ** 2 - d ** 2))
    const opening = 1 - smoothstep(d, arch, arch + 0.033)
    const sill = bevel + lerp(0.118 + 0.065 * smoothstep(-t, 0.35, 0.49), archY, opening)
    const lip = sill + 0.068
    const top = Math.max(peak, lip) + Math.max(0, 0.067 - Math.abs(peak - lip)) ** 2 / 0.268
    const side = top - Math.min(0.093, 0.58 * (top - sill))
    const point = (x: number, y: number): Point => [x * width, y, z]
    return [
      point(0, crown), point(0.34, crown - 0.005), point(0.51, crown - 0.012),
      point(0.58, lerp(crown, top, 0.075)), point(0.71, lerp(crown, top, 0.75)), point(0.81, top),
      point(0.89, top - 0.004), point(0.956, top - 0.019), point(0.986, lerp(top, side, 0.44)),
      point(1, side), point(0.998, lerp(side, sill, 0.12)), point(0.993, lerp(side, sill, 0.17)),
      point(0.947 + 0.048 * opening, lerp(side, sill, 0.8)), point(0.973 + 0.018 * opening, sill + 0.01),
      point(0.973 + 0.018 * opening, sill), point(0.922, sill - 0.005),
    ]
  }
  const sections = zs.map(section)
  // A bonnet shut line and two banks of recessed cooling louvres.
  const deck = (z: number) => section(z)[0][1]
  for (const sign of SIDES) {
    parts.trim(carbon, Array.from({ length: 22 }, (_, i) => {
      const [x, y, z] = section(lerp(0.199, 0.466, i / 21) * L)[2]
      return [sign * x, y + 0.001, z] as Point
    }), 0.0028)
    for (let j = 0; j < 6; j++) {
      const z = (0.274 + j * 0.012) * L
      const tilt = -Math.atan((deck(z + 0.01) - deck(z - 0.01)) / 0.02)
      parts.box(recess, W * (0.138 - j * 0.004), 0.009, L * 0.009)
        .rotateX(tilt).rotateZ(-sign * 0.02).translate(sign * W * 0.118, deck(z) - 0.002, z)
    }
  }
  for (const sign of SIDES) {
    parts.add(body, panel(zs.length - 1, sections[0].length - 1, (i, j) => {
      const [x, y, z] = sections[i][j]
      return [sign * x, y, z]
    }, sign < 0, (i, j) => j < 4 && zs[i] > -0.28 * L && zs[i] < 0.17 * L))
    // Continue the firewall to the exact edge of the painted cutout.
    // Otherwise the ground can show through beside the A-pillar on a
    // longer wheelbase, especially with the driver looking across the car.
    const scuttle = sections.filter(row => row[0][2] > 0.055 * L && row[0][2] < 0.185 * L)
    parts.add(recess, panel(scuttle.length - 1, 4, (i, j) => {
      const [x, y, z] = scuttle[i][j]
      const blend = Math.max(smoothstep(j, 2, 4), smoothstep(z, 0.135 * L, 0.17 * L))
      return [sign * x, lerp(0.49 * H, y - 0.001, blend), z]
    }, sign < 0))
    // Dark liners extend inwards from the wheel openings.
    parts.add(recess, panel(zs.length - 1, 2, (i, j) => {
      const [x, y, z] = sections[i].at(-1)!
      const inside = Math.min(y - 0.005, sections[i][0][1] - 0.02)
      return [sign * (j === 0 ? x : 0.323 * W), j === 0 ? y - 0.002 : j === 1 ? inside : 0.13, z]
    }, sign < 0))
  }
  parts.box(recess, W * 0.666, 0.187 * H, 0.939 * L).translate(0, H * 0.213, 0)
  for (const sign of SIDES) {
    const edge = section(sign * end).map(([x, y]) => new THREE.Vector2(x, y))
    const face = new THREE.Shape([...edge, ...edge.slice(1).reverse().map(p => new THREE.Vector2(-p.x, p.y))])
    const cap = new THREE.ShapeGeometry(face)
    if (sign < 0) cap.rotateY(Math.PI)
    parts.add(body, cap.translate(0, 0, sign * end))
  }

  // The exterior uses dark tinted glazing. A much clearer inner pane
  // gives the driver the same rain shader as the uploaded cars.
  const pane = metal(0x333b41, 0.16)
  pane.name = 'Inside glass'
  pane.side = THREE.BackSide
  pane.transparent = true
  pane.opacity = 0.1
  pane.depthWrite = false
  pane.userData.replayGlass = true
  // The glasshouse follows a shallow crown above the seats. Its perimeter
  // rolls down through the side windows to meet the beltline.
  const roof = new THREE.CatmullRomCurve3([
    [-0.368, 0.595, 0.61], [-0.318, 0.703, 0.595], [-0.233, 0.884, 0.569],
    [-0.173, 0.975, 0.568], [-0.087, 1, 0.592], [-0.016, 0.992, 0.617],
    [0.024, 0.973, 0.636], [0.081, 0.884, 0.669], [0.163, 0.697, 0.728], [0.221, 0.53, 0.744],
  ].map(p => new THREE.Vector3(...p)), false, 'catmullrom')
  const canopy = (u: number, v: number): Point => {
    const { x: z, y: h, z: w } = roof.getPoint(u / 9)
    const base = section(z * L)[4][1] - 0.003
    const top = h * H
    const rise = top - base
    const s = Math.abs(v)
    const edge = top - 0.012 - 0.105 * rise
    const x = s <= 1 ? w * s : lerp(w, 0.79, s - 1)
    const y = s <= 1 ? lerp(top, edge, 0.49 * s ** 2 + 0.51 * s ** 6) : lerp(edge, base - 0.026, s - 1)
    return [Math.sign(v) * x * half, y, L * (z - 0.039 * s ** 2 * smoothstep(u, 5, 9) + 0.018 * s ** 2 * smoothstep(3 - u, 0, 3))]
  }
  const canopyPatch = (m: THREE.Material, a: number, b: number, v0: number, v1: number) => {
    const nx = Math.ceil((b - a) * 4), ny = Math.ceil((v1 - v0) * 10)
    const patch = (i: number, j: number) => canopy(lerp(a, b, i / nx), lerp(v0, v1, j / ny))
    const surface = parts.add(m, panel(nx, ny, patch))
    if (m === glass) parts.add(pane, surface.clone())
    else parts.add(recess, panel(nx, ny, patch, true))
  }
  canopyPatch(glass, 0, 2.77, -1, 1)
  canopyPatch(body, 2.77, 6.27, -1, 1)
  canopyPatch(glass, 6.27, 9, -1, 1)
  for (const sign of SIDES) {
    const side = (m: THREE.Material, a: number, b: number) => canopyPatch(m, a, b, sign > 0 ? 1 : -2, sign > 0 ? 2 : -1)
    side(body, 0, 2.53)
    side(glass, 2.53, 4)
    side(carbon, 4, 4.15)
    side(glass, 4.15, 8.72)
    side(body, 8.72, 9)
    const along = (v: number) => Array.from({ length: 24 }, (_, i) => canopy(i * 9 / 23, v * sign))
    parts.trim(body, along(1), 0.021)
    parts.trim(carbon, along(1.08), 0.01)
    parts.trim(carbon, along(1.88).slice(7, 22), 0.01)
    // A strip of body colour at the waist, from the rear quarter to the A-pillar.
    parts.trim(body, along(1.98).slice(6, 22), 0.016)
    // Follow the sculpted flank for the shut lines and recessed side vent.
    const flank = (t: number, v: number, out = 0.0015): Point => {
      const edge = section(t * L)
      const i = Math.floor(v)
      return [sign * (lerp(edge[i][0], edge[i + 1][0], v - i) + out),
        lerp(edge[i][1], edge[i + 1][1], v - i), L * t]
    }
    parts.trim(carbon, [
      flank(-0.11, 8), flank(-0.108, 10), flank(-0.103, 11.1), flank(-0.092, 11.5),
      flank(-0.074, 11.83), flank(-0.053, 12.22), flank(-0.039, 12.41),
      ...[-0.02, 0.03, 0.08, 0.13, 0.162].map(t => flank(t, 12.41)),
      flank(0.181, 12.16), flank(0.186, 11.7), flank(0.183, 11.15), flank(0.17, 10.35), flank(0.154, 9), flank(0.141, 8),
    ], 0.0028)
    const vent = (u: number, v: number, out: number) => flank(lerp(-0.184 + 0.013 * v, -0.133 + 0.06 * v, u),
      11.18 + 0.31 * u + (0.91 - 0.44 * u) * v, out)
    parts.add(recess, panel(14, 8, (i, j) => vent(i / 14, j / 8, 0.005), sign < 0))
    for (let row = 1; row < 4; row++) parts.trim(carbon, [vent(0, row / 4, 0.01), vent(0.5, row / 4, 0.014), vent(1, row / 4, 0.01)], 0.006)
    const grip = flank(-0.078, 10.75)
    parts.box(recess, 0.011, 0.032, 0.146, 0.005).rotateY(-sign * 0.08).translate(...grip)
    parts.box(body, 0.015, 0.018, 0.13, 0.007).rotateY(-sign * 0.08).translate(grip[0] + sign * 0.008, grip[1] + 0.006, grip[2])
    // Rocker and mirror housing.
    parts.box(carbon, 0.1, 0.057, WB - 2 * arch, 0.012).translate(sign * half * 0.907, 0.119, 0.012 * L)
    parts.trim(carbon, [[sign * half * 0.79, 0.58 * H, L * 0.097], [sign * half * 0.85, 0.68 * H, L * 0.085],
      [sign * half * 0.89, 0.705 * H, L * 0.08]], 0.019)
    const yaw = sign * 0.34, mirrorX = sign * (half - 0.095)
    parts.box(carbon, 0.162, 0.085, 0.111, 0.026).rotateY(yaw).translate(mirrorX, 0.719 * H, L * 0.078)
    parts.box(body, 0.168, 0.037, 0.109, 0.018).rotateY(yaw).translate(mirrorX, 0.744 * H, L * 0.078)
    parts.box(carbon, 0.156, 0.081, 0.024, 0.011).translate(0, 0, -0.047)
      .rotateY(yaw).translate(mirrorX, 0.719 * H, L * 0.078)
    parts.box(mirror, 0.139, 0.066, 0.005, 0.002).translate(0, 0, -0.059)
      .rotateY(yaw).translate(mirrorX, 0.719 * H, L * 0.078)
  }

  cabin(group, parts, preset, carbon, recess, chrome, mirror, canopy)
  const mast = canopy(3.02, 0)
  parts.box(carbon, 0.046, 0.034, 0.114, 0.015).rotateX(-0.17).translate(...mast)

  // Nose, splitter and projector lamps.
  parts.box(carbon, W * 0.865, 0.034, 0.36, 0.016).translate(0, 0.106, 0.5 * L - 0.18)
  parts.box(recess, W * 0.426, 0.19, 0.052, 0.025).translate(0, 0.216, end - 0.005)
  for (let j = -11; j <= 11; j++) parts.box(carbon, 0.006, 0.166, 0.015).translate(W * j * 0.017, 0.216, end + 0.019)
  for (const side of SIDES) {
    parts.box(recess, W * 0.157, 0.134, 0.04, 0.017).translate(side * W * 0.322, 0.201, end)
    for (let i = 0; i < 3; i++) parts.box(carbon, W * 0.145, 0.009, 0.022)
      .translate(side * W * 0.322, 0.153 + 0.039 * i, end + 0.017)
    parts.box(glass, W * 0.209, 0.107, 0.05, 0.024).rotateZ(side * 0.085).translate(side * W * 0.299, 0.323 * H, end - 0.005)
    parts.box(led, W * 0.18, 0.014, 0.018, 0.005).rotateZ(side * 0.085).translate(side * W * 0.299, 0.339 * H, end + 0.017)
    for (const f of [0.29, 0.343]) {
      parts.add(chrome, new THREE.TorusGeometry(0.019, 0.003, 5, 16).translate(side * W * f, 0.31 * H, end + 0.026))
      parts.add(led, new THREE.SphereGeometry(0.012, 10, 6).translate(side * W * f, 0.31 * H, end + 0.022))
    }
  }

  // Recessed light panel, a pair of swept LED bars and a centre stop.
  parts.box(carbon, W * 0.786, H * 0.147, 0.048, 0.023).translate(0, 0.484 * H, -end + 0.009)
  for (const side of SIDES) {
    const x = side * W * 0.273
    parts.box(tail, 0.205 * W, 0.026, 0.019, 0.009).rotateZ(side * 0.061).translate(x, 0.503 * H, -end - 0.018)
    parts.box(tail, 0.148 * W, 0.014, 0.012, 0.005).rotateZ(side * 0.061).translate(x + side * W * 0.025, 0.47 * H, -end - 0.018)
    parts.box(tail, 0.024, 0.061, 0.018, 0.007).rotateZ(-side * 0.24).translate(x + side * W * 0.098, 0.495 * H, -end - 0.017)
  }
  for (let j = -3; j <= 3; j++) parts.box(chrome, 0.011, 0.032, 0.008).rotateZ(-0.42).translate(0.023 * j, 0.478 * H, -end - 0.017)
  parts.box(tail, 0.28, 0.014, 0.016, 0.006).translate(0, 0.552 * H, -end - 0.011)
  // Vented rear bumper, exhausts and diffuser.
  parts.box(recess, W * 0.701, 0.164, 0.043, 0.021).translate(0, 0.28 * H, -end + 0.004)
  for (let i = 0; i < 5; i++) parts.box(carbon, W * 0.655, 0.009, 0.015)
    .translate(0, 0.28 * H + (i - 2) * 0.031, -end - 0.013)
  parts.box(carbon, W * 0.786, 0.063, 0.28, 0.023).translate(0, 0.184, -end + 0.122)
  for (const f of [-0.35, -0.18, -0.1, 0.1, 0.18, 0.35]) parts.box(carbon, 0.013, 0.123, 0.33)
    .rotateX(0.15).translate(f * W, 0.153, -end + 0.149)
  for (const side of SIDES) {
    for (const [m, r, dz] of [[chrome, 0.058, 0], [recess, 0.05, 0.002]] as const) {
      parts.add(m, new THREE.CylinderGeometry(r, r, 0.05, 24).rotateX(Math.PI / 2)
        .translate(side * 0.259 * W, H * 0.28, -end - 0.005 - dz))
    }
    parts.box(carbon, 0.022, 0.233 * H, 0.09, 0.009).rotateX(-0.33).translate(side * W * 0.207, 0.707 * H, -0.429 * L)
    parts.box(carbon, 0.012, 0.11, 0.268, 0.005).rotateX(0.1).translate(side * W * 0.452, 0.834 * H, -0.445 * L)
  }
  parts.box(carbon, W * 0.9, 0.026, 0.216, 0.012).rotateX(0.081).translate(0, 0.826 * H, -0.445 * L)
  parts.box(carbon, W * 0.9, 0.021, 0.012).translate(0, 0.826 * H + 0.02, -0.445 * L - 0.102)
  parts.build(group, sweepEnds(preset))

  const corners = [[front, 1], [front, -1], [rear, 1], [rear, -1]] as const
  const track = half - tread / 2 - 0.025
  const wheels = rigFrame(group, corners.map(([z, sign]) => ({ centre: new THREE.Vector3(sign * track, radius, z), radius })))
  const rotating = wheel(radius, tread)
  const caliper = new THREE.Mesh(new RoundedBoxGeometry(0.053, radius * 0.58, 0.078, 1, 0.022), metal(0xae2011, 0.34, 0.32))
  wheels.forEach(({ spin, steer }, i) => {
    const sign = corners[i][1]
    const rim = rotating.clone()
    if (sign < 0) rim.rotation.y = Math.PI
    spin.add(rim)
    const brake = caliper.clone()
    brake.position.set(sign * tread * 0.236, 0, (i < 2 ? -1 : 1) * radius * 0.47)
    steer.add(brake)
  })
  return group
}
