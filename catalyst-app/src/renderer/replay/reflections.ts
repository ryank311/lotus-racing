// Local reflections supplement the filtered sky (atmosphere.ts). The cube
// sees the track, its surroundings and foliage. From the seat a rear-facing
// capture gives the mirrors more resolution and can see the other car.
// The wet road sees solid cars and trackside objects.
import * as THREE from 'three'
import { CAR_LAYER, WORLD_LAYER } from './shadows'
import { cameraTarget } from './lens'

// Reflection cameras need scene radiance, before the lens response.
export const REFLECTION_CAPTURE = { value: false }

/** The actual road in the bodywork and mirrors, without HUD or racing lines. */
const SURFACE_LAYER = 4

export function markReflectors(root: THREE.Object3D) {
  root.traverse(object => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh) return
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
    const kind = material.userData.surfaceKind
    if (mesh.name !== 'ground' && ['road', 'ground', 'kerb', 'paint'].includes(kind)) mesh.layers.enable(SURFACE_LAYER)
  })
}

export const VEHICLE_UNIFORMS = {
  uTrack: { value: null as THREE.Texture | null },
  uTrackReady: { value: false },
  uInCabin: { value: false },
  uGlassFromWorld: { value: new THREE.Matrix4() },
  uAirflow: { value: 0 },
  uRear: { value: null as THREE.Texture | null },
  uRearReady: { value: false },
  uRearVP: { value: new THREE.Matrix4() },
  uRearCenter: { value: Array.from({ length: 3 }, () => new THREE.Vector4(0, 0, 0, 0)) },
  uRearNormal: { value: Array.from({ length: 3 }, () => new THREE.Vector3()) },
}

// Some imports combine the inside mirror with all the other chrome trim.
// Look for broad rear-facing panels in the centre and on either side.
// Leave unrecognised materials as authored.
export function rearViewsOf(car: THREE.Object3D): (THREE.Vector4 | null)[] {
  car.updateWorldMatrix(true, true)
  const inverse = car.matrixWorld.clone().invert()
  const local = new THREE.Matrix4(), point = new THREE.Vector3(), normal = new THREE.Vector3()
  const views: (THREE.Vector4 | null)[] = [null, null, null]
  car.traverse(object => {
    const mesh = object as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    if (!mesh.isMesh || !mesh.material.isMeshStandardMaterial || mesh.material.metalness < 0.45 ||
        !/mirror|chrome|rear.?view/i.test(mesh.name + ' ' + mesh.material.name)) return
    const { position, normal: normals } = mesh.geometry.attributes
    if (!position || !normals) return
    // Bound each mesh independently. A wing mirror often sits next to
    // chrome trim on the body, and the two must not grow one shared box.
    const panels = [new THREE.Box3(), new THREE.Box3(), new THREE.Box3()]
    local.multiplyMatrices(inverse, mesh.matrixWorld)
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i).applyMatrix4(local)
      const side = Math.abs(point.x) > 0.55
      if ((!side && Math.abs(point.x) > 0.23) || point.y < (side ? 0.48 : 0.76) || point.z < -0.15 || point.z > 0.85) continue
      normal.fromBufferAttribute(normals, i).transformDirection(local)
      if (normal.z > (side ? -0.38 : -0.8)) continue
      panels[side ? point.x > 0 ? 1 : 2 : 0].expandByPoint(point)
    }
    panels.forEach((box, i) => {
      const size = box.getSize(point)
      const width = Math.hypot(size.x, size.z)
      if (width < 0.09 || width > 0.36 || size.y < 0.02 || width < (i ? 1.1 : 2.2) * size.y || size.z > 0.14) return
      const radius = size.length() * 0.53
      const center = box.getCenter(point)
      if (i && Math.abs(center.x) < Math.abs(views[i]?.x ?? 0)) return
      mesh.material.userData.replayMirror = true
      views[i] = new THREE.Vector4(center.x, center.y, center.z, radius)
    })
  })
  return views
}

export const PAVEMENT_UNIFORMS = {
  uMirror: { value: null as THREE.Texture | null },
  uMirrorReady: { value: false },
  uMirrorVP: { value: new THREE.Matrix4() },
  uMirrorPlane: { value: new THREE.Vector4() },
}

// Reflected eye and orientation about the car's contact plane. Inverting
// the reflected up vector keeps the basis right handed. Projecting each
// road fragment by this camera also accounts for that vertical flip.
export function mirrorView(view: THREE.PerspectiveCamera, car: THREE.Object3D, mirror: THREE.PerspectiveCamera, plane: THREE.Vector4) {
  const n = new THREE.Vector3(0, 1, 0).applyQuaternion(car.quaternion)
  const d = -n.dot(car.position)
  plane.set(n.x, n.y, n.z, d)
  const height = n.dot(view.position) + d
  if (height < 0.04 || height > 45) return false
  mirror.copy(view, false)
  mirror.position.addScaledVector(n, -2 * height)
  mirror.up.set(0, 1, 0).applyQuaternion(view.quaternion).reflect(n).negate()
  mirror.lookAt(view.getWorldDirection(new THREE.Vector3()).reflect(n).add(mirror.position))
  mirror.near = 0.12
  mirror.far = 240
  mirror.updateProjectionMatrix()
  mirror.layers.set(WORLD_LAYER)
  mirror.layers.enable(CAR_LAYER)
  return true
}

const FILTER = { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, type: THREE.HalfFloatType }
// Update all six faces on initial load and jumps. In motion one per frame,
// alternating the horizon with an occasional overhead pass under bridges.
const FACES = [0, 4, 1, 5, 2, 0, 4, 1, 5, 3]

export class TrackReflections {
  rearViews: (THREE.Vector4 | null)[] = []
  private center = new THREE.Vector3()
  private rear = new THREE.Vector3()
  private behind = new THREE.PerspectiveCamera(43, 2.25, 1.95, 360)
  private back: THREE.WebGLRenderTarget | null = null
  private probe: THREE.CubeCamera | null = null
  private face = 0
  private dirty = true
  private mirror = new THREE.PerspectiveCamera()
  private road: THREE.WebGLRenderTarget | null = null
  private clear = new THREE.Color()

  invalidate() { this.dirty = true }

  private renderRear(renderer: THREE.WebGLRenderer, scene: THREE.Scene, view: THREE.PerspectiveCamera, car: THREE.Object3D, sway?: THREE.Matrix4) {
    const u = VEHICLE_UNIFORMS, camera = this.behind
    this.back ??= cameraTarget(new THREE.WebGLRenderTarget(720, 320, FILTER))
    camera.position.set(0, 1, 0).applyQuaternion(car.quaternion).add(car.position)
    camera.quaternion.copy(car.quaternion)
    camera.layers.set(WORLD_LAYER)
    camera.layers.enable(SURFACE_LAYER)
    camera.layers.enable(CAR_LAYER)
    // The rival can use the same shader. Never bind a texture while it
    // is attached to the framebuffer, even behind a disabled branch.
    u.uRear.value = null
    u.uTrackReady.value = false
    car.visible = false
    try {
      renderer.setRenderTarget(this.back)
      renderer.render(scene, camera)
    } finally { car.visible = true }
    u.uRearVP.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    u.uRear.value = this.back.texture
    u.uRearReady.value = true
    // Aim the centre mirror down the lane and each door mirror slightly
    // outwards. The normal bisects the rays to the eye and the road.
    for (let i = 0; i < 3; i++) {
      const panel = this.rearViews[i]
      u.uRearCenter.value[i].w = 0
      if (!panel) continue
      const { x, y, z, w } = panel
      // The panel moves with the sprung body under braking and cornering.
      this.center.set(x, y, z)
      if (sway) this.center.applyMatrix4(sway)
      this.center.applyQuaternion(car.quaternion).add(car.position)
      this.rear.set(i ? Math.sign(x) * 0.15 : 0, -0.018, -1).applyQuaternion(car.quaternion).normalize()
      u.uRearCenter.value[i].set(this.center.x, this.center.y, this.center.z, w)
      u.uRearNormal.value[i].subVectors(view.position, this.center).normalize().add(this.rear).normalize()
    }
  }

  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, view: THREE.PerspectiveCamera, car: THREE.Object3D, wetness: number, cabin: 'driver' | 'garmin' | null, enabled: boolean, sway?: THREE.Matrix4) {
    VEHICLE_UNIFORMS.uInCabin.value = !!cabin
    VEHICLE_UNIFORMS.uRearReady.value = false
    if (!enabled || !car.visible) {
      if (this.probe || this.back) this.dispose()
      return
    }
    const driver = cabin === 'driver'
    if (!driver && !this.probe) {
      this.probe = new THREE.CubeCamera(0.35, 220, cameraTarget(new THREE.WebGLCubeRenderTarget(128, FILTER)))
      this.probe.layers.set(WORLD_LAYER)
      this.probe.layers.enable(SURFACE_LAYER)
    }
    const probe = this.probe
    const distance = probe ? Math.hypot(car.position.x - probe.position.x, car.position.z - probe.position.z) : 0
    const reflectRoad = wetness > 0.25 && mirrorView(view, car, this.mirror, PAVEMENT_UNIFORMS.uMirrorPlane.value)
    PAVEMENT_UNIFORMS.uMirrorReady.value = false
    if (!driver && !this.dirty && distance < 0.14 && !reflectRoad) return

    const oldTarget = renderer.getRenderTarget()
    const oldFace = renderer.getActiveCubeFace(), oldMip = renderer.getActiveMipmapLevel()
    const autoShadow = renderer.shadowMap.autoUpdate
    const alpha = renderer.getClearAlpha()
    renderer.getClearColor(this.clear)
    // Transparent pixels keep the prefiltered sky and distant landscape.
    renderer.setClearColor(0, 0)
    renderer.shadowMap.autoUpdate = false
    REFLECTION_CAPTURE.value = true
    try {
      if (driver) {
        this.renderRear(renderer, scene, view, car, sway)
        this.dirty = true
      } else if (probe && (this.dirty || distance >= 0.14)) {
        probe.position.copy(car.position)
        probe.position.y += 0.95
        if (this.dirty || distance > 8) {
          probe.update(renderer, scene)
          this.face = 0
          this.dirty = false
        } else {
          probe.updateMatrixWorld()
          const face = FACES[this.face++ % FACES.length]
          renderer.setRenderTarget(probe.renderTarget, face)
          renderer.render(scene, probe.children[face] as THREE.Camera)
        }
        VEHICLE_UNIFORMS.uTrack.value = probe.renderTarget.texture
        VEHICLE_UNIFORMS.uTrackReady.value = true
      }

      if (reflectRoad) {
        this.road ??= cameraTarget(new THREE.WebGLRenderTarget(512, 288, FILTER))
        renderer.setRenderTarget(this.road)
        renderer.render(scene, this.mirror)
        const u = PAVEMENT_UNIFORMS
        u.uMirrorVP.value.multiplyMatrices(this.mirror.projectionMatrix, this.mirror.matrixWorldInverse)
        u.uMirror.value = this.road.texture
        u.uMirrorReady.value = true
      }
    } finally {
      REFLECTION_CAPTURE.value = false
      renderer.setRenderTarget(oldTarget, oldFace, oldMip)
      renderer.shadowMap.autoUpdate = autoShadow
      renderer.setClearColor(this.clear, alpha)
    }
  }

  dispose() {
    this.back?.dispose()
    this.back = null
    this.probe?.renderTarget.dispose()
    this.probe = null
    this.road?.dispose()
    this.road = null
    this.dirty = true
    VEHICLE_UNIFORMS.uTrack.value = null
    VEHICLE_UNIFORMS.uTrackReady.value = false
    VEHICLE_UNIFORMS.uRear.value = null
    VEHICLE_UNIFORMS.uRearReady.value = false
    PAVEMENT_UNIFORMS.uMirror.value = null
    PAVEMENT_UNIFORMS.uMirrorReady.value = false
  }
}
