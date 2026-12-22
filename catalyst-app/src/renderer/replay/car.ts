// The car: an uploaded .glb fitted into the car frame (+y up, +z forward,
// +x the driver's left), or a generic track car from the preset's
// dimensions. The ghost is the same shape in translucent cyan.

import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { CarModelFit, CarPreset } from '../../shared/replay'
export { buildPlaceholder } from './coupe'
import { fittedTextures, replayProfile } from './budget'
import { parseGltf } from './ktx2'

export async function parseGlb(buffer: ArrayBuffer): Promise<THREE.Group> {
  const loader = new GLTFLoader()
  // On a constrained device the images decode at most this size (budget.ts): a 4096² livery is 85 MB on the GPU.
  // KTX2 textures are capped the same, by their mip levels (ktx2.ts).
  const { textureMax, decodeConcurrency } = replayProfile()
  if (Number.isFinite(textureMax.car)) loader.register(parser => fittedTextures(parser, textureMax.car, decodeConcurrency))
  const gltf = await parseGltf(loader, buffer, textureMax.car)
  const root = gltf.scene
  root.traverse(object => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh) return
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const m = material as THREE.MeshPhysicalMaterial
      // Door numbers, stripes and trim are often viewed almost edge-on.
      // Three caps this at the device's supported maximum on upload.
      if (m.map) m.map.anisotropy = Math.max(m.map.anisotropy, Number.isFinite(textureMax.car) ? 2 : 8)
      const glass = m.transmission > 0 || (m.transparent && /glass|window|windscreen|windshield/i.test(`${m.name} ${mesh.name}`))
      if (!glass) {
        // Game exports often shine tyres as half metal. Rubber is a dull
        // dielectric that returns some 4 % of the light.
        if (/ty(?:re|er)|tire(?!d)|rubber/i.test(m.name) && 'metalness' in m) {
          m.metalness = 0
          m.metalnessMap = null
          m.roughness = m.roughnessMap ? 1 : Math.max(m.roughness, 0.88)
          if (!m.map) m.color.setScalar(THREE.MathUtils.clamp(m.color.g, 0.026, 0.045))
        }
        // Some models export the entire dashboard and wheel as a blended
        // cutout. Without depth writes the column shows through the rim
        // and the front of the dash disappears behind its back face.
        if (m.transparent && m.opacity === 1 && !m.alphaMap &&
            /^(interior|cockpit|steering.?wheel)([_. -]?(tiled|trim))?$/i.test(m.name)) {
          m.transparent = false
          m.depthWrite = true
          m.alphaTest = Math.max(m.alphaTest, 0.35)
        }
        continue
      }
      // Glass by transmission costs a second render of the whole scene each
      // frame; plain transparency looks the same at this size. Light, fairly
      // opaque glass fogs the driver's view, so it is tinted and thinned.
      m.userData.replayGlass = true
      m.transmission = 0
      m.transparent = true
      m.opacity = Math.min(m.opacity, 0.22)
      m.depthWrite = false
      // Some exports fake a reflective pane with metal. A metal mirrors the whole view.
      m.metalness = 0
      m.metalnessMap = null
      // Clear or grey glass scatters next to nothing. Coloured lamp lenses keep their colour.
      const { r, g, b } = m.color
      if (Math.max(r, g, b) - Math.min(r, g, b) < 0.15 && g > 0.03) m.color.setScalar(0.03)
    }
  })
  return root
}

/**
 * Wraps a model so its nose points +z, its wheels sit on y = 0, it is
 * centred on x/z and its length is fit.lengthM. Refit by calling again.
 */
export function applyFit(fitted: THREE.Group, fit: CarModelFit) {
  const yawGroup = fitted.children[0] as THREE.Group
  fitted.position.set(0, 0, 0)
  fitted.scale.setScalar(1)
  fitted.rotation.set(0, 0, 0)
  yawGroup.rotation.set(0, fit.yawDeg * Math.PI / 180, 0)
  fitted.updateMatrixWorld(true)
  // The bounds relative to the fitted group (it may already sit in a scene).
  const inverse = fitted.matrixWorld.clone().invert()
  const box = new THREE.Box3()
  yawGroup.traverse(object => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh || !mesh.geometry) return
    mesh.geometry.computeBoundingBox()
    const local = mesh.geometry.boundingBox!.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, mesh.matrixWorld))
    box.union(local)
  })
  if (box.isEmpty()) return
  const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3())
  const s = fit.lengthM / Math.max(1e-6, size.z)
  fitted.scale.setScalar(s)
  fitted.position.set(-centre.x * s + fit.offsetM[0], -box.min.y * s + fit.offsetM[1], -centre.z * s + fit.offsetM[2])
}

export function fittedModel(model: THREE.Object3D, fit: CarModelFit): THREE.Group {
  const fitted = new THREE.Group(), yawGroup = new THREE.Group()
  fitted.name = 'fitted-model'
  yawGroup.add(model)
  fitted.add(yawGroup)
  applyFit(fitted, fit)
  return fitted
}

/** Model length, width and height after fitting (metres). */
export function fittedSize(fitted: THREE.Object3D): THREE.Vector3 {
  const parent = fitted.parent
  fitted.removeFromParent()
  fitted.updateMatrixWorld(true)
  const size = new THREE.Box3().setFromObject(fitted).getSize(new THREE.Vector3())
  parent?.add(fitted)
  return size
}

export function ghostMaterial(color: THREE.ColorRepresentation): THREE.Material {
  return new THREE.MeshLambertMaterial({ color, transparent: true, opacity: 0.38, emissive: new THREE.Color(color).multiplyScalar(0.35) })
}

/**
 * Another driver's car is drawn solid, like a real car; a faint glow of its
 * colour over the paint (strength 0: none) tells it from yours. Materials
 * that light themselves (lamps) keep their own glow.
 */
export function tintCar(root: THREE.Object3D, color: THREE.ColorRepresentation, strength: number) {
  const tint = new THREE.Color(color).multiplyScalar(strength)
  root.traverse(object => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh) return
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const m = material as THREE.MeshStandardMaterial
      if (!m.isMeshStandardMaterial || m.emissiveMap || m.transparent) continue
      const base = (m.userData.baseEmissive ??= m.emissive.clone()) as THREE.Color
      m.emissive.copy(base).add(tint)
    }
  })
}

/**
 * A name tag over a car (another driver's): a pill in their colour, the
 * same size on screen however far away, drawn over everything so it marks
 * the car through trees and from the seat. Its bottom edge sits at the
 * sprite's position.
 */
export function nameTag(text: string, color: THREE.ColorRepresentation): THREE.Sprite {
  const ratio = 2, fontPx = 26 * ratio, padX = 16 * ratio, dot = 9 * ratio, pointer = 9 * ratio
  const canvas = document.createElement('canvas')
  const g = canvas.getContext('2d')!
  const font = `600 ${fontPx}px system-ui, -apple-system, "Segoe UI", sans-serif`
  g.font = font
  const label = text.length > 24 ? `${text.slice(0, 23)}…` : text
  const width = Math.ceil(padX * 2 + dot + 10 * ratio + g.measureText(label).width), pill = Math.round(fontPx * 1.55)
  canvas.width = width + 4; canvas.height = pill + pointer + 4
  const css = `#${new THREE.Color(color).getHexString()}`
  g.font = font
  g.fillStyle = 'rgba(10, 10, 12, 0.82)'
  g.strokeStyle = css
  g.lineWidth = 2 * ratio
  g.beginPath()
  g.roundRect(2, 2, width, pill, pill / 2)
  g.moveTo(2 + width / 2 - pointer, 2 + pill)
  g.lineTo(2 + width / 2, 2 + pill + pointer)
  g.lineTo(2 + width / 2 + pointer, 2 + pill)
  g.fill(); g.stroke()
  g.fillStyle = css
  g.beginPath(); g.arc(2 + padX + dot / 2, 2 + pill / 2, dot / 2, 0, Math.PI * 2); g.fill()
  g.fillStyle = '#f2f2f4'
  g.textBaseline = 'middle'
  g.fillText(label, 2 + padX + dot + 10 * ratio, 2 + pill / 2 + ratio)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, sizeAttenuation: false, fog: false })
  const sprite = new THREE.Sprite(material)
  sprite.center.set(0.5, 0)
  // About 4% of the view's height.
  const h = 0.042
  sprite.scale.set(h * canvas.width / canvas.height, h, 1)
  sprite.renderOrder = 10
  sprite.name = 'name-tag'
  return sprite
}

/** A copy sharing geometry, in one translucent material. */
export function ghostCopy(model: THREE.Object3D, material: THREE.Material): THREE.Object3D {
  const copy = model.clone(true)
  copy.traverse(object => {
    const mesh = object as THREE.Mesh
    if (mesh.isMesh) { mesh.material = material; mesh.renderOrder = 3 }
  })
  return copy
}

// The Garage has a level floor. In the replay, contact.ts shades the
// actual track and kerb geometry under each moving wheel.
export function blobShadow(lengthM: number, widthM: number) {
  const geometry = new THREE.PlaneGeometry(widthM * 1.65, lengthM * 1.36)
  geometry.rotateX(-Math.PI / 2)
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    uniforms: { axle: { value: 0.6 } },
    vertexShader: /* glsl */`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vFoot;
      void main() {
        vFoot = (uv - 0.5) * vec2(3.30, 2.72);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: /* glsl */`
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float axle;
      varying vec2 vFoot;
      void main() {
        #include <logdepthbuf_fragment>
        vec2 p = abs(vFoot);
        vec2 d = max(p - vec2(0.66, 0.69), 0.0) * vec2(2.1, 2.95);
        float body = 0.84 * exp(-1.6 * dot(d, d));
        vec2 tyre = (p - vec2(0.86, axle)) * vec2(4.4, 8.4);
        float contact = 0.94 * exp(-dot(tyre, tyre));
        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0 - (1.0 - body) * (1.0 - contact));
      }
    `,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.y = 0.032
  mesh.renderOrder = 1
  mesh.name = 'shadow'
  return mesh
}

export function fitShadow(shadow: ReturnType<typeof blobShadow>, preset: CarPreset) {
  shadow.scale.set(preset.widthM / 1.8, 1, preset.lengthM / 4)
  shadow.material.uniforms.axle.value = preset.wheelbaseM / preset.lengthM
}

/** Frees every geometry, material and texture under an object. */
export function disposeObject(root: THREE.Object3D) {
  const materials = new Set<THREE.Material>()
  root.traverse(object => {
    const mesh = object as THREE.Mesh
    if (mesh.geometry) mesh.geometry.dispose()
    if (mesh.material) for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(m)
  })
  for (const material of materials) {
    for (const value of Object.values(material)) if (value && (value as THREE.Texture).isTexture) (value as THREE.Texture).dispose()
    material.dispose()
  }
}
