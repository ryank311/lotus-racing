import * as THREE from 'three'

// A small, periodic volume of stratified noise. Filter the octaves once
// here, so each step through the cloud bank costs only a few lookups.
export function cloudVolume(): THREE.Data3DTexture {
  const size = 64
  let seed = 173
  const noise = new Float32Array(size ** 3)
  for (let cells = 4, weight = 0.5; cells <= size; cells *= 2, weight *= 0.55) {
    const lattice = new Float32Array(cells ** 3)
    for (let i = 0; i < lattice.length; i++) lattice[i] = (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5
    const corners = Array.from({ length: size }, (_, i) => {
      const at = i * cells / size, a = Math.floor(at), t = at - a
      return { a, b: (a + 1) % cells, u: t * t * (3 - 2 * t) }
    })
    let i = 0
    for (const z of corners) for (const y of corners) {
      const a = (z.a * cells + y.a) * cells, b = (z.a * cells + y.b) * cells
      const c = (z.b * cells + y.a) * cells, d = (z.b * cells + y.b) * cells
      for (const x of corners) {
        const front = (lattice[a + x.a] * (1 - x.u) + lattice[a + x.b] * x.u) * (1 - y.u)
          + (lattice[b + x.a] * (1 - x.u) + lattice[b + x.b] * x.u) * y.u
        const back = (lattice[c + x.a] * (1 - x.u) + lattice[c + x.b] * x.u) * (1 - y.u)
          + (lattice[d + x.a] * (1 - x.u) + lattice[d + x.b] * x.u) * y.u
        noise[i++] += (front * (1 - z.u) + back * z.u) * weight
      }
    }
  }
  const bytes = Uint8Array.from(noise, n => Math.round(255 * (0.5 + n * 0.9)))
  const volume = new THREE.Data3DTexture(bytes, size, size, size)
  volume.format = THREE.RedFormat
  volume.wrapR = volume.wrapT = volume.wrapS = THREE.RepeatWrapping
  volume.minFilter = THREE.LinearMipmapLinearFilter
  volume.magFilter = THREE.LinearFilter
  volume.generateMipmaps = true
  volume.needsUpdate = true
  return volume
}

// Shared by the view through the clouds and the projected shade on the ground.
export const CLOUD_FIELD = /* glsl */`
uniform highp sampler3D cloudNoise;

// Positions are in kilometres. A curved shell keeps the horizon finite.
float cloudDistance(float y, float altitude) {
  return 2.0 * altitude / (sqrt(y * y + 0.000314 * altitude) + y);
}
float cloudShape(vec3 p, float lod) {
  float billow = textureLod(cloudNoise, p * 0.19, lod).r;
  float edge = textureLod(cloudNoise, p.zxy * 0.84 + 0.36, lod).r;
  return billow + 0.35 * (edge - 0.5);
}
float cloudThreshold(float cover) { return 0.683 - 0.29 * cover; }
`

export const CLOUDS = /* glsl */`
${CLOUD_FIELD}
uniform int cloudSteps;
uniform vec2 wind;
uniform vec2 observer;
uniform float time;

// Integrate the first sunlit edges, the dimmer cores and the sky behind
// them in that order. Higher coverage lowers the condensation threshold.
vec3 cumulusBank(vec3 sky, vec3 dir, float cosSun, vec2 offset, out float through) {
  through = 1.0;
  if (cumulus <= 0.0 || dir.y < 0.012) return sky;
  float base = cloudDistance(dir.y, 1.25);
  // Sample on concentric shells anchored to the observer. Equally spaced
  // heights leave horizontal stripes where the view grazes the cloud base.
  float interval = log2(1.77 / 1.25) / float(cloudSteps - 1);
  float first = ceil(log2(base) / interval);
  float lod = smoothstep(5.0, 24.0, base) * 1.2;
  float threshold = cloudThreshold(cumulus);
  float forward = hg(cosSun, 0.69);
  vec3 light = vec3(0.0);
  for (int i = 0; i < 16; i++) {
    if (i >= cloudSteps || through < 0.012) break;
    float t = exp2((first + float(i)) * interval);
    float h = (t * (dir.y + 0.0000785 * t) - 1.25) / 0.52;
    float stride = t * interval * 0.693;
    vec3 p = dir * t;
    p.xz += offset;
    float shape = cloudShape(p, lod);
    float density = shape - threshold - 0.23 * h * h;
    if (density > -0.045) {
      float fringe = textureLod(cloudNoise, p * 3.9, lod + 0.22).r;
      density = max(0.0, density + (fringe - 0.5) * 0.16)
        * smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.82, 1.0, h));
      float alpha = 1.0 - exp(-density * 65.0 * stride);
      float sunward = cloudShape(p + sunDirection * 0.145, lod);
      float scatter = exp(-max(0.0, sunward - threshold - 0.19 * h * h) * 21.0);
      vec3 indirect = cloudAmbient * (0.9 + 0.48 * h);
      vec3 direct = cloudSun * (0.12 + 0.85 * scatter + 1.6 * forward * scatter);
      light += through * alpha * (indirect + direct);
      through *= 1.0 - alpha;
    }
  }
  float aerial = smoothstep(0.012, 0.085, dir.y) * exp(-0.026 * base);
  through = mix(1.0, through, aerial);
  return sky * through + light * aerial;
}

vec3 highCloud(vec3 sky, vec3 dir, float cosSun, vec2 offset) {
  vec2 p = dir.xz * cloudDistance(dir.y, 6.0) + 1.8 * offset;
  vec3 uv = vec3(p * vec2(0.018, 0.066), 0.61);
  float broad = texture(cloudNoise, uv).r;
  uv.y += 0.16 * broad;
  float streak = texture(cloudNoise, uv * vec3(3.2, 6.0, 1.0)).r;
  float veil = smoothstep(0.52, 0.81, broad + 0.42 * (streak - 0.5));
  return mix(sky, cloudSun + cloudAmbient, 0.26 * veil * smoothstep(0.03, 0.24, dir.y));
}

vec3 stratus(vec3 dir, float cosSun, vec2 offset) {
  vec3 p = dir * cloudDistance(dir.y, mix(1.65, 0.68, rain));
  p.xz += offset;
  float n = cloudShape(p * 0.48 + 0.7, 0.0);
  float broken = cloudShape(p * 1.2 + 0.24 * n, 0.0);
  float low = smoothstep(0.25, 0.76, n + (broken - 0.5) * 0.54);
  vec3 deck = deckColor * (1.0 + 1.6 * dir.y) / 2.6;
  deck *= mix(vec3(1.47, 1.51, 1.58), vec3(0.38, 0.46, 0.61), low);
  deck *= mix(vec3(1.0), vec3(0.72, 0.81, 0.94), rain);
  deck += cloudSun * 0.09 * (1.0 - rain) * pow(max(cosSun, 0.0), 7.0) * (1.7 - low);
  return deck;
}
`
