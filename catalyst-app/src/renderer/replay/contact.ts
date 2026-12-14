// Nearby bodywork and tyres block the sky even on an overcast day.
// Evaluate this on the receiving surface, so the contact never floats
// above the road or disappears inside a raised kerb.
import * as THREE from 'three'
import type { CarPreset } from '../../shared/replay'
import type { CarMotion } from './motion'

interface Car {
  root: THREE.Object3D
  body: THREE.Object3D | null
  preset: CarPreset | null
  motion: CarMotion | null
}

export const CONTACT_UNIFORMS = {
  uFootprint: { value: [new THREE.Vector4(), new THREE.Vector4()] },
  uFromRoad: { value: [new THREE.Matrix4(), new THREE.Matrix4()] },
  uTyreAt: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
}

/** One slot per solid car. A translucent lap ghost has no contact shadow. */
export function setContact(slot: 0 | 1, car: Car | null, opacity = 1) {
  const { uFootprint, uFromRoad, uTyreAt } = CONTACT_UNIFORMS
  const size = uFootprint.value[slot]
  if (!car?.preset || !car.root.visible || !car.body?.visible) {
    size.z = 0
    return
  }
  const { widthM, lengthM, wheelbaseM } = car.preset
  car.root.updateMatrix()
  uFromRoad.value[slot].copy(car.root.matrix).invert()
  size.set(widthM / 2, lengthM / 2, opacity, lengthM ** 2)
  for (let i = 0; i < 4; i++) {
    const tyre = uTyreAt.value[slot * 4 + i]
    if (car.motion) car.motion.contactPoint(i, tyre)
    else tyre.set((i % 2 ? -1 : 1) * (widthM / 2 - 0.13), 0, (i < 2 ? 1 : -1) * wheelbaseM / 2, 0.31)
  }
}

// Positions are in the frame of the axles. The narrow shadow at each
// tyre weakens as the wheel unloads and lifts away from the surface.
export const CONTACT = /* glsl */`
  uniform vec4 uFootprint[2];
  uniform mat4 uFromRoad[2];
  uniform vec4 uTyreAt[8];
  float carContact(vec3 world) {
    float light = 1.0;
    for (int i = 0; i < 2; i++) {
      vec4 box = uFootprint[i];
      if (box.z <= 0.0) continue;
      vec3 p = (uFromRoad[i] * vec4(world, 1.0)).xyz;
      if (dot(p, p) > box.w) continue;
      vec2 d = max(abs(p.xz) / box.xy - vec2(0.64, 0.68), 0.0) * vec2(2.2, 2.95);
      float floorLight = 1.0 - 0.87 * exp2(-2.25 * dot(d, d) - 12.0 * p.y * p.y);
      float nearest = 100.0;
      for (int j = 0; j < 4; j++) {
        vec4 tyre = uTyreAt[i * 4 + j];
        vec3 delta = (p - tyre.xyz) * vec3(1.53, 2.6, 1.34) / tyre.w;
        nearest = min(nearest, dot(delta, delta));
      }
      float tyreLight = 1.0 - 0.96 * exp2(-1.85 * nearest);
      light *= mix(1.0, floorLight * tyreLight, box.z);
    }
    return light;
  }
`
