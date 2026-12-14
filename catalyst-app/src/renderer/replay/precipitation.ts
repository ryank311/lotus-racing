// Drops and tyre spray are analytic functions of lap time. Pausing freezes
// them, and a seek needs no particle history or simulation warm-up.
import * as THREE from 'three'
import type { CarPreset } from '../../shared/replay'
import type { LapPose } from './lapPath'
import { WORLD_UNIFORMS } from './surfaces'
import type { Look } from './weather'

interface Emitter {
  root: THREE.Object3D
  pose: LapPose
  preset: CarPreset | null
}

const VERTEX = /* glsl */`
  #include <common>
  #include <logdepthbuf_pars_vertex>
  uniform float uTime;
  uniform vec2 uBreeze;
  varying vec2 vCoord;
  varying float vAlpha;
  // Identical per-instance seed for all vertices of a billboard.
  vec3 seed3(float i) {
    vec3 p = fract(i * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.xxy + p.yzz) * p.zyx);
  }
`

const RAIN = /* glsl */`
  uniform vec3 uTravel;
  uniform float uRain;
  void main() {
    vec3 seed = seed3(float(gl_InstanceID) + 1.0);
    vec3 box = vec3(27.0, 16.0, 27.0);
    vec3 fall = vec3(uBreeze.x * 0.65, -6.5 - 3.2 * seed.z, uBreeze.y * 0.65);
    // Wrap the shower *around* the eye, keeping the trajectories fixed
    // in the world. Camera velocity contributes to the shutter streak.
    vec3 rel = (fract(seed + (fall * uTime - cameraPosition) / box + 0.5) - 0.5) * box;
    vec3 p = mat3(viewMatrix) * rel;
    vec3 streak = mat3(viewMatrix) * (fall - uTravel) * 0.008;
    vec2 slope = streak.xy + p.xy * streak.z / max(0.2, -p.z);
    vec2 across = normalize(vec2(-slope.y, slope.x) + 1e-6);
    vCoord = position.xy * 2.0;
    float dist = length(rel);
    vAlpha = uRain * (0.17 + 0.34 * seed.y) * smoothstep(1.65, 3.5, dist)
           * (1.0 - smoothstep(5.0, 13.0, dist)) * (1.0 - smoothstep(0.08, 0.5, length(slope)) * 0.78);
    p += streak * position.y;
    p.xy += across * position.x * (0.002 + 0.0022 * abs(p.z));
    gl_Position = projectionMatrix * vec4(p, 1.0);
    #include <logdepthbuf_vertex>
  }
`

// One even distribution of ages per wheel. The fading spray can fill the
// frame in chase view, so reject invisible particles before rasterisation.
const PAIRS = 48
const SPRAY = /* glsl */`
  uniform vec2 uAxle;
  uniform float uSpeed;
  uniform float uCurve;
  uniform float uWet;
  varying vec2 vNoise;
  void main() {
    vec3 seed = seed3(float(gl_InstanceID) + 13.0);
    float side = float(gl_InstanceID % 2) * 2.0 - 1.0;
    float speed = smoothstep(5.0, 40.0, uSpeed);
    // Stratified emission avoids clumps and gaps. A droplet stays
    // suspended for a little over a quarter second before settling.
    float age = fract(uTime * 3.6 + (float(gl_InstanceID / 2) + seed.z) / ${PAIRS}.0);
    float t = age / 3.6;
    // Rolling fan of mist from each rear contact patch. The car outruns
    // the airborne water, so its trail length scales with road speed.
    float travel = min(15.0, uSpeed * 0.23) * age;
    float lift = t * (1.8 + seed.y * speed * 5.3) - 4.905 * t * t;
    vec3 root = vec3(side * (uAxle.x + age * (seed.x * 1.6 - 0.67)) + 0.5 * uCurve * travel * travel,
                     0.045 + lift, -uAxle.y - travel);
    vec3 world = (modelMatrix * vec4(root, 1.0)).xyz;
    world.xz += uBreeze * age * age * 0.095;
    vec4 eye = viewMatrix * vec4(world, 1.0);
    if (eye.z >= -0.65) {
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      return;
    }
    float radius = (0.24 + age * (1.12 + seed.x * 0.68)) * (0.72 + 0.28 * speed);
    eye.xy += position.xy * radius * vec2(2.0, 1.48);
    vAlpha = 0.196 * smoothstep(0.32, 1.0, uWet) * speed * (1.0 - age) * smoothstep(0.65, 2.6, -eye.z);
    vCoord = position.xy * 2.0;
    vNoise = position.xy * 0.4 + seed.xy + vec2(age * 0.3, -age * 0.6);
    gl_Position = projectionMatrix * eye;
    #include <logdepthbuf_vertex>
  }
`

function particles(spray: boolean) {
  const geometry = new THREE.InstancedBufferGeometry()
  // Bound the soft mist by an octagon. Overlapping transparent corners
  // of full quads cover a surprising fraction of the screen in Chase.
  const shape = spray ? new THREE.CircleGeometry(0.48, 8) : new THREE.PlaneGeometry(1, 1)
  geometry.setAttribute('position', shape.attributes.position)
  geometry.setIndex(shape.index)
  geometry.instanceCount = spray ? PAIRS * 2 : 7200
  const material = new THREE.ShaderMaterial({
    uniforms: {
      ...WORLD_UNIFORMS,
      uTravel: { value: new THREE.Vector3() },
      uAxle: { value: new THREE.Vector2() },
      uSpeed: { value: 0 },
      uCurve: { value: 0 },
    },
    vertexShader: VERTEX + (spray ? SPRAY : RAIN),
    defines: spray ? { SPRAY: 1 } : {},
    fragmentShader: /* glsl */`
      #include <common>
      #include <logdepthbuf_pars_fragment>
      varying vec2 vCoord;
      varying float vAlpha;
      uniform vec3 uSprayColor;
      uniform vec3 uRainColor;
      #ifdef SPRAY
        varying vec2 vNoise;
        uniform sampler2D uMacro;
      #endif
      void main() {
        #include <logdepthbuf_fragment>
        float a = vAlpha * max(0.0, 1.0 - dot(vCoord, vCoord));
        #ifdef SPRAY
          a *= (1.0 - smoothstep(0.0, 1.0, dot(vCoord, vCoord))) * smoothstep(0.21, 0.76, texture2D(uMacro, vNoise).r);
          gl_FragColor = vec4(uSprayColor, a);
        #else
          gl_FragColor = vec4(uRainColor, a);
        #endif
        #include <colorspace_fragment>
      }
    `,
    transparent: true, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false, toneMapped: false,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = spray ? 'tyre-spray' : 'rain'
  mesh.frustumCulled = false
  mesh.renderOrder = spray ? 4 : 5
  mesh.visible = false
  return mesh
}

function tyreMist(mist: ReturnType<typeof particles>, emitter: Emitter | null, wet: boolean) {
  mist.visible = false
  if (!wet || !emitter?.root.visible || !emitter.preset || !(emitter.pose.speedMps > 5)) return
  mist.position.copy(emitter.root.position)
  mist.quaternion.copy(emitter.root.quaternion)
  mist.material.uniforms.uAxle.value.set((emitter.preset.widthM - 0.25) / 2, emitter.preset.wheelbaseM / 2)
  mist.material.uniforms.uSpeed.value = emitter.pose.speedMps
  mist.material.uniforms.uCurve.value = THREE.MathUtils.clamp(emitter.pose.curvature, -0.1, 0.1)
  mist.visible = true
}

export class Precipitation {
  private rain = particles(false)
  private spray = particles(true)
  private other = particles(true)

  constructor(scene: THREE.Scene) {
    scene.add(this.rain, this.spray, this.other)
  }

  update(look: Look | undefined, car: Emitter, rival: Emitter | null, quality: 'high' | 'medium' | 'low', follow: boolean) {
    const wet = (look?.wetness ?? 0) > 0.32 && quality !== 'low'
    tyreMist(this.spray, car, wet)
    tyreMist(this.other, rival, wet)
    this.rain.visible = (look?.rain ?? 0) > 0.25
    if (this.rain.visible) {
      this.rain.geometry.instanceCount = quality === 'high' ? 7200 : quality === 'medium' ? 4800 : 2200
      const { fx, fz, speedMps } = car.pose
      const drift = this.rain.material.uniforms.uTravel.value
      if (follow && car.root.visible) drift.set(fx * speedMps, 0, fz * speedMps)
      else drift.set(0, 0, 0)
    }
  }

  dispose() {
    for (const mesh of [this.rain, this.spray, this.other]) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
  }
}
