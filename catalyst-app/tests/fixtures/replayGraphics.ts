import * as THREE from 'three'
import { circuit } from './replayCircuit'
import { CAR_PRESETS } from '../../src/shared/replay'
import { ReplayEngine } from '../../src/renderer/replay/engine'
import { LapPath } from '../../src/renderer/replay/lapPath'
import { lookFor } from '../../src/renderer/replay/weather'
import { buildWorld, type TerrainData } from '../../src/renderer/replay/world'
import { ensureDetailTextures, WORLD_UNIFORMS } from '../../src/renderer/replay/surfaces'
import { PAVEMENT_UNIFORMS, VEHICLE_UNIFORMS } from '../../src/renderer/replay/reflections'
import { CONTACT_UNIFORMS } from '../../src/renderer/replay/contact'
import { patchCutoutMaterial } from '../../src/renderer/replay/foliage'

function check(condition: unknown, why: string) {
  if (!condition) throw new Error(why)
}

const frame = () => new Promise(requestAnimationFrame)

// Black wire on white. Vary the texture footprint through the mip chain
// without changing the area measured. A threshold on the last mip would
// give either a solid wall or a completely missing fence.
function checkFence(renderer: THREE.WebGLRenderer) {
  const size = 64
  const texels = new Uint8Array(16 * 16 * 4)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    if ((x + y) % 8 === 0 || (x - y + 3) % 8 === 0) texels[(y * 16 + x) * 4 + 3] = 255
  }
  const map = new THREE.DataTexture(texels, 16, 16)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.generateMipmaps = true
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.needsUpdate = true
  const material = new THREE.MeshStandardMaterial({ name: 'FENCE MESH1', alphaTest: 0.35, map })
  patchCutoutMaterial(material, 'object')
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0xffffff)
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  scene.add(mesh)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2)
  camera.position.z = 1
  const pixels = new Uint8Array(size * size * 4)
  const previous = renderer.getRenderTarget()
  for (const samples of [0, 4]) {
    const target = new THREE.WebGLRenderTarget(size, size, { samples })
    try {
      for (const repeat of [1, 4, 8, 16, 32, 64, 256, 1024]) {
        map.repeat.setScalar(repeat)
        renderer.setRenderTarget(target)
        renderer.render(scene, camera)
        renderer.setRenderTarget(previous)
        renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels)
        let wire = 0
        for (let i = 0; i < pixels.length; i += 4) wire += 255 - pixels[i]
        const coverage = wire / (size * size * 255)
        check(Math.abs(coverage - 0.25) < 0.03, `Fence coverage ${coverage} at ${repeat} repeats, ${samples} samples`)
      }
    } finally {
      renderer.setRenderTarget(previous)
      target.dispose()
    }
  }
  mesh.geometry.dispose()
  material.dispose()
  map.dispose()
}

async function terrain(): Promise<TerrainData> {
  const tile = document.createElement('canvas')
  tile.width = tile.height = 256
  const ctx = tile.getContext('2d')!
  ctx.fillStyle = '#51673e'
  ctx.fillRect(0, 0, 256, 256)
  const image = await new Promise<Blob | null>(resolve => tile.toBlob(resolve))
  const area = { north: 36.5516, south: 36.5484, west: -79.212, east: -79.208 }
  const grid = { width: 128, height: 128, minM: 100, maxM: 100 }
  return {
    info: { key: 'synthetic', area, grid, imagery: { width: 256, height: 256 }, attribution: '' },
    image, grid: new Float32Array(128 * 128).fill(100),
    sample: async points => new Float32Array(points.length / 2).fill(100),
  }
}

export async function smoke() {
  const { scene, lap, track } = circuit()
  const stage = document.getElementById('stage')!
  localStorage.setItem('catalyst:replay-profile', 'standard')
  const e = new ReplayEngine(stage)
  const gl = e.renderer.getContext()
  const render = async () => {
    // Read the actual canvas while its drawing buffer is still available.
    e.invalidate(4)
    await frame()
    await frame()
    await frame()
    const pixels = new Uint8Array(640 * 360 * 4)
    gl.readPixels(0, 0, 640, 360, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    const error = gl.getError()
    check(error === gl.NO_ERROR, 'WebGL error ' + error)
    let min = 255, max = 0
    for (let i = 1; i < pixels.length; i += 68) {
      min = Math.min(min, pixels[i])
      max = Math.max(max, pixels[i])
    }
    check(max - min > 40, 'No visible scene')
    return pixels
  }
  try {
    checkFence(e.renderer)
    e.setGraphics('high')
    e.setLook(lookFor(scene, 'sunny'))
    const world = await buildWorld(track, await terrain(), lap, 4)
    check(world.trees > 0, 'No trees in the synthetic world')
    const kerb = (world.group.getObjectByName('kerbs') as THREE.Mesh).geometry.getAttribute('position')
    let top = 0
    for (let i = 1; i < kerb.count; i++) if (kerb.getY(i) > kerb.getY(top)) top = i
    const x = kerb.getX(top), z = kerb.getZ(top)
    check(kerb.getY(top) > 0.05 && Math.abs(world.surface!(x, z, 0) - kerb.getY(top)) < 1e-5, 'Kerb contact differs from its mesh')
    check(Number.isNaN(world.surface!(x, z, -5)), 'Kerb affects the road under a bridge')
    e.setWorld(world)
    e.setLap(new LapPath(lap, world.frame, track.totalDistM))
    e.setCar(CAR_PRESETS['LOTUS EXIGE'], null, null)
    e.seek(2300)
    await ensureDetailTextures(4)
    check(WORLD_UNIFORMS.uDetail.value!.width > 1 && WORLD_UNIFORMS.uTurf.value!.width > 1, 'Missing detail textures')
    await e.prepare()
    const dry = await render()
    const footprints = CONTACT_UNIFORMS.uFootprint.value
    check(footprints[0].z === 1 && !footprints[1].z, 'Expected one set of tyre shadows')
    check(VEHICLE_UNIFORMS.uTrackReady.value && !PAVEMENT_UNIFORMS.uMirrorReady.value, 'Wrong dry reflections')
    // Change seasons on the paused circuit. Leaves and evergreens share an
    // atlas in summer. Only the hardwoods should change maps in winter.
    const trees = world.group.getObjectByName('trees')!.children as THREE.InstancedMesh[]
    const crowns = [...new Set(trees.map(t => t.material as THREE.MeshLambertMaterial))]
    const summer = crowns.map(m => m.map)
    const changes = (pixels: Uint8Array) => pixels.reduce((n, c, i) => n + +(Math.abs(dry[i] - c) > 7), 0)
    check(crowns.some(m => m.userData.winterTile == null) && crowns.some(m => m.userData.winterTile != null), 'Missing tree varieties')
    e.setLook(lookFor(scene, 'sunny', 'winter'))
    e.setLook(lookFor(scene, 'sunny', 'fall')) // overtake the pending image
    check(changes(await render()) > 1000, 'No fall colour in the frame')
    check(crowns.every((m, i) => m.map === summer[i]), 'Late winter image replaced fall trees')
    e.setLook(lookFor(scene, 'sunny', 'winter'))
    await e.prepare()
    check(changes(await render()) > 1000, 'No winter colour in the frame')
    check(trees.every(t => {
      const m = t.material as THREE.MeshLambertMaterial
      const changed = m.map !== summer[crowns.indexOf(m)]
      const bare = t.geometry.getAttribute('uv') === t.geometry.getAttribute('winterUv')
      return m.userData.winterTile == null ? !changed && !bare : changed && bare
    }), 'Expected bare branches on hardwoods and unchanged pines')
    e.setLook(lookFor(scene, 'sunny', 'spring'))
    check(changes(await render()) > 1000, 'No spring growth in the frame')
    check(crowns.every((m, i) => m.map === summer[i] && m.alphaTest === 0.43), 'Leaf maps or cut-offs not restored')
    e.setLook(lookFor(scene, 'sunny'))
    check(changes(await render()) < 1000, 'Did not return to the same summer view')
    e.setLook(lookFor(scene, 'wet'))
    const wet = await render()
    check(PAVEMENT_UNIFORMS.uMirrorReady.value, 'Missing wet reflection')
    check(wet.some((c, i) => Math.abs(dry[i] - c) > 30), 'Weather did not change the frame')
    e.setView('driver')
    await render()
    check(!footprints[0].z, 'Camera car casts a contact shadow in the cabin')
    check(VEHICLE_UNIFORMS.uRearReady.value && VEHICLE_UNIFORMS.uRearCenter.value.every(panel => panel.w > 0),
      'Missing mirrors on the generated car')
    e.setView('trackside')
    await render()
    const now = WORLD_UNIFORMS.uTime.value
    await render()
    check(WORLD_UNIFORMS.uTime.value === now, 'Weather advanced while paused')
    // A synthetic imported body with a pane and a chrome mirror. Real
    // model materials exercise different shader paths than the placeholder.
    const model = new THREE.Group()
    const preset = CAR_PRESETS['LOTUS EXIGE']
    const paint = new THREE.MeshPhysicalMaterial({ name: 'Paint', color: 0x709ab2, clearcoat: 0.7, clearcoatRoughness: 0.08 })
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.4, preset.fit.lengthM), paint)
    body.position.y = 0.2
    const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false })
    glass.userData.replayGlass = true
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.65), glass)
    pane.position.set(0, 0.86, 0.51)
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.07),
      new THREE.MeshStandardMaterial({ name: 'mirror', metalness: 0.9, roughness: 0.2 }))
    panel.position.set(0, 1.03, 0.25)
    panel.rotation.y = Math.PI
    model.add(body, pane, panel)
    e.setView('driver')
    e.setCar(preset, model, { ...preset.fit, staticWheels: true })
    e.setGhost(new LapPath(lap, world.frame, track.totalDistM))
    e.setGhostOffset(-800)
    e.setRival({ model: null, name: 'Rival', preset: CAR_PRESETS['CHEVROLET CORVETTE'], fit: null, color: 0xff4400 })
    await e.prepare()
    await render()
    check(VEHICLE_UNIFORMS.uRearReady.value && !VEHICLE_UNIFORMS.uTrackReady.value, 'Missing rear view')
    check(VEHICLE_UNIFORMS.uRearCenter.value[0].w > 0 && VEHICLE_UNIFORMS.uAirflow.value > 0, 'No mirror or wet glass')
    e.setView('both')
    await render()
    check(footprints.every(foot => foot.z > 0), 'Missing the competing car’s contact shadow')
    check(!VEHICLE_UNIFORMS.uInCabin.value && VEHICLE_UNIFORMS.uTrackReady.value, 'Did not leave the cabin')
    e.setGraphics('medium')
    e.setView('garmin')
    await render()
    check(!VEHICLE_UNIFORMS.uRear.value && !VEHICLE_UNIFORMS.uTrack.value && !PAVEMENT_UNIFORMS.uMirror.value, 'Retained high-quality targets')
    e.setGraphics('low')
    e.setView('driver')
    e.setLook(lookFor(scene, 'golden'))
    e.seek(3500)
    await render()
    check(WORLD_UNIFORMS.uTime.value === 3.5, 'Weather did not follow seek')
    e.setGraphics('high')
    e.setView('chase')
    e.setLook(lookFor(scene, 'wet', 'winter'))
    await render()
    for (let attempt = 0; attempt < 2; attempt++) {
      const loss = gl.getExtension('WEBGL_lose_context')
      if (!loss) break
      const canvas = e.renderer.domElement
      const lost = new Promise(done => canvas.addEventListener('webglcontextlost', done, { once: true }))
      const back = new Promise(done => canvas.addEventListener('webglcontextrestored', done, { once: true }))
      loss.loseContext()
      await lost
      await frame()
      loss.restoreContext()
      await back
      await ensureDetailTextures(4)
      await render()
      check(PAVEMENT_UNIFORMS.uMirrorReady.value && VEHICLE_UNIFORMS.uTrackReady.value, 'Reflections lost after restoration')
    }
    const offline = await buildWorld(track, null, lap, 4)
    e.setWorld(offline)
    check(crowns.every((m, i) => m.map === summer[i]), 'The old world disposed the shared winter texture')
    await e.prepare()
    check(offline.note?.includes('estimated') && offline.trees > 0 && !offline.edges, 'Missing offline terrain or notice')
    const trunk = new THREE.Matrix4()
    for (const tile of offline.group.getObjectByName('trees')!.children as THREE.InstancedMesh[]) {
      const m = tile.material as THREE.MeshLambertMaterial
      if (m.userData.winterTile != null) check(tile.geometry.getAttribute('uv') === tile.geometry.getAttribute('winterUv'), 'Winter lost on track switch')
      for (let i = 0; i < tile.count; i++) {
        tile.getMatrixAt(i, trunk)
        const x = trunk.elements[12], z = trunk.elements[14]
        const s = offline.road.nearest(x, z, 85)
        check(s < 0 || Math.hypot(offline.road.cx[s] - x, offline.road.cz[s] - z) >= 85, 'Illustrative trees too close to the course')
      }
    }
    await render()
  } finally {
    e.dispose()
  }
  check(!WORLD_UNIFORMS.uDetail.value && !WORLD_UNIFORMS.cloudNoise.value, 'Texture references survived dispose')
  check(!PAVEMENT_UNIFORMS.uMirror.value && !VEHICLE_UNIFORMS.uTrack.value && !VEHICLE_UNIFORMS.uRear.value, 'Reflection targets survived dispose')
  check(CONTACT_UNIFORMS.uFootprint.value.every(foot => !foot.z), 'Contact shadows survived dispose')
}
