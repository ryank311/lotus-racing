// The rectilinear cameras and the Garmin Catalyst's windscreen
// camera share a render target. The Garmin is a very wide lens with visible
// barrel distortion. The scene is drawn through a wider rectilinear camera
// into a texture, then remapped: each output pixel at angle θ from the lens
// axis takes the input pixel at tan θ. θ grows with the distance from the
// centre between rectilinear (k = 0) and equidistant fisheye (k = 1).

import * as THREE from 'three'
import { CameraFinish, type CameraSubject } from './photography'

export interface LensSettings {
  /** Output field of view across the frame, degrees. */
  horizontalFovDeg: number
  /** 0 = rectilinear, 1 = equidistant fisheye. */
  barrel: number
}

// Three keys its shaders on the render target's colour space and tone
// mapping. An XR target opts into the camera's mapping with linear output.
// The reflection and main cameras can then share one program per material.
export function cameraTarget<T extends THREE.WebGLRenderTarget>(target: T): T {
  Object.assign(target, { isXRRenderTarget: true })
  target.texture.colorSpace = THREE.LinearSRGBColorSpace
  return target
}

const vertexShader = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`
const fragmentShader = /* glsl */`
uniform sampler2D tScene;
uniform bool rectilinear;
uniform float aspect;   // width / height of the output
uniform float tanHalf;  // tan(half horizontal FOV of the output's rectilinear part)
uniform float halfFov;  // half horizontal FOV of the output, radians
uniform float barrel;
uniform float tanIn;    // tan(half horizontal FOV of the rendered scene)
varying vec2 vUv;
void main() {
  vec2 uv = vUv;
  if (!rectilinear) {
    // Output position in units of the half width.
    vec2 p = (vUv - 0.5) * 2.0;
    p.y /= aspect;
    float r = length(p);
    float theta = mix(atan(r * tanHalf), r * halfFov, barrel);
    vec2 q = r > 1e-6 ? p / r * (tan(theta) / tanIn) : vec2(0.0);
    q.y *= aspect;
    uv = q * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  }
  gl_FragColor = texture2D(tScene, uv);
  #include <colorspace_fragment>
}
`

export class LensPass {
  private target: THREE.WebGLRenderTarget
  private finish: CameraFinish | null = null
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private screen = new THREE.Scene()
  private screenCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  /** The rectilinear camera the scene is drawn with (wider than the lens). */
  readonly inner = new THREE.PerspectiveCamera()

  constructor() {
    this.inner.userData.garminLens = true
    // Keep the racing line and labels in their own colours. Encode to
    // sRGB in the final pass.
    this.target = cameraTarget(new THREE.WebGLRenderTarget(1, 1, { samples: 4, depthBuffer: true, type: THREE.HalfFloatType }))
    const material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader, depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { tScene: { value: this.target.texture }, rectilinear: { value: false }, aspect: { value: 16 / 9 }, tanHalf: { value: 1 }, halfFov: { value: 1 }, barrel: { value: 0.5 }, tanIn: { value: 1 } },
    })
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
    this.quad.frustumCulled = false
    this.screen.add(this.quad)
  }

  private oversize = 1.1
  private samples = 4
  private packedRGB: boolean | null = null
  private size = new THREE.Vector2()

  /** Drawn size against the screen's and multisampling: less for slower graphics. */
  setQuality(oversize: number, samples: number) {
    this.oversize = oversize
    if (this.samples === samples) return
    this.samples = samples
    this.target.dispose()
    this.target.samples = samples
    if (this.finish) {
      this.finish.dispose()
      this.finish = null
      this.target.depthTexture = null
      this.target.setSize(1, 1)
    }
  }

  private resize(renderer: THREE.WebGLRenderer, scale: number, requested = this.samples) {
    const size = renderer.getDrawingBufferSize(this.size)
    const w = Math.round(size.x * scale), h = Math.round(size.y * scale)
    if (this.packedRGB == null) {
      // Neither screen pass needs destination alpha. Packed float keeps
      // detail in the shadows on a 32-bit target where supported.
      const gl = renderer.getContext() as WebGL2RenderingContext
      this.packedRGB = renderer.extensions.has('EXT_color_buffer_float') &&
        (gl.getInternalformatParameter(gl.RENDERBUFFER, gl.R11F_G11F_B10F, gl.SAMPLES) as Int32Array)?.includes(4)
      if (this.packedRGB) {
        this.target.dispose()
        this.target.texture.type = THREE.UnsignedInt101111Type
        this.target.texture.format = THREE.RGBFormat
      }
    }
    // Four samples for smaller stages. Above 1.5 MP there are already
    // more pixels along an edge and sample storage grows quickly.
    const samples = w * h > 1_500_000 ? Math.min(requested, 2) : requested
    if (this.target.samples !== samples) {
      this.target.dispose()
      this.target.samples = samples
    }
    this.target.setSize(w, h)
  }

  /**
   * Point the inner camera like `view` and widen it to cover the lens's
   * corners (with a little margin).
   */
  configure(view: THREE.PerspectiveCamera, aspect: number, lens: LensSettings) {
    const halfFov = THREE.MathUtils.degToRad(lens.horizontalFovDeg / 2)
    const u = this.quad.material.uniforms
    u.aspect.value = aspect
    u.halfFov.value = halfFov
    u.tanHalf.value = Math.tan(halfFov)
    u.barrel.value = lens.barrel
    const corner = Math.hypot(1, 1 / aspect)
    const cornerTheta = Math.min(THREE.MathUtils.degToRad(80), (1 - lens.barrel) * Math.atan(corner * Math.tan(halfFov)) + lens.barrel * corner * halfFov)
    const tanIn = Math.tan(cornerTheta) / corner * 1.01
    u.tanIn.value = tanIn
    const inner = this.inner
    inner.position.copy(view.position)
    inner.quaternion.copy(view.quaternion)
    inner.aspect = aspect
    inner.fov = THREE.MathUtils.radToDeg(2 * Math.atan(tanIn / aspect))
    inner.near = view.near
    inner.far = view.far
    inner.updateProjectionMatrix()
    inner.updateMatrixWorld()
  }

  /**
   * Compile the programs of `object` (default: the whole scene) in `scene`
   * for this pass without drawing (and the pass's own), in parallel where the
   * browser can. three keys a material's program on the colour space of the
   * target it draws into, and this one's is linear: the screen's programs do
   * not serve it, so the first frame through the lens would compile every
   * material again while the page waits.
   */
  compile(renderer: THREE.WebGLRenderer, scene: THREE.Scene, object: THREE.Object3D = scene): Promise<unknown> {
    const before = renderer.getRenderTarget()
    let programs: Promise<unknown>
    renderer.setRenderTarget(this.target)
    try { programs = renderer.compileAsync(object, this.inner, scene) } finally { renderer.setRenderTarget(before) }
    return Promise.all([programs, renderer.compileAsync(this.screen, this.screenCamera)])
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera = this.inner) {
    // Desktop Auto may drop a graphics level mid-lap. Keep the same
    // shader programs, skipping lens distortion and the High effects.
    const plain = camera !== this.inner
    this.quad.material.uniforms.rectilinear.value = plain
    // A little over the screen's resolution: the lens magnifies the middle
    // (by about 1.6 at 120°, so 1.1 × leaves it 1.45: soft, as the camera is).
    this.resize(renderer, plain ? 1 : this.oversize, plain ? 2 : this.samples)
    renderer.setRenderTarget(this.target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    renderer.render(this.screen, this.screenCamera)
  }

  /** High, rectilinear cameras. Share the Garmin target and its programs. */
  renderCamera(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, subject: CameraSubject, shutter: number, trackside: boolean) {
    if (!this.finish) {
      this.target.dispose()
      this.target.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType)
      this.finish = new CameraFinish()
    }
    this.resize(renderer, 1)
    renderer.setRenderTarget(this.target)
    renderer.render(scene, camera)
    this.finish.render(renderer, this.target, camera, subject, shutter, trackside)
  }

  dispose() {
    this.finish?.dispose()
    this.target.dispose()
    this.quad.geometry.dispose()
    this.quad.material.dispose()
  }
}
