// The world's shading on top of three's standard materials, by kind: a fine
// procedural aggregate on tarmac close up, a procedural turf over the aerial
// photo's grass (TURF, shared with grass.ts), a wet surface (darker, glossy,
// a few pools), aerial haze in the scene's linear light, and the world's
// shadow maps (shadows.ts) on top of the sun's. Every patched material shares
// one set of uniforms (WORLD_UNIFORMS), driven by the atmosphere.

import * as THREE from 'three'
import { WORLD_SHADOW_UNIFORMS } from './shadows'
import { CONTACT, CONTACT_UNIFORMS } from './contact'
import { PAVEMENT_UNIFORMS, REFLECTION_CAPTURE, VEHICLE_UNIFORMS } from './reflections'
import { CLOUD_FIELD } from './clouds'

/** How a world surface shades. */
export type SurfaceKind = 'road' | 'kerb' | 'paint' | 'ground' | 'foliage' | 'object' | 'water' | 'far'

export const WORLD_UNIFORMS = {
  uReflectionCapture: REFLECTION_CAPTURE,
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uHazeColor: { value: new THREE.Color() },
  uRainColor: { value: new THREE.Color() },
  uSprayColor: { value: new THREE.Color() },
  uHazeSun: { value: new THREE.Color() },
  /** Extinction per metre at the haze's base height. */
  uFogDensity: { value: 0 },
  /** Haze thins upward: 1 / scale height, per metre. */
  uFogFalloff: { value: 1 / 1500 },
  uFogBase: { value: 0 },
  uWet: { value: 0 },
  /** Spring, fall, winter. Zero keeps the original summer materials. */
  uSeason: { value: new THREE.Vector3() },
  uRain: { value: 0 },
  /** How far the sun shows as a disc, 1 clear – 0 behind a solid deck. */
  uSunDisc: { value: 1 },
  uCumulus: { value: 0 },
  cloudNoise: { value: null as THREE.Data3DTexture | null },
  uBreeze: { value: new THREE.Vector2() },
  uTime: { value: 0 },
  uDetail: { value: null as THREE.Texture | null },
  uTurf: { value: null as THREE.Texture | null },
  uMacro: { value: null as THREE.Texture | null },
  /** The region shadow map's fade to the far map, in its UV units. */
  uShadowEdge: { value: 0.08 },
}

/** The turf's: the grass field's reach (grass.ts), where it thins from and is gone by (m); 0 without one. */
export const TURF_UNIFORMS = {
  uGrassReach: { value: new THREE.Vector2() },
}

// ─── Track textures ─────────────────────────────────────────────────────────

// Pack the aggregate relief, colour and height into one mip chain. Dark
// pores are recessed and the stones polished level. This keeps the normals
// aligned with the visible stones even at very oblique viewing angles.
function aggregate(image: HTMLImageElement) {
  const size = image.width
  const canvas = new OffscreenCanvas(size, size)
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(image, 0, 0)
  const pixels = ctx.getImageData(0, 0, size, size).data
  const data = new Uint8Array(size * size * 4)
  const h = (i: number) => Math.min(1, pixels[i * 4] / 105)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x
    const hx = h(y * size + ((x + 1) % size)) - h(y * size + ((x - 1 + size) % size))
    const hy = h(((y + 1) % size) * size + x) - h(((y - 1 + size) % size) * size + x)
    data[i * 4] = 128 - hx * 127
    data[i * 4 + 1] = 128 - hy * 127
    data[i * 4 + 2] = pixels[i * 4]
    data[i * 4 + 3] = h(i) * 255
  }
  return new THREE.DataTexture(data, size, size)
}

/** Large, soft, tiling noise: r = fine fbm, g = coarse fbm, b = cells, a = patches. */
function macroNoise(): THREE.DataTexture {
  const size = 256
  let seed = 23
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const octave = (cells: number) => {
    const lattice = new Float32Array(cells * cells).map(() => random())
    const out = new Float32Array(size * size)
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const fx = x / size * cells, fy = y / size * cells
      const ix = Math.floor(fx), iy = Math.floor(fy)
      let u = fx - ix, v = fy - iy
      u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v)
      const at = (a: number, b: number) => lattice[((b + cells) % cells) * cells + (a + cells) % cells]
      out[y * size + x] = (at(ix, iy) * (1 - u) + at(ix + 1, iy) * u) * (1 - v) + (at(ix, iy + 1) * (1 - u) + at(ix + 1, iy + 1) * u) * v
    }
    return out
  }
  const fbm = (base: number) => {
    const sum = new Float32Array(size * size)
    let amp = 0.5, total = 0
    for (let o = 0; o < 5; o++) {
      const layer = octave(base << o)
      for (let i = 0; i < sum.length; i++) sum[i] += layer[i] * amp
      total += amp; amp *= 0.5
    }
    for (let i = 0; i < sum.length; i++) sum[i] /= total
    return sum
  }
  const fine = fbm(8), coarse = fbm(3), cells = octave(32), patches = fbm(5)
  const data = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = fine[i] * 255; data[i * 4 + 1] = coarse[i] * 255; data[i * 4 + 2] = cells[i] * 255; data[i * 4 + 3] = patches[i] * 255
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

// Detail is optional. Draw with neutral texels until both local tiles have
// decoded, including on a slow link or if an asset is missing after an update.
let loading: Promise<void> | null = null
export function ensureDetailTextures(maxAnisotropy: number) {
  if (loading) return loading
  const u = WORLD_UNIFORMS
  u.uMacro.value = macroNoise()
  async function tile(uniform: { value: THREE.Texture | null }, url: string, fallback: number[], stone: boolean) {
    const neutral = new THREE.DataTexture(new Uint8Array(fallback), 1, 1)
    neutral.needsUpdate = true
    uniform.value = neutral
    try {
      const image = await new THREE.ImageLoader().loadAsync(url)
      if (uniform.value !== neutral) return
      const texture = stone ? aggregate(image) : new THREE.Texture(image)
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping
      texture.magFilter = THREE.LinearFilter
      texture.minFilter = THREE.LinearMipmapLinearFilter
      texture.generateMipmaps = true
      texture.anisotropy = Math.min(maxAnisotropy, 8)
      texture.needsUpdate = true
      uniform.value = texture
      neutral.dispose()
    } catch (error) { console.warn('[replay] surface texture unavailable', error) }
  }
  loading = Promise.all([
    tile(u.uDetail, new URL('./asphalt.webp', import.meta.url).href, [128, 128, 70, 165], true),
    tile(u.uTurf, new URL('./turf.webp', import.meta.url).href, [89, 117, 36, 255], false),
  ]).then(() => {})
  return loading
}

export function disposeDetailTextures() {
  const u = WORLD_UNIFORMS
  loading = null
  for (const key of ['uDetail', 'uMacro', 'uTurf'] as const) { u[key].value?.dispose(); u[key].value = null }
}

// ─── Shader patch ───────────────────────────────────────────────────────────

// Unlit materials have no normal and need no shadow coordinates.
const VERTEX_PARS = /* glsl */`
varying vec3 vWorldPos;
varying float vLensScale;
#ifdef ROAD_SHOULDER
attribute float edgeDistance;
varying float vEdge;
#endif
#ifdef RUBBER_LINE
attribute vec3 rubber;
varying vec3 vRubber;
#endif
#ifdef CAR_BODY
attribute vec4 skyLoss;
varying vec4 vSkyLoss;
#endif
#ifdef LEAF_CANOPY
uniform vec3 uSunDir;
uniform vec2 uBreeze;
uniform float uTime;
#endif
#if defined( WORLD_LIT ) && defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
uniform mat4 uRegionMatrix;
uniform mat4 uFarMatrix;
uniform float uRegionNormalBias;
uniform float uFarNormalBias;
varying vec4 vRegionCoord;
varying vec4 vFarCoord;
#endif
`
const VERTEX_MAIN = /* glsl */`
{
  vec4 wp = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    wp = instanceMatrix * wp;
  #endif
  vec4 worldPos4 = modelMatrix * wp;
  #ifdef LEAF_CANOPY
    // The upper, upward-facing parts of a crown travel furthest in a gust.
    // Move in world metres, including on quantised glTF meshes.
    float canopy = max(0.0, inverseTransformDirection(transformedNormal, viewMatrix).y);
    float phase = dot(worldPos4.xz, vec2(0.29, 0.16)) - uTime * 1.5;
    worldPos4.xz += uBreeze * canopy * (0.014 * sin(phase) + 0.006 * sin(phase * 2.4));
    mvPosition = viewMatrix * worldPos4;
    gl_Position = projectionMatrix * mvPosition;
  #endif
  vWorldPos = worldPos4.xyz;
  // A telephoto lens still resolves small details at a distance.
  vLensScale = min(1.0, 1.732 / projectionMatrix[1][1]);
  #ifdef ROAD_SHOULDER
    vEdge = edgeDistance;
  #endif
  #ifdef RUBBER_LINE
    vRubber = rubber;
  #endif
  #ifdef CAR_BODY
    vSkyLoss = skyLoss;
  #endif
  #if defined( WORLD_LIT ) && defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
    // The world's shadow maps (shadows.ts), offset along the normal as three does.
    #ifdef LEAF_CANOPY
      // Look past the crossed faces of the same tree. The car shadow map
      // does not contain the trees, so only these world maps need a lift.
      vRegionCoord = uRegionMatrix * (worldPos4 + vec4(uSunDir * 4.0, 0.0));
      vFarCoord = uFarMatrix * (worldPos4 + vec4(uSunDir * max(4.0, uFarNormalBias * 2.0), 0.0));
    #else
      vec3 shadowNormal = inverseTransformDirection( transformedNormal, viewMatrix );
      vRegionCoord = uRegionMatrix * ( worldPos4 + vec4( shadowNormal * uRegionNormalBias, 0.0 ) );
      vFarCoord = uFarMatrix * ( worldPos4 + vec4( shadowNormal * uFarNormalBias, 0.0 ) );
    #endif
  #endif
}
`

/**
 * Turf, shared by the ground's shader and the grass blades (grass.ts):
 * turfGate(photo) → (how grassy: green over red and saturated, so not sand,
 * gravel or clay; how straw-yellow), turfAlbedo(brightness, straw, clump
 * noise, dry-patch noise) → lush, dark or straw-green turf at that
 * brightness, and a blade's shade against it from its root (TURF_ROOT) to
 * its tip (turfTip: yellow-green, drier with `dry`).
 */
export const TURF = /* glsl */`
uniform vec3 uSeason;
const mat2 TURF_ROT = mat2( 0.7986, -0.6018, 0.6018, 0.7986 );
const vec3 TURF_ROOT = vec3( 0.55, 0.57, 0.5 );
vec3 turfTip( float dry ) { return mix( vec3( 1.26, 1.34, 1.0 ), vec3( 1.68, 1.42, 0.93 ), dry ); }
// Those shades as the ground's carpet of short blades mixes them (the view
// meets a blade about 87 % of the time: turfCarpet, simulated), and its
// luminance: the turf's brightness is the photo's at that mean.
const vec3 TURF_MEAN = vec3( 0.84, 0.829, 0.573 );
const float TURF_MEAN_LUMA = 0.813;
float turfHash( vec2 p ) { vec3 q = fract( p.xyx * vec3( 0.1031, 0.1030, 0.0973 ) ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
vec2 turfGate( vec3 c ) {
  #ifdef AERIAL_TERRAIN
    // NAIP: both green and dormant grass are low in blue. Exclude neutral
    // paving, blue water and exposed red earth.
    float warm = smoothstep(0.006, 0.052, min(c.r, c.g) - c.b);
    float green = smoothstep(0.0, 0.048, c.g - max(c.r, c.b));
    float straw = smoothstep(0.0, 0.09, c.r - c.g);
    float shade = 1.0 - smoothstep(0.11, 0.31, max(c.r, c.g));
    return vec2(max(shade, max(green, warm) * (1.0 - smoothstep(0.09, 0.19, c.r - c.g))), straw);
  #else
  float mx = max( c.r, max( c.g, c.b ) ), mn = min( c.r, min( c.g, c.b ) );
  float gr = c.g / max( c.r, 1e-4 );
  float grassy = smoothstep( 0.6, 0.75, gr ) * smoothstep( 0.3, 0.42, ( mx - mn ) / max( mx, 1e-4 ) );
  return vec2( grassy, 1.0 - smoothstep( 0.78, 0.98, gr ) );
  #endif
}
float turfLuma(vec3 c) {
  float Y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  #ifdef AERIAL_TERRAIN
    return clamp(Y * 0.26 + 0.024, 0.035, 0.18);
  #else
    return clamp(Y * 0.66 + 0.029, 0.038, 0.195);
  #endif
}
vec3 turfAlbedo( float luma, float straw, float clump, float dry ) {
  vec3 t = mix( vec3( 0.071, 0.113, 0.029 ), vec3( 0.047, 0.084, 0.026 ), smoothstep( 0.35, 0.72, clump ) );
  float sunBleached = 0.63 * smoothstep( 0.4, 0.83, dry ) + 0.22 * straw;
  t = mix(t, vec3(0.17, 0.142, 0.057), sunBleached);
  // New shoots, patches of cured grass and finally dormant straw. Apply
  // the same albedo at every distance, including the roots of 3D blades.
  t = mix(t, vec3(0.054, 0.148, 0.036), uSeason.x * 0.72);
  t = mix(t, vec3(0.174, 0.121, 0.045), uSeason.y * (0.13 + 0.42 * dry));
  t = mix(t, vec3(0.206, 0.151, 0.092), uSeason.z * (0.75 + 0.23 * dry));
  luma *= mix(0.77, 1.14, smoothstep(0.22, 0.78, clump)) * (0.92 + 0.23 * sunBleached);
  luma *= 1.0 + dot(uSeason, vec3(0.11, 0.035, 0.27));
  return t * luma / max( dot( t, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-4 );
}
// Keep roads, roofs, water and bare earth in the distant aerial photo.
// An aerial photo is light, not pigment: the air below the plane veils it
// blue, sunlit fields come out near white and the shade between crowns is
// navy. Take the veil off, bring it to the reflectance of land and fill the
// shade, which the scene's own sun and sky light again.
vec3 aerialAlbedo(vec3 c) {
  vec3 land = max(c - vec3(0.012, 0.026, 0.066), c * 0.16) * 0.6;
  float shade = 1.0 - smoothstep(0.012, 0.05, land.g);
  land = mix(land, max(land, vec3(0.021, 0.034, 0.013)), shade);
  land.b = min(land.b, mix(1.0, 0.6, shade) * max(land.r, land.g));
  // Pasture stays green through the summer. The photo is often a dry one.
  float plants = smoothstep(0.004, 0.035, land.g - land.b) * smoothstep(-0.05, 0.0, land.g - land.r);
  float luma = dot(land, vec3(0.2126, 0.7152, 0.0722));
  float summer = max(0.0, 1.0 - dot(uSeason, vec3(1.0)));
  return mix(land, luma * vec3(0.78, 1.16, 0.38), 0.5 * plants * summer);
}
vec3 seasonalFields(vec3 c) {
  float plants = smoothstep(0.006, 0.055, c.g - c.b) * smoothstep(-0.065, 0.0, c.g - c.r);
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(c, luma * vec3(0.63, 1.24, 0.34), 0.61 * plants * uSeason.x);
  c = mix(c, luma * vec3(1.53, 0.94, 0.37), 0.71 * plants * uSeason.y);
  return mix(c, luma * vec3(1.44, 1.16, 0.78), 0.91 * plants * uSeason.z);
}
`

const FRAGMENT_PARS = /* glsl */`
varying vec3 vWorldPos;
varying float vLensScale;
#ifdef ROAD_SHOULDER
varying float vEdge;
#endif
#ifdef RUBBER_LINE
varying vec3 vRubber;
#endif
uniform vec3 uSunDir;
uniform float uSunDisc;
uniform vec3 uHazeColor;
uniform vec3 uHazeSun;
uniform float uFogDensity;
uniform bool uReflectionCapture;
uniform float uFogFalloff;
uniform float uFogBase;
uniform float uWet;
uniform float uRain;
uniform float uTime;
uniform sampler2D uDetail;
uniform sampler2D uTurf;
uniform sampler2D uMacro;
uniform float uShadowEdge;
uniform vec2 uGrassReach;

${TURF}

${CLOUD_FIELD}
uniform vec2 uBreeze;
uniform float uCumulus;
// A soft slice through the lower cloud, in the sun's direction. The sky
// integrates the whole column. Here a single slice is enough to pick up
// the rolling shade and let it move continuously over road, trees and car.
float cloudLight() {
  if (uCumulus <= 0.0) return 1.0;
  vec3 p = uSunDir * cloudDistance(uSunDir.y, 1.39);
  p.xz += (vWorldPos.xz - uTime * uBreeze) * 0.001;
  float cover = cloudShape(p, 0.5) - cloudThreshold(uCumulus);
  return 1.0 - (0.31 + 0.34 * uCumulus) * smoothstep(-0.045, 0.11, cover);
}

// Standing water: a few soft-edged pools where the surface is level, none on slopes.
float worldPuddleMask( vec4 macro ) {
  if ( uWet < 0.5 ) return 0.0;
  vec3 faceNormal = normalize( cross( dFdx( vWorldPos ), dFdy( vWorldPos ) ) );
  float level = smoothstep(0.993, 0.999, abs(faceNormal.y));
  float pools = texture2D(uMacro, vWorldPos.xz * 0.031 + 0.5).a * 0.56
              + texture2D(uMacro, vWorldPos.xz * 0.13 + 0.2).r * 0.34 + macro.g * 0.10;
  return smoothstep(0.53, 0.63, pools) * level * smoothstep(0.45, 1.0, uWet);
}

// Tiny circular waves after a drop hits. Their phase follows playback,
// including scrubs. Fade before their spacing drops below a pixel.
vec2 ripple(vec2 xz) {
  vec2 p = xz * 3.4;
  vec2 id = floor(p);
  vec2 centre = vec2(turfHash(id), turfHash(id + 5.3));
  vec2 d = fract(p) - 0.5 - 0.34 * (centre - 0.5);
  float radius = length(d);
  float age = fract(1.9 * uTime + turfHash(id - 7.6));
  float delta = radius - age * 0.32;
  float wave = sin(delta * 81.0) * exp(-delta * delta * 235.0);
  return d / max(radius, 0.01) * wave * (1.0 - age) * (1.0 - smoothstep(0.22, 0.32, radius));
}

// Short grass seen along the view, as the ground's own carpet: tiny blades
// about TURF_CELL m apart and up to TURF_TALL m tall, tapering, marched from
// the top down to the first one the view meets (a parallax volume, like
// shells in one pass). They stand in two grids, turned and sized apart,
// that the march steps through in turn, each blade anywhere in its cell, so
// no rows line up. How far up that blade the view meets it (0-1), or -1 for
// the dark ground between them.
const float TURF_CELL = 0.016, TURF_TALL = 0.05;
const mat2 TURF_GRID_A = mat2( 0.857, 0.515, -0.515, 0.857 ), TURF_GRID_B = mat2( 1.157, -0.354, 0.354, 1.157 );
float turfCarpet( vec3 p ) {
  vec3 v = normalize( p - cameraPosition );
  vec2 back = v.xz / max( -v.y, 0.1 );
  for ( int i = 0; i < 6; i++ ) {
    float h = TURF_TALL * ( 1.0 - ( float( i ) + 0.5 ) / 6.0 );
    vec2 at = p.xz - back * h;
    bool odd = ( i & 1 ) == 1;
    vec2 x = ( odd ? TURF_GRID_B * at : TURF_GRID_A * at ) / TURF_CELL;
    vec2 cell = floor( x ) + ( odd ? 57.0 : 0.0 );
    vec3 k = vec3( turfHash( cell ), turfHash( cell + 3.1 ), turfHash( cell + 7.7 ) );
    float tall = TURF_TALL * ( 0.4 + 0.6 * k.z );
    vec2 off = fract( x ) - 0.15 - 0.7 * k.xy;
    // Flat: narrow across its face, which turns one of two ways a grid.
    off = ( k.x > 0.5 ? off.yx : off ) * vec2( 2.2, 0.8 );
    float r = 0.85 * ( 1.0 - 0.8 * h / tall );
    if ( h < tall && dot( off, off ) < r * r ) return h / tall;
  }
  return -1.0;
}

// Mowing: lanes 2.4 m wide, mown one way and back, so each looks lighter or
// darker by which way it is seen from; each field (cells of about 150 m,
// their centres in the middle half of each, so the nearest is one of the
// four around) is mown its own way, or not at all, the stripes fading at
// its edges and with distance before they could alias. -1 to 1.
float turfMowing( vec2 xz ) {
  vec2 g = xz / 150.0, gi = floor( g - 0.5 );
  float d1 = 1e9, d2 = 1e9;
  vec2 field = gi;
  for ( int k = 0; k < 4; k++ ) {
    vec2 id = gi + vec2( float( k & 1 ), float( k >> 1 ) );
    float d = distance( g, id + 0.25 + 0.5 * vec2( turfHash( id ), turfHash( id + 7.1 ) ) );
    if ( d < d1 ) { d2 = d1; d1 = d; field = id; } else d2 = min( d2, d );
  }
  float a = turfHash( field + 3.3 ) * 3.1416;
  vec2 dir = vec2( cos( a ), sin( a ) );
  float lane = dot( xz, vec2( -dir.y, dir.x ) ) / 2.4;
  float stripe = clamp( sin( lane * 3.1416 ) * 3.0, -1.0, 1.0 );
  float fade = ( 1.0 - smoothstep( 0.12, 0.35, fwidth( lane ) ) ) * smoothstep( 0.0, 0.05, d2 - d1 ) * step( 0.2, turfHash( field + 5.5 ) );
  return stripe * dot( normalize( xz - cameraPosition.xz + 1e-4 ), dir ) * fade;
}

float worldHg( float c, float g ) { float g2 = g * g; return ( 1.0 - g2 ) / pow( 1.0 + g2 - 2.0 * g * c, 1.5 ) * 0.0795774715; }

vec3 worldHaze( vec3 color ) {
  vec3 view = vWorldPos - cameraPosition;
  float dist = length( view );
  // Exponential haze thinning with height: the optical depth along the ray.
  float h0 = cameraPosition.y - uFogBase, h1 = vWorldPos.y - uFogBase;
  float dh = h1 - h0;
  float k = uFogFalloff;
  float density = abs( dh * k ) > 1e-3 ? ( exp( -k * h0 ) - exp( -k * h1 ) ) / ( k * dh ) : exp( -k * h0 );
  float fog = 1.0 - exp( -uFogDensity * dist * min( density, 8.0 ) );
  vec3 haze = uHazeColor + uHazeSun * worldHg( dot( view / max( dist, 1e-3 ), uSunDir ), 0.7 ) * 12.566;
  return mix( color, haze, fog );
}

#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
uniform sampler2DShadow uRegionMap;
uniform sampler2DShadow uFarMap;
uniform vec4 uRegionShadow;
uniform vec4 uFarShadow;
varying vec4 vRegionCoord;
varying vec4 vFarCoord;
// The sun's shadow: the cars' map (three's, map 0) times the world's: the
// region map where it reaches, fading to the whole-track map beyond, or to
// none without one (shadows.ts).
//
// Each map reaches only as deep as its camera's far plane. Three's lookup
// checks just one end of the depth range, and with the reversed depth
// buffer that is the near end (z 1; the far plane is z 0): a point beyond
// the far plane (with a low sun, the ground a few tens of metres past the
// car, or past the region, on the side away from the sun) is compared
// against the cleared map and comes out in full shadow. So the far end is
// checked here. The maps are orthographic: their coordinates' w is 1.
float worldSunShadow( DirectionalLightShadow s0, sampler2DShadow map0, vec4 coord0 ) {
  float shadow = coord0.z >= 0.0 ? getShadow( map0, s0.shadowMapSize, s0.shadowIntensity, s0.shadowBias, s0.shadowRadius, coord0 ) : 1.0;
  vec3 e = min( vRegionCoord.xyz, 1.0 - vRegionCoord.xyz );
  float w = uRegionShadow.w > 0.0 ? smoothstep( 0.0, uShadowEdge, min( e.z, min( e.x, e.y ) ) ) : 0.0;
  float worldRegion = w > 0.0 ? getShadow( uRegionMap, uRegionShadow.xx, uRegionShadow.w, uRegionShadow.y, uRegionShadow.z, vRegionCoord ) : 1.0;
  float worldFar = 1.0;
  if ( w < 1.0 && uFarShadow.w > 0.0 && vFarCoord.z >= 0.0 ) worldFar = getShadow( uFarMap, uFarShadow.xx, uFarShadow.w, uFarShadow.y, uFarShadow.z, vFarCoord );
  float canopyShadow = mix(worldFar, worldRegion, w);
  #ifdef LEAF_CANOPY
    // Leaves scatter some of the incident beam even behind another crown.
    canopyShadow = mix(0.42, 1.0, canopyShadow);
  #endif
  return shadow * canopyShadow;
}
#endif
`

// After map_fragment: detail albedo and wetness darkening. Variables used
// later: worldDetail (rg tilt, a height), worldFade, worldPuddle.
// Fades for close-up detail: by distance, and before the texture's texels
// shrink below a pixel (so it never aliases into noise).
const FADE = /* glsl */`
  float worldDist = length( vWorldPos - cameraPosition );
  float detailDist = worldDist * vLensScale;
  float worldTexelsPerPixel = max( length( fwidth( vWorldPos.xz ) ), 1e-5 );
`

// Metres in world space. Two differently oriented grain scales survive
// foreshortening without a texture repeat marching down a long straight.
const PAVEMENT = /* glsl */`
  ${FADE}
  float worldFade = (1.0 - smoothstep(10.0, 50.0, detailDist)) * (1.0 - smoothstep(0.06, 0.35, worldTexelsPerPixel)) * WORLD_DETAIL;
  vec4 worldDetail = texture2D(uDetail, vWorldPos.xz * 0.44);
  vec4 flecks = texture2D(uDetail, TURF_ROT * vWorldPos.xz * 0.18 + 0.35);
  float grain = mix(worldDetail.b, flecks.b, 0.32) * (255.0 / 70.0) - 1.0;
  vec4 wear = texture2D(uMacro, vWorldPos.xz * 0.24);
  vec4 worldMacro = texture2D(uMacro, vWorldPos.xz * 0.011);
  float worldPuddle = worldPuddleMask( worldMacro );
  vec2 waterTilt = vec2(0.0);
  if (uWet > 0.0) {
    waterTilt = (wear.ga + worldMacro.br - 1.0) * vec2(0.021, 0.014);
    float drops = smoothstep(0.2, 0.75, uRain) * (1.0 - smoothstep(0.012, 0.055, worldTexelsPerPixel));
    if (drops > 0.0) waterTilt += ripple(vWorldPos.xz) * drops * (0.017 + worldPuddle * 0.056);
    waterTilt *= uWet;
  }
`

const DETAIL = {
  road: /* glsl */`
  ${PAVEMENT}
  diffuseColor.rgb *= (1.0 + 0.72 * grain * worldFade + (wear.g - 0.5) * 0.16) * mix(0.84, 1.16, worldMacro.r);
  float rubbered = 0.0;
  #ifdef RUBBER_LINE
    if (vRubber.y > 0.0) {
      // No two cars take the same line: the pair of tyre tracks drifts and
      // blurs into one broad band, streaked along the way they went.
      float drift = texture2D(uMacro, vec2(0.37, vRubber.z * 0.0061)).g - 0.5;
      float off = vRubber.x + drift * 1.9 + (worldMacro.b - 0.5) * 0.5;
      float track = abs(abs(off) - 0.8);
      float band = 0.5 * exp(-track * track * 2.6) + 0.62 * exp(-off * off * 0.17);
      vec2 along = vec2(vRubber.x * 0.31, vRubber.z * 0.0047);
      float streaks = texture2D(uMacro, along).r * 0.62 + texture2D(uMacro, along * vec2(3.7, 2.3) + 0.41).r * 0.38;
      rubbered = clamp(band * (0.3 + 0.7 * vRubber.y) * (0.35 + 1.3 * streaks), 0.0, 1.0);
      // Off the line it stays pale with dust and worn stone.
      float dusty = smoothstep(2.0, 5.0, abs(off)) * min(1.0, vRubber.y * 2.0);
      diffuseColor.rgb *= mix(vec3(1.0), vec3(1.13, 1.115, 1.08), dusty * (0.6 + 0.8 * wear.r));
      diffuseColor.rgb *= 1.14 - 0.72 * rubbered;
    }
  #endif
  #ifdef GENERATED_ROAD
    // The public road's UV origin runs down the mean driven line. Soften
    // the pair of polished tyre tracks into one broad rubbered-in strip.
    float offsetM = vUv.x * 4.0 + (worldMacro.b - 0.5) * 0.45;
    float tyre = abs(abs(offsetM) - 0.78);
    float groove = exp(-tyre * tyre * 3.2) * 0.25 + exp(-offsetM * offsetM * 0.35) * 0.21;
    float streak = texture2D(uMacro, vUv * vec2(2.8, 0.022)).r;
    diffuseColor.rgb *= 1.0 - groove * (0.52 + 0.88 * streak);
  #endif
  diffuseColor.rgb *= 1.0 - uWet * (0.4 + 0.23 * worldMacro.g) - 0.19 * worldPuddle;
`,
  // Kerbs, lines and concrete have worn spots where the aggregate shows.
  painted: /* glsl */`
  ${PAVEMENT}
  float scuff = smoothstep(0.56, 0.8, wear.r + 0.28 * (worldMacro.g - 0.5));
  diffuseColor.rgb *= 1.0 + 0.31 * grain * worldFade - 0.22 * scuff + 0.13 * (wear.b - 0.5);
  diffuseColor.rgb *= 1.0 - uWet * 0.3;
  worldFade *= 0.62;
`,
  // Turf. The aerial photo (sampled soft, see GROUND_MAP) gives the colour
  // over metres: where it is grassy (green over red, and saturated, so not
  // sand, gravel or clay) a procedural turf takes over at the photo's
  // brightness, mixing lush, dark and straw greens by world noise at three
  // scales, with a fine tuft mottle close up.
  ground: /* glsl */`
  ${FADE}
  vec2 worldXZ = vWorldPos.xz;
  vec3 worldPhoto = diffuseColor.rgb;
  // Brightness from a much softer lookup: the photo's own streaks stay out.
  #ifdef USE_MAP
  float worldLuma = turfLuma( texture2D( map, vMapUv, 3.2 ).rgb * diffuse );
  vec2 worldGate = turfGate( worldPhoto );
  #else
  float worldLuma = turfLuma( worldPhoto );
  vec2 worldGate = vec2(1.0, 0.0);
  #endif
  vec4 worldMacro = texture2D( uMacro, worldXZ * 0.008 );
  float worldClump = texture2D( uMacro, TURF_ROT * worldXZ * 0.07 ).r;
  vec3 worldTurf = turfAlbedo( worldLuma, worldGate.y, worldClump, worldMacro.g );
  float worldGrassy = worldGate.x;
  #ifdef AERIAL_TERRAIN
    // At grazing angles a metre of aerial photography can cover the
    // whole foreground. Keep its brightness, favour the ground texture
    // and let the original colours return at distance and from above.
    vec3 v = normalize(cameraPosition - vWorldPos);
    float apron = (1.0 - smoothstep(90.0, 410.0, detailDist)) * (1.0 - smoothstep(0.45, 0.95, v.y));
    float turf = worldGrassy;
    worldGrassy = apron * turf;
    vec3 soil = mix(vec3(0.135, 0.122, 0.087), worldTurf, 0.38 + 0.62 * turf);
    diffuseColor.rgb = mix(seasonalFields(worldPhoto), soil, 0.94 * apron);
  #else
    diffuseColor.rgb = mix(worldPhoto, worldTurf, 0.94 * worldGrassy);
  #endif
  diffuseColor.rgb *= mix(0.85, 1.15, worldMacro.r);
  // The fine tile contributes micro-contrast, keeping the field's local
  // shade and moisture. A second orientation breaks up repetition.
  float worldFade = 1.0 - smoothstep(20.0, 52.0, detailDist);
  float worldTuft = texture2D(uMacro, worldXZ * 1.1).r + texture2D(uMacro, TURF_ROT * worldXZ * 2.7 + 0.31).r - 1.0;
  vec3 sward = texture2D(uTurf, worldXZ * 0.43).rgb;
  vec3 clippings = texture2D(uTurf, TURF_ROT * worldXZ * 0.18 + 0.37).rgb;
  float thatch = mix(sward.g, clippings.r + 0.108, 0.38) - 0.457;
  diffuseColor.rgb *= 1.0 + (0.42 * worldTuft + 2.35 * thatch) * worldFade * worldGrassy;
  #ifdef ROAD_SHOULDER
    // Bare, tyre-worn patches in the first few centimetres off the track.
    float lip = vEdge + 0.16 * worldTuft + 0.24 * (worldClump - 0.5);
    float exposed = 1.0 - smoothstep(-0.015, 0.21, lip);
    vec3 dirt = vec3(0.101, 0.072, 0.048) * (0.93 + 0.84 * worldTuft + 1.2 * thatch);
    diffuseColor.rgb = mix(diffuseColor.rgb, dirt, exposed);
    worldGrassy *= 1.0 - exposed;
  #endif
  // Mowing stripes and patches of lighter, yellower tips over a metre.
  diffuseColor.rgb *= 1.0 + 0.112 * turfMowing(worldXZ) * worldGrassy;
  float worldTips = smoothstep( 0.35, 0.75, texture2D( uMacro, TURF_ROT * worldXZ * 0.31 + 0.7 ).g );
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 1.1, 1.06, 0.86 ), worldTips * worldGrassy );
  // With the grass field (grass.ts): a carpet of short blades between its
  // blades, out to where the carpet's are finer than a pixel across; past
  // that its mean (the blades' yellow-green tips and dark roots).
  // (Across the view a pixel must stay well under a blade, along it under a
  // couple: the march's steps are each pixel's own, and alias beyond.)
  float worldAcross = length( dFdx( worldXZ ) ) / TURF_CELL, worldAlong = length( dFdy( worldXZ ) ) / TURF_CELL;
  float worldCarpetNear = uGrassReach.y > 0.0 ? ( 1.0 - smoothstep( 0.15, 0.35, worldAcross ) ) * ( 1.0 - smoothstep( 1.0, 2.5, worldAlong ) ) : 0.0;
  vec3 worldCarpet = TURF_MEAN;
  if ( worldCarpetNear * worldGrassy > 0.0 ) {
    float at = turfCarpet( vWorldPos );
    // Softer close up, where it is the shade between the field's own blades.
    worldCarpet = mix( worldCarpet, at < 0.0 ? TURF_ROOT * 0.75 : mix( TURF_ROOT, turfTip( worldGate.y ), at ), worldCarpetNear * mix( 0.55, 1.0, smoothstep( 2.0, 8.0, worldDist ) ) );
  }
  diffuseColor.rgb *= mix( vec3( 1.0 ), worldCarpet / TURF_MEAN_LUMA, worldGrassy );
  float worldPuddle = 0.0;
  diffuseColor.rgb *= 1.0 - uWet * 0.25;
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.93, 1.04, 0.9 ), uWet * 0.5 * worldGrassy );
`,
  object: /* glsl */`
  float worldPuddle = 0.0;
  diffuseColor.rgb *= 1.0 - uWet * 0.18;
`,
}

// After roughnessmap_fragment.
const ROUGHNESS = {
  road: /* glsl */`
  float polish = 0.16 * (wear.a - 0.5) + 0.18 * (worldDetail.a - 0.65) + 0.15 * rubbered;
  roughnessFactor = mix(roughnessFactor * 0.88 - polish, 0.325 - 1.15 * polish, uWet);
  roughnessFactor = mix(roughnessFactor, 0.07, worldPuddle);
`,
  painted: /* glsl */`
  roughnessFactor = mix( roughnessFactor, 0.22, uWet );
  roughnessFactor = mix( roughnessFactor, 0.05, worldPuddle );
`,
  ground: /* glsl */`
  roughnessFactor = mix( roughnessFactor, 0.62, uWet );
`,
  object: /* glsl */`
  roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.6, uWet );
`,
}

// After normal_fragment_maps: a soft tilt in world x/z, into view space.
const NORMAL = {
  road: /* glsl */`
  {
    vec2 relief = (worldDetail.rg + 0.5 * flecks.rg - 0.753) * 0.39;
    vec2 tilt = relief * worldFade * (1.0 - worldPuddle) * (1.0 - 0.58 * uWet) + waterTilt;
    normal = normalize( normal + ( viewMatrix * vec4( tilt.x, 0.0, tilt.y, 0.0 ) ).xyz );
  }
`,
  ground: /* glsl */`
  {
    // The tufts' slope, gently.
    vec2 tilt = vec2( dFdx( worldTuft ), dFdy( worldTuft ) );
    tilt = clamp( tilt * 0.6, -0.12, 0.12 ) * worldFade;
    normal = normalize( normal + ( viewMatrix * vec4( tilt.x, 0.0, tilt.y, 0.0 ) ).xyz );
  }
`,
}

// Turf: the photo sampled a mip and a half softer, so up close it is colour,
// never smeared pixels (the turf above brings the fine detail).
const GROUND_MAP = /* glsl */`
#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv, 1.6 );
  diffuseColor *= sampledDiffuseColor;
#endif
`

// Composite in scene radiance, before three's Fresnel and specular BRDF.
// Mips blur rougher patches. Fade back to the sky beyond a crest or turn,
// where the tangent plane at the tyres no longer fits the road surface.
const MIRROR = /* glsl */`
  if (uMirrorReady && worldDist < 95.0) {
    vec4 q = uMirrorVP * vec4(vWorldPos, 1.0);
    vec2 uv = q.xy / max(q.w, 0.001) * 0.5 + 0.5;
    uv += waterTilt * vec2(1.35, 1.08) + (worldDetail.rg - 0.502) * 0.105 * worldFade * (1.0 - worldPuddle);
    vec2 edge = min(uv, 1.0 - uv);
    float height = abs(dot(uMirrorPlane, vec4(vWorldPos, 1.0)));
    float weight = (0.74 + 0.26 * worldPuddle) * smoothstep(0.0, 0.055, min(edge.x, edge.y))
                 * (1.0 - smoothstep(0.12, 0.8, height))
                 * (1.0 - smoothstep(45.0, 95.0, worldDist)) * uWet;
    vec4 reflected = textureLod(uMirror, uv, clamp(roughnessFactor * 10.0 - 0.6, 0.0, 5.0));
    iblRadiance += (reflected.rgb - reflected.a * iblRadiance) * weight;
  }
  radiance += iblRadiance;
`

function group(kind: SurfaceKind): 'road' | 'painted' | 'ground' | 'object' | null {
  if (kind === 'road') return 'road'
  if (kind === 'kerb' || kind === 'paint') return 'painted'
  if (kind === 'ground') return 'ground'
  if (kind === 'object' || kind === 'water') return 'object'
  return null
}

type FragmentPatch = (fragment: string, uniforms: THREE.WebGLProgramParametersWithUniforms['uniforms']) => string

// Hooks applied before three resolves includes and unrolls loops.
function patchShader(shader: THREE.WebGLProgramParametersWithUniforms, kind: SurfaceKind, extraFragment: FragmentPatch | undefined, detail: number) {
  Object.assign(shader.uniforms, WORLD_UNIFORMS, WORLD_SHADOW_UNIFORMS)
  if (kind === 'ground') Object.assign(shader.uniforms, TURF_UNIFORMS)

  const lit = shader.fragmentShader.includes('#include <lights_fragment_begin>')
  if (kind === 'foliage' && lit) shader.defines = { ...shader.defines, LEAF_CANOPY: 1 }
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${lit ? '#define WORLD_LIT\n' : ''}${VERTEX_PARS}`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_MAIN}`)
  let f = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n#define WORLD_DETAIL ${detail.toFixed(2)}\n${FRAGMENT_PARS.split('#if defined( USE_SHADOWMAP )')[0]}`)
    // The far-shadow helper needs the shadow functions: after their declarations.
    .replace('#include <shadowmap_pars_fragment>', `#include <shadowmap_pars_fragment>\n#if defined( USE_SHADOWMAP )${FRAGMENT_PARS.split('#if defined( USE_SHADOWMAP )')[1]}`)
  const g = group(kind)
  if (g) {
    f = f.replace('#include <map_fragment>', `${g === 'ground' ? GROUND_MAP : '#include <map_fragment>'}\n${DETAIL[g]}`)
    if (f.includes('#include <roughnessmap_fragment>')) f = f.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${ROUGHNESS[g]}`)
    if (g !== 'object') {
      Object.assign(shader.uniforms, CONTACT_UNIFORMS)
      f = CONTACT + f
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${NORMAL[g === 'painted' ? 'road' : g]}`)
        .replace('#include <opaque_fragment>', 'outgoingLight *= carContact(vWorldPos);\n#include <opaque_fragment>')
    }
    if ((g === 'road' || g === 'painted') && f.includes('#include <roughnessmap_fragment>')) {
      Object.assign(shader.uniforms, PAVEMENT_UNIFORMS)
      f = `uniform mat4 uMirrorVP;
           uniform vec4 uMirrorPlane;
           uniform sampler2D uMirror;
           uniform bool uMirrorReady;
           ${f}`.replace('#include <lights_fragment_maps>', THREE.ShaderChunk.lights_fragment_maps.replace('radiance += iblRadiance;', MIRROR))
    }
  }
  // The sun's shadow: near map, then the far one.
  f = f.replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
    /directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap\[ i \][^;]*vDirectionalShadowCoord\[ i \] \) : 1\.0;/,
    `#if ( UNROLLED_LOOP_INDEX == 0 )
      directLight.color *= cloudLight();
      directLight.color *= ( directLight.visible && receiveShadow ) ? worldSunShadow( directionalLightShadow, directionalShadowMap[ i ], vDirectionalShadowCoord[ i ] ) : 1.0;
    #endif`))
  // Cloud over the sun spreads its light: no sharp highlight without a disc.
  f = f.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
    reflectedLight.directSpecular *= uSunDisc;
    #ifdef USE_CLEARCOAT
      clearcoatSpecularDirect *= uSunDisc;
    #endif`)
  // Haze in linear light, before tone mapping; three's own fog is not used.
  f = f.replace('#include <tonemapping_fragment>', `
    gl_FragColor.rgb = worldHaze( gl_FragColor.rgb );
    if (!uReflectionCapture) {
      #include <tonemapping_fragment>
    }`)
    .replace('#include <fog_fragment>', '')
  shader.fragmentShader = extraFragment ? extraFragment(f, shader.uniforms) : f
}

export interface SurfaceOptions {
  /** Strength of the close-up detail (tarmac aggregate), 0–1. */
  detail?: number
}

/** Patches a world material (MeshStandardMaterial or MeshLambertMaterial) in place. */
export function patchWorldMaterial(material: THREE.Material, kind: SurfaceKind, extraFragment?: FragmentPatch, cacheKey = '', options: SurfaceOptions = {}) {
  if (kind === 'far' && !extraFragment) {
    extraFragment = f => f.replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.rgb = seasonalFields(aerialAlbedo(diffuseColor.rgb));')
  }
  const detail = Math.round((options.detail ?? 1) * 100) / 100
  material.onBeforeCompile = shader => patchShader(shader, kind, extraFragment, detail)
  material.customProgramCacheKey = () => `world:${kind}:${cacheKey}:${detail}`
  material.userData.surfaceKind = kind
  material.needsUpdate = true
}

// The same filtered environment as the rest of the world, with trackside
// objects composited into the glossy and clearcoat lobes. Matte fabric and
// rubber keep the broad, filtered light. The root owns the materials.
const BODY_REFLECTION = THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
  'return envMapColor.rgb * envMapIntensity;',
  /* glsl */`
    if ((uTrackReady || uRearReady) && roughness < 0.55) {
      vec4 local = vec4(0.0);
      if (uRearReady) {
        vec4 q = uRearVP * vec4(reflectVec, 0.0);
        vec2 uv = q.xy / max(0.001, q.w) * 0.5 + 0.5;
        vec2 edge = min(uv, 1.0 - uv);
        if (q.w > 0.0 && min(edge.x, edge.y) > 0.0) {
          local = textureLod(uRear, uv, max(0.0, roughness * 13.0 - 0.65)) * smoothstep(0.0, 0.06, min(edge.x, edge.y));
        }
      } else {
        local = textureLod(uTrack, reflectVec, clamp(roughness * 8.0 + 0.4, 0.0, 5.0));
      }
      envMapColor.rgb += (local.rgb - local.a * envMapColor.rgb) * (1.0 - smoothstep(0.18, 0.55, roughness));
    }
    return envMapColor.rgb * envMapIntensity;
  `)

// Glass in car metres. Each bead darkens the upper rim and picks up the
// bright sky at the lower edge. Filter at the scale of the projected pane
// and leave the swept area ahead of the driver mostly clear.
const RAIN_ON_GLASS = /* glsl */`
uniform mat4 uGlassFromWorld;
uniform float uAirflow;
vec2 glassBead(vec2 uv, vec2 flow, float scale) {
  vec2 grid = uv * scale;
  vec2 id = floor(grid);
  vec3 k = vec3(turfHash(id), turfHash(id + 2.4), turfHash(id + 4.1));
  float age = fract(k.z + uTime * (0.38 + k.y * 0.48));
  vec2 scatter = vec2(turfHash(id + 0.73), turfHash(id - 2.3));
  vec2 at = fract(grid) - 0.5 - 0.48 * (scatter - 0.5);
  at -= flow * smoothstep(0.35, 1.0, age) * 0.135;
  float size = (0.042 + 0.084 * k.x * k.x) * (0.55 + 0.45 * smoothstep(0.0, 0.12, age));
  vec2 q = at / size;
  q -= flow * dot(q, flow) * 0.28;
  float d = length(q);
  float blur = min(1.35, 0.22 + 0.38 * length(fwidth(grid)) / size);
  float tint = 1.0 - smoothstep(1.0 - blur, 1.0 + blur, d);
  float alive = smoothstep(0.0, 0.06, age) * (1.0 - smoothstep(0.65, 1.0, age));
  float glint = 2.6 * exp(-3.6 * dot(q + vec2(0.24, 0.55), q + vec2(0.24, 0.55)));
  return vec2(tint * alive, glint);
}
void rainOnGlass(inout vec3 light, inout float alpha) {
  vec3 p = (uGlassFromWorld * vec4(vWorldPos, 1.0)).xyz;
  vec3 n = normalize(cross(dFdx(p), dFdy(p)));
  bool side = abs(n.x) > 0.7;
  vec2 uv = side ? p.zy : vec2(p.x, p.y * 0.72 - p.z * 0.69);
  vec2 flow = side ? vec2(-uAirflow, -0.4) : vec2(p.x * 0.4, mix(-0.45, 0.92, uAirflow));
  vec2 large = glassBead(TURF_ROT * uv, TURF_ROT * flow, 31.0);
  vec2 fine = glassBead(uv + 0.74, flow, 74.0);
  vec2 drop = large.x > fine.x * 0.62 ? large : vec2(fine.x * 0.62, fine.y);
  float rim = side ? 0.86 : 0.38 + 0.62 * smoothstep(0.32, 0.66, abs(p.x));
  float water = drop.x * rim * smoothstep(0.25, 0.7, uRain)
              * smoothstep(0.47, 0.59, p.y) * (1.0 - smoothstep(1.1, 1.48, abs(p.z)));
  light = mix(light, uHazeColor * (0.018 + drop.y), min(1.0, water * 6.0));
  alpha += 0.86 * water;
}
`

// The light the car keeps from itself (occlusion.ts), on what the sky and
// ground give: arches, sills, ducts and the cabin. Light bounced between
// pale surfaces fills a hollow (Jimenez et al. 2016), and reflections go
// with the share of the view that is open.
const VEHICLE_OCCLUSION = /* glsl */`
  {
    #ifdef FLIP_SIDED
      vec2 lost = vec2(1.0 - vSkyLoss.w);
    #elif defined(DOUBLE_SIDED)
      vec2 lost = gl_FrontFacing ? vSkyLoss.xy : vec2(1.0 - vSkyLoss.w);
    #else
      vec2 lost = vSkyLoss.xy;
    #endif
    vec2 open = 1.0 - clamp(lost, 0.0, 1.0);
    if (vSkyLoss.z > 0.1) {
      // A wheel turns under its arch: the tread is roofed over, the inner
      // face looks into the car and the outer face sees out past the wing.
      // Spokes are thin and few vertices carry them: what is baked errs dark.
      open = mix(open, vec2(1.0), vec2(0.2, 0.4));
      float outward = clamp((vSkyLoss.z - 0.6) * 2.5, -1.0, 1.0);
      float up = inverseTransformDirection(geometryNormal, viewMatrix).y;
      float roofed = mix(0.5, 0.93, smoothstep(-0.5, 0.7, up));
      open *= 1.0 - (outward > 0.0 ? mix(roofed, 0.12, outward) : mix(roofed, 0.88, -outward));
    }
    // From the seat the eye, or the camera's exposure, opens to the cabin.
    if (uInCabin) open = 0.12 + 0.88 * sqrt(open);
    vec3 pigment = min(material.diffuseColor, vec3(0.9));
    vec3 bounced = ((open.x * (2.0404 * pigment - 0.3324) + (0.6417 - 4.7951 * pigment)) * open.x + 2.7552 * pigment + 0.6903) * open.x;
    reflectedLight.indirectDiffuse *= max(vec3(open.x), bounced);
    #ifdef CAR_MIRROR
      if (seenBehind) open.y = 1.0;
    #endif
    float facing = saturate(dot(geometryNormal, geometryViewDir));
    reflectedLight.indirectSpecular *= computeSpecularOcclusion(facing, open.y, material.roughness);
    #ifdef USE_CLEARCOAT
      clearcoatSpecularIndirect *= computeSpecularOcclusion(facing, open.y, material.clearcoatRoughness);
    #endif
  }
`

// Glass has no colour of its own to speak of. What it shows is a tint over
// the cabin and, at full strength on top, the reflection: blended by the
// tint alone the sky in a windscreen would be a fifth as bright as in the
// paint beside it. Opacity becomes the light the pane holds back.
const GLASS_BLEND = /* glsl */`
  if (OTHER_CAR || !uInCabin) {
    float facing = saturate(dot(geometryNormal, geometryViewDir));
    float mirrored = 0.08 + 0.92 * pow(1.0 - facing, 5.0);
    float shown = 1.0 - (1.0 - diffuseColor.a) * (1.0 - mirrored);
    vec3 gloss = totalSpecular;
    #ifdef TONE_MAPPING
      // Straight to the screen the blend is of display values: a glint
      // brighter than white needs the opacity to show as one.
      shown = max(shown, saturate(dot(gloss, vec3(0.2126, 0.7152, 0.0722)) * toneMappingExposure * 0.5));
    #endif
    outgoingLight = ((totalDiffuse + totalEmissiveRadiance) * diffuseColor.a + gloss) / max(shown, 0.001);
    diffuseColor.a = shown;
  }
`

// Only explicitly named rear lamp materials. Leave glass covers, other
// lights, red paint, reflectors and calipers alone. The authored lens map
// shapes the light. Preserve red highlights through the camera response,
// with the full radiance available to the wet road and mirrors.
const STOP_LAMP = /* glsl */`
  float lensMask = diffuseColor.r / max(0.01, diffuse.r);
  #ifdef USE_EMISSIVEMAP
    if (emissive.r > 0.01) lensMask = totalEmissiveRadiance.r / emissive.r;
  #endif
  float lamp = uBrake * smoothstep(0.03, 0.7, lensMask) * exp(-uFogDensity * length(vViewPosition));
  gl_FragColor.rgb += lamp * (uReflectionCapture ? vec3(5.8, 0.035, 0.01) : vec3(1.9, 0.016, 0.005));
`

export function patchVehicle(root: THREE.Object3D, ownCar: boolean): THREE.IUniform<number> | null {
  const patched = new Set<THREE.Material>()
  const stop = { value: 0 }
  let hasLamps = false
  root.traverse(object => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh) return
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (!(material as THREE.MeshStandardMaterial).isMeshStandardMaterial || patched.has(material)) continue
      patched.add(material)
      const painted = (material as THREE.MeshPhysicalMaterial).clearcoat > 0 && /paint|bodywork|livery/i.test(material.name)
      const glass = ownCar && !!material.userData.replayGlass
      const mirror = ownCar && !!material.userData.replayMirror
      const name = material.name.toLowerCase().replace(/[^a-z]/g, '')
      const lamp = !material.transparent && !/glass|reverse|indicator|turnsignal|reflector|housing/.test(name) &&
        /(?:tail|rear|brake|stop)(?:lamp|light)|(?:lamp|light)(?:rear|brake|stop)/.test(name)
      if (lamp) hasLamps = true
      material.onBeforeCompile = shader => {
        Object.assign(shader.uniforms, VEHICLE_UNIFORMS)
        if (lamp) shader.uniforms.uBrake = stop
        shader.defines = { ...shader.defines, CAR_BODY: 1 }
        patchShader(shader, 'far', fragment => {
          let f = 'varying vec4 vSkyLoss;\n' + fragment.replace('#include <aomap_fragment>', `#include <aomap_fragment>\n${VEHICLE_OCCLUSION}`)
          // Black trim, rubber and carbon still return 2 % of the light.
          if (!material.userData.replayGlass) f = f.replace('#include <map_fragment>', `#include <map_fragment>
            diffuseColor.rgb = max(diffuseColor.rgb, vec3(0.02));`)
          f = f.replace('#include <envmap_physical_pars_fragment>', `
            uniform samplerCube uTrack;
            uniform bool uTrackReady;
            uniform bool uInCabin;
            uniform sampler2D uRear;
            uniform bool uRearReady;
            uniform mat4 uRearVP;
            uniform vec4 uRearCenter[3];
            uniform vec3 uRearNormal[3];
            ${BODY_REFLECTION}`)
          if (lamp) f = 'uniform float uBrake;\n' + f.replace('#include <colorspace_fragment>', STOP_LAMP + '\n#include <colorspace_fragment>')
          if (painted) f = f.replace('#include <lights_physical_fragment>', `
            #include <lights_physical_fragment>
            #ifdef USE_CLEARCOAT
              // Preserve the pigment, metalness and clearcoat masks. A
              // polished finish gets a tight free-surface reflection and
              // rain smooths it further, retaining the geometric AA term.
              float film = smoothstep(0.2, 0.8, uRain);
              float coat = material.clearcoat;
              material.clearcoat = mix(coat, 1.0, min(1.0, coat * (1.7 + film)));
              float floorRoughness = min(1.0, 0.045 + geometryRoughness);
              material.clearcoatRoughness = max(floorRoughness, material.clearcoatRoughness * (0.6 - 0.16 * film));
              material.roughness = max(floorRoughness, material.roughness * (1.0 - coat * 0.23));
            #endif`)
          if (mirror) f = f.replace('#include <normal_fragment_maps>', `
            #include <normal_fragment_maps>
            #define CAR_MIRROR
            bool seenBehind = false;
            if (uRearReady && metalnessFactor > 0.45) {
              for (int i = 0; i < 3; ++i) {
                vec3 offset = vWorldPos - uRearCenter[i].xyz;
                if (length(offset) < uRearCenter[i].w) {
                  // A slightly convex side mirror opens the field of view.
                  vec3 aim = mat3(viewMatrix) * normalize(uRearNormal[i] + offset * (i == 0 ? 0.0 : 1.15));
                  if (dot(aim, normal) > 0.62) {
                    normal = aim;
                    seenBehind = true;
                    roughnessFactor = 0.055;
                    metalnessFactor = 1.0;
                    diffuseColor.rgb = vec3(0.82);
                  }
                }
              }
            }`)
          if (glass) f = f.replace('void main() {', RAIN_ON_GLASS + 'void main() {')
          if (material.userData.replayGlass) f = f.replace('#include <lights_physical_fragment>', `
              #include <lights_physical_fragment>
              // Polished, and it reflects at both faces of the pane.
              material.roughness = max(0.05, min(material.roughness, 0.07 + geometryRoughness));
              material.specularColorBlended = max(material.specularColorBlended, vec3(0.075));`)
            .replace('#include <opaque_fragment>', `${GLASS_BLEND.replace('OTHER_CAR', String(!ownCar))}\n#include <opaque_fragment>`)
          if (glass) f = f.replace('#include <opaque_fragment>', `
              if (uInCabin) {
                diffuseColor.a *= 0.12;
                // Seen from inside, only the back of the outer pane gets wet.
                #ifdef FLIP_SIDED
                  if (uRain > 0.25) rainOnGlass(outgoingLight, diffuseColor.a);
                #elif defined(DOUBLE_SIDED)
                  if (uRain > 0.25 && !gl_FrontFacing) rainOnGlass(outgoingLight, diffuseColor.a);
                #endif
              }
              #include <opaque_fragment>`)
          return f
        }, 0)
      }
      material.customProgramCacheKey = () => `vehicle:${+ownCar}:${+mirror}:${+glass}:${+!!material.userData.replayGlass}:${+painted}:${+lamp}`
      material.needsUpdate = true
    }
  })
  return hasLamps ? stop : null
}
