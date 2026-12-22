// How much of the sky and ground each part of a car can see, baked once per
// model at load. Image-based light has no shadows of its own: without this,
// wheel arches, sills, grilles, the engine bay and the cabin are lit as if
// they stood in the open, and the car looks pasted onto the road.
//
// The car is drawn as a depth map from DIRECTIONS points on a sphere round
// it. Each vertex then sums the directions in front of it that reach open
// air, weighted by the cosine and by how bright that way is. Directions
// that meet the road are dimmed under and beside the car, where its own
// body shades the tarmac. Everything runs on the GPU in one go; the result
// is read back into a small vertex attribute, so drawing it is free.
//
// `skyLoss`, zero where nothing is lost (WebGL's default for a mesh without
// it, 0 0 0 1, reads as open):
//   x  the cosine-weighted loss of sky and ground light, 0–1
//   y  the share of the view outwards the car itself blocks (reflections)
//   z  0 on the body; on a wheel 0.2–1, from facing the car to facing out
//   w  one less the loss on the back of the surface, for two-sided parts
//
// Wheels turn, so a loss baked from the body would turn with them. They are
// baked against the wheels alone. The arch above is added while drawing
// (VEHICLE_OCCLUSION in surfaces.ts).

import * as THREE from 'three'
import { RIG } from './wheels'

const DIRECTIONS = 96
const DEPTH_SIZE = 512
const WIDTH = 1024
/** Luminance of the lit ground round a car against the sky's. */
const GROUND_LIGHT = 0.3

interface Part { mesh: THREE.Mesh; wheel: boolean; start: number; count: number }

const inWheel = (object: THREE.Object3D) => {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (o.userData[RIG] === 'hub') return true
  return false
}

const seeThrough = (mesh: THREE.Mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).every(m => m.transparent || m.userData.replayGlass)

// Evenly spread directions (a Fibonacci sphere).
function spread(n: number): THREE.Vector3[] {
  const golden = Math.PI * (3 - Math.sqrt(5))
  return Array.from({ length: n }, (_, i) => {
    const y = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - y * y)
    return new THREE.Vector3(Math.cos(i * golden) * r, y, Math.sin(i * golden) * r)
  })
}

const DEPTH_VERTEX = /* glsl */`
  varying float vDepth;
  void main() {
    vec4 p = modelViewMatrix * vec4(position, 1.0);
    vDepth = -p.z;
    gl_Position = projectionMatrix * p;
  }
`
const DEPTH_FRAGMENT = /* glsl */`
  varying float vDepth;
  void main() { gl_FragColor = vec4(vDepth, 0.0, 0.0, 1.0); }
`
const FULL = /* glsl */`
  void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`
const GATHER = /* glsl */`
  precision highp float;
  uniform sampler2D tPosition;
  uniform sampler2D tNormal;
  uniform sampler2D tCar;
  uniform sampler2D tWheels;
  uniform mat4 uView;
  uniform vec2 uExtent;
  uniform vec3 uToward;
  uniform vec2 uHalf;
  uniform float uSide;
  void main() {
    ivec2 at = ivec2(gl_FragCoord.xy);
    vec4 p = texelFetch(tPosition, at, 0);
    vec3 n = texelFetch(tNormal, at, 0).xyz * uSide;
    float facing = dot(n, uToward);
    if (facing <= 0.0) { gl_FragColor = vec4(0.0); return; }
    // Off the surface, so its own triangle does not hide it.
    vec3 q = p.xyz + n * 0.012 + uToward * 0.006;
    vec4 v = uView * vec4(q, 1.0);
    vec2 uv = v.xy / uExtent.x * 0.5 + 0.5;
    bool wheel = p.w > 0.5;
    float nearest = wheel ? texture2D(tWheels, uv).r : texture2D(tCar, uv).r;
    // A texel of the depth map spans more depth the steeper the surface.
    float slack = 0.004 + min(0.05, uExtent.y * sqrt(max(0.0, 1.0 - facing * facing)) / facing);
    float open = nearest > 0.0 && nearest < -v.z - slack ? 0.0 : 1.0;
    float light = 1.0;
    if (!wheel && uToward.y < 0.0) {
      // Where this way meets the road, and how far that is from under the car.
      vec2 road = q.xz + uToward.xz * (q.y / max(0.02, -uToward.y));
      float clear = length(max(abs(road) - uHalf * 0.86, 0.0));
      light = ${GROUND_LIGHT.toFixed(2)} * mix(0.1, 1.0, smoothstep(0.0, 1.5, clear));
    }
    float full = wheel || uToward.y >= 0.0 ? 1.0 : ${GROUND_LIGHT.toFixed(2)};
    gl_FragColor = vec4(facing * light * open, facing * full, facing * open, facing);
  }
`
const RESOLVE = /* glsl */`
  precision highp float;
  uniform sampler2D tSum;
  void main() {
    vec4 s = texelFetch(tSum, ivec2(gl_FragCoord.xy), 0);
    gl_FragColor = vec4(1.0 - clamp(s.x / max(s.y, 1e-4), 0.0, 1.0), 1.0 - clamp(s.z / max(s.w, 1e-4), 0.0, 1.0), 0.0, 1.0);
  }
`

/**
 * Bakes `skyLoss` onto every solid mesh of a fitted (and rigged) car, whose
 * parent is the car frame: +y up from the road, +z forward, metres. False
 * when the GPU cannot.
 */
export function bakeOcclusion(renderer: THREE.WebGLRenderer, car: THREE.Object3D): boolean {
  if (!renderer.extensions.has('EXT_color_buffer_float')) return false
  car.updateWorldMatrix(true, true)
  const inverse = car.parent ? car.parent.matrixWorld.clone().invert() : new THREE.Matrix4()

  const parts: Part[] = []
  const claimed = new Set<THREE.BufferGeometry>()
  let vertices = 0, corners = 0
  car.traverse(object => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh || !mesh.geometry?.attributes.position || !mesh.geometry.attributes.normal || seeThrough(mesh)) return
    // Two meshes on one geometry stand in different places: each needs its
    // own values. The heavy attributes stay shared.
    if (claimed.has(mesh.geometry)) {
      const own = new THREE.BufferGeometry()
      own.index = mesh.geometry.index
      for (const [name, attribute] of Object.entries(mesh.geometry.attributes)) own.setAttribute(name, attribute)
      own.groups = mesh.geometry.groups
      own.boundingBox = mesh.geometry.boundingBox
      own.boundingSphere = mesh.geometry.boundingSphere
      mesh.geometry = own
    }
    claimed.add(mesh.geometry)
    const count = mesh.geometry.attributes.position.count
    parts.push({ mesh, wheel: inWheel(mesh), start: vertices, count })
    vertices += count
    corners += mesh.geometry.index?.count ?? count
  })
  if (!vertices) return false

  const height = Math.ceil(vertices / WIDTH)
  const position = new Float32Array(WIDTH * height * 4), normal = new Float32Array(WIDTH * height * 4)
  const index = new Uint32Array(corners)
  const p = new THREE.Vector3(), n = new THREE.Vector3(), toCar = new THREE.Matrix4(), turn = new THREE.Matrix3()
  const box = new THREE.Box3()
  const facing = new Uint8Array(vertices)
  // The body's corners first, then the wheels', so each can be drawn alone.
  let at = 0, bodyCorners = 0
  for (const wheels of [false, true]) {
    for (const { mesh, wheel, start, count } of parts) {
      if (wheel !== wheels) continue
      const { index: own, attributes } = mesh.geometry
      toCar.multiplyMatrices(inverse, mesh.matrixWorld)
      turn.getNormalMatrix(toCar)
      const flip = toCar.determinant() < 0 ? -1 : 1
      for (let i = 0; i < count; i++) {
        // Through the bones of a posed model too.
        mesh.getVertexPosition(i, p).applyMatrix4(toCar)
        n.fromBufferAttribute(attributes.normal, i).applyMatrix3(turn).normalize().multiplyScalar(flip)
        const k = (start + i) * 4
        position[k] = p.x; position[k + 1] = p.y; position[k + 2] = p.z; position[k + 3] = wheel ? 1 : 0
        normal[k] = n.x; normal[k + 1] = n.y; normal[k + 2] = n.z
        if (wheel) facing[start + i] = 255 * (0.6 + 0.4 * n.x * Math.sign(p.x))
        box.expandByPoint(p)
      }
      const corner = own ? own.count : count
      for (let i = 0; i < corner; i++) index[at++] = start + (own ? own.getX(i) : i)
    }
    if (!wheels) bodyCorners = at
  }

  const centre = box.getCenter(new THREE.Vector3()), radius = box.getSize(new THREE.Vector3()).length() / 2 + 0.05
  const texture = (data: Float32Array) => {
    const t = new THREE.DataTexture(data, WIDTH, height, THREE.RGBAFormat, THREE.FloatType)
    t.needsUpdate = true
    return t
  }
  const tPosition = texture(position), tNormal = texture(normal)
  const shell = new THREE.BufferGeometry()
  shell.setAttribute('position', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(position, 4), 3, 0))
  shell.setIndex(new THREE.BufferAttribute(index, 1))
  const depth = new THREE.ShaderMaterial({ vertexShader: DEPTH_VERTEX, fragmentShader: DEPTH_FRAGMENT, side: THREE.DoubleSide, toneMapped: false })
  const solid = new THREE.Mesh(shell, depth)
  solid.frustumCulled = false
  const stage = new THREE.Scene()
  stage.add(solid)

  const map = () => new THREE.WebGLRenderTarget(DEPTH_SIZE, DEPTH_SIZE, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })
  const seen = map(), wheelsSeen = map()
  const flat = { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const
  // Half floats blend everywhere; the sums stay small.
  const sums = [1, -1].map(side => ({ side, target: new THREE.WebGLRenderTarget(WIDTH, height, { ...flat, type: THREE.HalfFloatType }) }))
  const result = new THREE.WebGLRenderTarget(WIDTH, height, flat)
  const view = new THREE.OrthographicCamera(-radius, radius, radius, -radius, 0.01, radius * 2 + 1)
  const gather = new THREE.ShaderMaterial({
    vertexShader: FULL, fragmentShader: GATHER, depthTest: false, depthWrite: false, toneMapped: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    uniforms: {
      tPosition: { value: tPosition }, tNormal: { value: tNormal }, tCar: { value: seen.texture }, tWheels: { value: wheelsSeen.texture },
      uView: { value: view.matrixWorldInverse }, uExtent: { value: new THREE.Vector2(radius, 2 * radius / DEPTH_SIZE) }, uSide: { value: 1 }, uToward: { value: new THREE.Vector3() },
      uHalf: { value: new THREE.Vector2(Math.max(-box.min.x, box.max.x), Math.max(-box.min.z, box.max.z)) },
    },
  })
  const resolve = new THREE.ShaderMaterial({ vertexShader: FULL, fragmentShader: RESOLVE, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending, uniforms: { tSum: { value: null as THREE.Texture | null } } })
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), gather)
  quad.frustumCulled = false
  const eye = new THREE.OrthographicCamera()

  const target = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel()
  const autoClear = renderer.autoClear, autoShadow = renderer.shadowMap.autoUpdate
  const colour = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha()
  const front = new Uint8Array(WIDTH * height * 4), back = new Uint8Array(WIDTH * height * 4)
  try {
    renderer.shadowMap.autoUpdate = false
    renderer.setClearColor(0, 0)
    renderer.autoClear = false
    for (const { target } of sums) { renderer.setRenderTarget(target); renderer.clear() }
    for (const toward of spread(DIRECTIONS)) {
      view.position.copy(centre).addScaledVector(toward, radius + 0.5)
      view.up.set(0, 1, 0)
      if (Math.abs(toward.y) > 0.98) view.up.set(0, 0, 1)
      view.lookAt(centre)
      view.updateMatrixWorld(true)
      for (const [out, start] of [[seen, 0], [wheelsSeen, bodyCorners]] as const) {
        shell.setDrawRange(start, corners - start)
        renderer.setRenderTarget(out)
        renderer.clear()
        renderer.render(stage, view)
      }
      gather.uniforms.uToward.value.copy(toward)
      for (const { side, target } of sums) {
        gather.uniforms.uSide.value = side
        renderer.setRenderTarget(target)
        renderer.render(quad, eye)
      }
    }
    quad.material = resolve
    for (const { side, target } of sums) {
      resolve.uniforms.tSum.value = target.texture
      renderer.setRenderTarget(result)
      renderer.render(quad, eye)
      renderer.readRenderTargetPixels(result, 0, 0, WIDTH, height, side > 0 ? front : back)
    }
  } finally {
    renderer.setRenderTarget(target, face, mip)
    renderer.setClearColor(colour, alpha)
    renderer.autoClear = autoClear
    renderer.shadowMap.autoUpdate = autoShadow
    for (const t of [tPosition, tNormal, seen, wheelsSeen, ...sums.map(s => s.target), result, shell, depth, gather, resolve, quad.geometry]) t.dispose()
  }

  for (const { mesh, start, count } of parts) {
    // Four bytes a vertex, the stride GPUs read without repacking.
    const loss = front.slice(start * 4, (start + count) * 4)
    for (let i = 0; i < count; i++) {
      loss[i * 4 + 2] = facing[start + i]
      loss[i * 4 + 3] = 255 - back[(start + i) * 4]
    }
    mesh.geometry.setAttribute('skyLoss', new THREE.BufferAttribute(loss, 4, true))
  }
  return true
}
