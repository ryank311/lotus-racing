// Photographic finish for High. The scene has already been lit and tone
// mapped into the linear target used by the lens. Preserve the centre of
// the frame for the car, the racing line and the coaching marks.
import * as THREE from 'three'
import type { LapPose } from './lapPath'
import type { CarMotion } from './motion'

export interface CameraSubject {
  root: THREE.Object3D
  pose: LapPose
  motion: CarMotion | null
}

const VERTEX = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`

// Quarter-resolution highlight buffer. Filter bright samples before
// reducing, so a small glint can light up the nearby pixels.
const HIGHLIGHTS = /* glsl */`
  varying vec2 vUv;
  uniform sampler2D tFrame;
  uniform vec2 pixel;
  vec3 bright(vec2 at) {
    vec3 c = texture2D(tFrame, at).rgb;
    float peak = max(c.r, max(c.g, c.b));
    return c * smoothstep(0.51, 0.98, max(dot(c, vec3(0.27, 0.62, 0.11)), peak * 0.51));
  }
  void main() {
    gl_FragColor = vec4((bright(vUv + pixel) + bright(vUv - pixel)
      + bright(vUv + vec2(pixel.x, -pixel.y)) + bright(vUv + vec2(-pixel.x, pixel.y))) * 0.25, 1.0);
  }
`

const FINISH = /* glsl */`
  varying vec2 vUv;
  uniform sampler2D tFrame;
  uniform sampler2D tDepth;
  uniform sampler2D tBright;
  uniform vec2 tanHalf;
  uniform vec2 clip;
  uniform vec3 travel;
  uniform vec3 car;
  uniform vec2 pixel;
  uniform bool trackside;
  uniform bool rolling;
  uniform vec4 hub[4];
  uniform vec3 axle[4];

  // Positive eye-space distance along the optical axis, metres.
  float depthAt(vec2 uv) {
    float d = texture2D(tDepth, uv).r;
    #ifdef USE_REVERSED_DEPTH_BUFFER
      return clip.x * clip.y / (clip.x + d * (clip.y - clip.x));
    #elif defined(USE_LOGARITHMIC_DEPTH_BUFFER)
      return exp2(d * log2(clip.y + 1.0)) - 1.0;
    #else
      return clip.x * clip.y / (clip.y + d * (clip.x - clip.y));
    #endif
  }

  vec3 eye(vec2 uv) {
    return vec3((uv * 2.0 - 1.0) * tanHalf, -1.0) * depthAt(uv);
  }

  // Short-range screen-space ambient occlusion. A two-turn spiral and a
  // surface normal from depth gradients pick out creases and contacts,
  // rejecting geometry too far away to shade this point.
  float contact(vec3 p, vec3 n) {
    float z = -p.z;
    if (z > 70.0 || z < 0.18) return 1.0;
    float radius = min(1.4, 0.16 + z * 0.034);
    vec2 scale = min(0.067, 0.5 * radius / (z * tanHalf.y)) * vec2(tanHalf.y / tanHalf.x, 1.0);
    vec2 ray = vec2(0.95394, 0.3);
    float total = 0.0;
    for (int i = 0; i < 10; ++i) {
      float fraction = (float(i) + 0.75) / 10.0;
      vec3 v = eye(vUv + ray * scale * fraction * fraction) - p;
      float d2 = dot(v, v);
      float cosine = dot(n, v) * inversesqrt(d2 + 0.000002);
      total += max(0.0, cosine - 0.11) / (1.0 + 3.0 * d2 / (radius * radius));
      ray = mat2(-0.73737, 0.67549, -0.67549, -0.73737) * ray;
    }
    return 1.0 - min(0.44, total * 0.137) * (1.0 - smoothstep(35.0, 70.0, z));
  }

  vec3 glow(vec2 uv, float mip) {
    vec2 q = pixel * exp2(mip) * 2.0;
    return (textureLod(tBright, uv + q, mip).rgb + textureLod(tBright, uv - q, mip).rgb
      + textureLod(tBright, uv + vec2(-q.x, q.y), mip).rgb + textureLod(tBright, uv + vec2(q.x, -q.y), mip).rgb) * 0.25;
  }

  // Sweep the spokes about the steered axle over the shutter interval.
  // Depth and the finite thickness of the wheel keep the bodywork sharp.
  vec3 spin(vec3 c, vec3 p) {
    for (int i = 0; i < 4; i++) {
      vec3 d = p - hub[i].xyz;
      float r = hub[i].w;
      float x = dot(d, axle[i]);
      vec3 radial = d - x * axle[i];
      if (abs(x) > r * 0.5 || length(radial) > r * 0.93) continue;
      float weight = smoothstep(0.18, 0.45, abs(dot(axle[i], normalize(p))))
                   * (1.0 - smoothstep(0.78, 0.93, length(radial) / r));
      if (weight <= 0.0) return c;
      vec3 tangent = cross(axle[i], radial);
      float angle = min(1.4, length(travel) / r);
      vec3 sum = c;
      for (int j = -4; j <= 4; j++) {
        if (j == 0) continue;
        float a = angle * (float(j) / 9.0);
        vec3 q = p + (cos(a) - 1.0) * radial + sin(a) * tangent;
        sum += texture2D(tFrame, 0.5 - 0.5 * q.xy / (q.z * tanHalf)).rgb;
      }
      return mix(c, sum / 9.0, weight);
    }
    return c;
  }

  // Thin lens focused on the car, 20 mm vertical gate at f/4. Defocus
  // grows with focal length, so this matters most on a distant approach.
  vec3 followFocus(vec3 c, vec3 p, vec2 screen) {
    float focus = max(1.0, -car.z);
    float focal = 0.010 / tanHalf.y;
    float radius = 0.5 * focal * focal / (0.020 * 4.0 * pixel.y * (focus - focal))
                 * max(0.0, abs(p.z + focus) - 1.5) / max(0.1, -p.z);
    // The camera is stationary. Its pan and zoom carry the background
    // across the sensor while the car stays sharp.
    vec2 pan = (travel.xy - screen * tanHalf * travel.z * 0.8) / (focus * tanHalf * 2.0);
    float px = length(pan / pixel);
    pan *= min(1.0, 16.0 / max(px, 0.01)) * smoothstep(2.5, 3.4, distance(car, p));
    if (radius < 0.65 && length(pan / pixel) < 1.0) return c;
    vec2 ray = vec2(0.95, 0.312) * min(5.0, radius);
    for (int i = 0; i < 10; ++i) {
      float t = (float(i) + 0.5) / 10.0;
      c += texture2D(tFrame, vUv + ray * pixel * sqrt(t) + (t - 0.5) * pan).rgb;
      ray = mat2(-0.73737, 0.67549, -0.67549, -0.73737) * ray;
    }
    return c / 11.0;
  }

  void main() {
    vec3 p = eye(vUv);
    vec3 n = normalize(cross(dFdx(p), dFdy(p)) + vec3(0.0, 0.0, 1e-10));
    vec2 screen = vUv * 2.0 - 1.0;
    float r2 = dot(screen, screen);
    vec3 c = texture2D(tFrame, vUv).rgb;
    if (rolling && distance(car, p) < 3.0) c = spin(c, p);
    // The short shutter is only open during playback. Project the camera
    // travel into each pixel at its depth and ignore the following car.
    if (trackside) {
      c = followFocus(c, p, screen);
    } else if (r2 > 0.1 && -p.z > 1.9 && -p.z < 90.0 && dot(travel, travel) > 0.0 && distance(car, p) > 2.6) {
      vec2 velocity = (travel.xy - p.xy * (travel.z / p.z)) / (-p.z * tanHalf * 2.0);
      float px = length(velocity / pixel);
      vec2 smear = velocity * min(1.0, 8.0 / max(px, 0.01)) * smoothstep(0.1, 0.64, r2);
      c += texture2D(tFrame, vUv - smear * 0.4).rgb + texture2D(tFrame, vUv + smear * 0.4).rgb;
      c += texture2D(tFrame, vUv - smear * 0.2).rgb + texture2D(tFrame, vUv + smear * 0.2).rgb;
      c *= 0.2;
    }
    c *= contact(p, n);
    vec3 halo = glow(vUv, 1.25) * 0.11 + glow(vUv, 3.5) * 0.075 + glow(vUv, 5.4) * 0.035;
    c += halo * (1.0 - c);
    // Natural falloff toward the lens corners.
    c *= 1.025 - 0.115 * r2;
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }
`

export class CameraFinish {
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private bright = new THREE.WebGLRenderTarget(1, 1, {
    depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
  })
  private uniforms = {
    tFrame: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.DepthTexture | null },
    tBright: { value: this.bright.texture },
    pixel: { value: new THREE.Vector2() },
    clip: { value: new THREE.Vector2() },
    tanHalf: { value: new THREE.Vector2() },
    travel: { value: new THREE.Vector3() },
    car: { value: new THREE.Vector3() },
    trackside: { value: false },
    rolling: { value: false },
    hub: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
    axle: { value: Array.from({ length: 4 }, () => new THREE.Vector3()) },
  }
  private pass(fragmentShader: string) {
    return new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader, uniforms: this.uniforms,
      depthTest: false, depthWrite: false, toneMapped: false,
    })
  }
  private threshold = this.pass(HIGHLIGHTS)
  private finish = this.pass(FINISH)
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.threshold)

  render(renderer: THREE.WebGLRenderer, frame: THREE.WebGLRenderTarget, view: THREE.PerspectiveCamera, subject: CameraSubject, shutter: number, trackside: boolean) {
    const { width, height } = frame
    const u = this.uniforms
    u.tFrame.value = frame.texture
    u.tDepth.value = frame.depthTexture
    u.pixel.value.set(1 / width, 1 / height)
    u.clip.value.set(view.near, view.far)
    u.tanHalf.value.set(1 / view.projectionMatrix.elements[0], 1 / view.projectionMatrix.elements[5])
    const { root, pose, motion } = subject
    u.car.value.copy(root.position).applyMatrix4(view.matrixWorldInverse)
    u.trackside.value = trackside
    u.rolling.value = false
    u.travel.value.set(0, 0, 0)
    if (shutter > 0 && pose.speedMps > 0) {
      u.travel.value.set(pose.fx, 0, pose.fz).transformDirection(view.matrixWorldInverse).multiplyScalar(shutter * pose.speedMps)
      if (motion?.enabled && root.visible && u.car.value.length() > 2.5) {
        u.rolling.value = true
        for (let i = 0; i < 4; i++) motion.wheelInView(i, view.matrixWorldInverse, u.hub.value[i], u.axle.value[i])
      }
    }
    this.bright.setSize(Math.ceil(width / 4), Math.ceil(height / 4))
    this.quad.material = this.threshold
    renderer.setRenderTarget(this.bright)
    renderer.render(this.quad, this.camera)
    this.quad.material = this.finish
    renderer.setRenderTarget(null)
    renderer.render(this.quad, this.camera)
  }

  dispose() {
    this.bright.dispose()
    this.quad.geometry.dispose()
    this.threshold.dispose()
    this.finish.dispose()
  }
}
