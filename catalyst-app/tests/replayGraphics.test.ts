import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { circuit } from './fixtures/replayCircuit'
import { TrackEdges } from '../src/renderer/replay/align'
import { racingLine } from '../src/renderer/replay/racingLine'
import { cloudVolume } from '../src/renderer/replay/clouds'
import { patchCutoutMaterial } from '../src/renderer/replay/foliage'
import { autumnColour, lookFor, SEASON_CHOICES, trackDate, WEATHER_CHOICES } from '../src/renderer/replay/weather'
import { mirrorView, rearViewsOf } from '../src/renderer/replay/reflections'
import { CAR_LAYER, WORLD_LAYER } from '../src/renderer/replay/shadows'
import { RoadModel } from '../src/renderer/replay/road'
import { buildKerbs, buildRoadSurface, buildShoulders } from '../src/renderer/replay/roadMesh'
import { gridHeight, latAt, lonAt } from '../src/renderer/replay/geo'
import { buildTerrain, estimateTerrain, UNDER_ROAD_M } from '../src/renderer/replay/terrain'
import { LapPath } from '../src/renderer/replay/lapPath'
import { TracksideCamera } from '../src/renderer/replay/trackside'
import { normalizeRoute, REPLAY_CAMERAS } from '../src/renderer/routes'

test('only masked wire blends, preserving solid fence posts, foliage and shadow cut-offs', () => {
  const map = new THREE.Texture()
  for (const name of ['CHAINFENCE02', 'FENCE MESH1', 'FENCEWIRES01', 'Catch_Net', 'wire-mesh']) {
    const wire = new THREE.MeshStandardMaterial({ name, map, alphaTest: 0.35 })
    patchCutoutMaterial(wire, 'object')
    assert.ok(wire.transparent && !wire.alphaToCoverage && !wire.depthWrite && wire.depthTest, name)
    assert.equal(wire.alphaTest, 0.35)
    assert.equal(wire.userData.surfaceKind, 'object')
  }
  const post = new THREE.MeshStandardMaterial({ name: 'FENCE POST1', map })
  const sign = new THREE.MeshStandardMaterial({ name: 'SIGN', map, alphaTest: 0.4 })
  const tree = new THREE.MeshLambertMaterial({ name: 'FENCELINE TREES', map, alphaTest: 0.3 })
  patchCutoutMaterial(post, 'object')
  patchCutoutMaterial(sign, 'object')
  patchCutoutMaterial(tree, 'foliage')
  for (const m of [post, sign, tree]) assert.ok(!m.transparent && m.depthWrite, m.name)
  assert.ok(tree.alphaToCoverage && sign.alphaToCoverage)
})

test('all public cameras survive URL normalization, including Trackside', () => {
  assert.ok(REPLAY_CAMERAS.includes('trackside'))
  for (const view of REPLAY_CAMERAS) {
    const route = normalizeRoute('/replay/session', '?lap=3&view=' + view)
    assert.equal(route.error, undefined)
    assert.equal(route.url, '/replay/session?lap=3&view=' + view)
  }
  assert.ok(normalizeRoute('/replay/session', '?view=fly').error)
})

test('trackside pans from a fixed mount and keeps a car in frame, including after a seek', () => {
  const { lap, frame, track } = circuit()
  const path = new LapPath(lap, frame, track.totalDistM)
  const road = new RoadModel(track, frame)
  road.setFlatHeights(track.line.dist.map(() => 0))
  let height = 0
  const world = { road, surface: () => height }
  const tripod = new TracksideCamera()
  const view = new THREE.PerspectiveCamera()
  function shot(time: number) {
    const p = path.pose(time)
    const at = new THREE.Vector3(p.x, height, p.z)
    tripod.update(view, world, path, time, at, p, null)
    view.updateMatrixWorld()
    assert.ok(view.fov > 0 && view.fov < 120)
    for (const a of [-2.25, 2.25]) for (const b of [-1, 1]) for (const y of [0, 1.35]) {
      const corner = new THREE.Vector3(p.x + a * p.fx + b * p.fz, height + y, p.z + a * p.fz - b * p.fx)
      corner.project(view)
      assert.ok(Math.max(Math.abs(corner.x), Math.abs(corner.y), Math.abs(corner.z)) < 1)
    }
    return view.position.clone()
  }
  for (const aspect of [9 / 16, 16 / 9]) {
    view.aspect = aspect
    const first = shot(0)
    assert.deepEqual(shot(1000), first)
    for (let t = 0; t <= path.durationMs; t += 100) shot(t)
    assert.notDeepEqual(shot(path.durationMs), first)
    assert.deepEqual(shot(0), first)
    height += 3
    tripod.reset()
    assert.ok(Math.abs(shot(0).y - first.y - 3) < 1e-8)
  }
})

test('automatic season uses the track calendar, including southern and local midnight boundaries', () => {
  const { scene } = circuit()
  const c = scene.conditions!
  for (const [lat, seasons] of [
    [36, ['winter', 'spring', 'summer', 'fall']],
    [-36, ['summer', 'fall', 'winter', 'spring']],
  ] as const) {
    scene.track.line.lat.fill(lat)
    for (let month = 1; month <= 12; month++) {
      c.localStart = `2026-${String(month).padStart(2, '0')}-01 00:01:00`
      assert.equal(lookFor(scene, 'auto').season, seasons[Math.floor(month / 3) % 4], `${lat}°, month ${month}`)
    }
  }
  scene.track.line.lat.fill(36)
  c.localStart = '2024-02-29 23:55:00'
  c.utcStart = '2024-03-01T04:55:00Z'
  c.utcOffsetMin = -300
  assert.equal(lookFor(scene, 'auto').season, 'winter')
  scene.sessionStart = c.localStart = null
  assert.equal(trackDate(scene), '2024-02-29')
  assert.equal(lookFor(scene, 'sunny').season, 'winter')
  c.utcOffsetMin = null
  assert.equal(trackDate(scene), '2024-02-29')
  delete scene.conditions
  scene.sessionStart = '2026-10-30 16:40:46'
  assert.equal(lookFor(scene, 'auto').season, 'fall')
  for (const date of [null, '', 'unknown', '2026-02-29', '2026-13-01']) {
    scene.sessionStart = date
    assert.equal(trackDate(scene), null)
    assert.equal(lookFor(scene, 'auto').season, 'summer')
  }
})

test('leaves turn gradually, earlier towards the pole, and only in fall', () => {
  const vir = 36.57
  assert.equal(autumnColour('2026-09-22', vir), 0)
  const early = autumnColour('2026-10-10', vir)
  assert.ok(early > 0.3 && early < 0.7, `10 October: ${early}`)
  assert.equal(autumnColour('2026-10-30', vir), 1)
  assert.ok(autumnColour('2026-10-10', 45) > early)
  assert.equal(autumnColour('2026-03-10', -vir), 0)
  assert.ok(autumnColour('2026-05-10', -vir) > 0.9)
  const { scene } = circuit()
  scene.track.line.lat.fill(vir)
  scene.conditions!.localStart = '2026-09-22 15:30:00'
  assert.deepEqual([lookFor(scene, 'auto').season, lookFor(scene, 'auto').autumn], ['fall', 0])
  assert.equal(lookFor(scene, 'auto', 'fall').autumn, 1)
  assert.equal(lookFor(scene, 'auto', 'winter').autumn, 0)
})

test('rubber follows the smoothest line round, inside the edges, thickest where cars brake and turn', () => {
  // Two 400 m straights joined by half circles of 60 m radius, 12 m wide, run anticlockwise.
  const left: number[] = [], right: number[] = []
  const put = (x: number, z: number, ax: number, az: number) => { left.push(x + ax * 6, z + az * 6); right.push(x - ax * 6, z - az * 6) }
  for (let s = 0; s < 400; s += 4) put(s, 60, 0, -1)
  for (let a = 0; a < Math.PI; a += 4 / 60) put(400 + 60 * Math.sin(a), 60 * Math.cos(a), -Math.sin(a), -Math.cos(a))
  for (let s = 0; s < 400; s += 4) put(400 - s, -60, 0, 1)
  for (let a = 0; a < Math.PI; a += 4 / 60) put(-60 * Math.sin(a), -60 * Math.cos(a), Math.sin(a), Math.cos(a))
  const edges = new TrackEdges(left, right)
  const line = racingLine(edges)
  assert.ok(edges.closed)
  for (const o of line.offset) assert.ok(Math.abs(o) <= 6 - 1.1, `${o} m off the centre`)
  const straight = 50, apex = 100 + Math.round(Math.PI * 60 / 8)
  assert.ok(line.offset[apex] > 3, `inside at the apex: ${line.offset[apex]}`)
  assert.ok(line.offset[97] < -1, `outside at the turn-in: ${line.offset[97]}`)
  assert.ok(line.rubber[apex] > line.rubber[straight] + 0.3, `${line.rubber[apex]} against ${line.rubber[straight]}`)
  for (const r of line.rubber) assert.ok(r >= 0.29 && r <= 1.001)
})

test('every season can be previewed independently of weather, track state, wind and sun', () => {
  const { scene } = circuit()
  scene.conditions!.surface = 'damp'
  const before = structuredClone(scene)
  for (const weather of WEATHER_CHOICES) {
    const original = lookFor(scene, weather)
    for (const season of SEASON_CHOICES) {
      assert.deepEqual(lookFor(scene, weather, season), { ...original, season: season === 'auto' ? 'summer' : season, autumn: season === 'fall' ? 1 : 0 })
    }
    assert.deepEqual(lookFor(scene, weather, 'auto'), original)
  }
  assert.deepEqual(scene, before)
})

test('only identified hardwoods and wide tree lines get bare winter maps on a converted circuit', () => {
  function tree(name: string, file: string, width = 512) {
    const map = new THREE.Texture()
    map.name = file
    map.image = { width, height: 512 }
    const material = new THREE.MeshLambertMaterial({ name, map, alphaTest: 0.4 })
    patchCutoutMaterial(material, 'foliage')
    return material.userData.winterTile
  }
  assert.equal(tree('24 - Default', 'OAKTREE6.dds'), 0)
  assert.equal(tree('TREE03', 'MAPLE3.dds'), 1)
  assert.equal(tree('TREE02', 'SYCAMORE2.dds'), 2)
  assert.equal(tree('WILLOWOAK3', 'OAKTREE1.dds'), 3)
  assert.equal(tree('TREELINE1', 'TREELINE1_MOD.dds', 2048), 'woodline')
  for (const name of ['TREE_LOLLOBY03', 'treea.dds', 'treeb.dds', 'pine', 'DEAD TREE', 'GRANDSTANDFRAME', 'BUSHES', 'unknown']) {
    assert.equal(tree(name, name), undefined, name)
  }
  assert.equal(tree('maple', 'many.dds', 2048), undefined)
})

test('weather previews leave the recorded time, surface and wind intact', () => {
  const { scene } = circuit()
  const before = structuredClone(scene)
  const recorded = lookFor(scene, 'auto')
  assert.equal(recorded.windMps, 2)
  assert.equal(recorded.windToDeg, 100)
  assert.equal(recorded.wetness, 0)
  const evening = lookFor(scene, 'golden')
  assert.ok(Math.abs(evening.sun.elevationDeg - 7) < 0.1)
  assert.ok(evening.sun.azimuthDeg > 180)
  assert.ok(recorded.sun.elevationDeg > evening.sun.elevationDeg)
  assert.equal(lookFor(scene, 'wet').wetness, 1)
  assert.deepEqual(lookFor(scene, 'auto'), recorded)
  assert.deepEqual(scene, before)
  delete scene.conditions
  scene.sessionStart = null
  for (const choice of WEATHER_CHOICES) {
    const look = lookFor(scene, choice)
    assert.ok(look.sun.elevationDeg >= 4 && Number.isFinite(look.sun.azimuthDeg))
    assert.ok(look.visibilityKm > 0)
  }
})

test('rain and surface water are independent when the driver corrects the surface', () => {
  const { scene } = circuit()
  const c = scene.conditions!
  c.description = 'Heavy Rain'
  assert.equal(lookFor(scene, 'auto').wetness, 1)
  c.surface = 'dry'
  assert.equal(lookFor(scene, 'auto').wetness, 0)
  assert.equal(lookFor(scene, 'auto').rain, 1)
  c.surface = 'mixed'
  assert.equal(lookFor(scene, 'auto').wetness, 0.5)
  c.surface = 'wet'
  c.description = 'Fair'
  assert.equal(lookFor(scene, 'auto').rain, 0)
  assert.equal(lookFor(scene, 'auto').wetness, 1)
  assert.equal(lookFor(scene, 'sunny').wetness, 0)
})

test('a new replay samples the same filtered, periodic cloud field', () => {
  const a = cloudVolume(), b = cloudVolume()
  assert.equal(a.format, THREE.RedFormat)
  assert.equal(a.generateMipmaps, true)
  for (const wrap of [a.wrapS, a.wrapT, a.wrapR]) assert.equal(wrap, THREE.RepeatWrapping)
  const { data, width, height, depth } = a.image
  assert.equal(data!.byteLength, width * height * depth)
  assert.deepEqual(data, b.image.data)
  const pixels = data as Uint8Array
  assert.ok(pixels.some(n => n > 180) && pixels.some(n => n < 80))
  a.dispose()
  b.dispose()
})

test('a rear-view panel can share chrome trim and keeps its position in the fitted car frame', () => {
  const car = new THREE.Group()
  car.position.set(100, 15, 40)
  car.rotation.set(0.2, 2, 0)
  const chrome = new THREE.MeshStandardMaterial({ name: 'Chrome', metalness: 0.85, roughness: 0.6 })
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.055), chrome)
  panel.rotation.y = Math.PI - 0.1
  panel.position.set(0, 0.93, 0.2)
  const trim = new THREE.Mesh(new THREE.BoxGeometry(1, 0.02, 0.04), chrome)
  trim.position.set(0, 0.35, 0.6)
  car.add(panel, trim)
  const center = rearViewsOf(car)[0]!
  assert.ok(Math.abs(center.x) < 1e-6 && Math.abs(center.y - 0.93) < 1e-6 && Math.abs(center.z - 0.2) < 1e-6)
  assert.ok(center.w > 0.12 && center.w < 0.14)
  panel.position.x = 0.92
  const [inside, left, right] = rearViewsOf(car)
  assert.equal(inside, null)
  assert.ok(left && Math.abs(left.x - 0.92) < 1e-6)
  assert.equal(right, null)
  chrome.metalness = 0
  assert.deepEqual(rearViewsOf(car), [null, null, null])
})

test('a banked road reflects the eye, keeps points on the plane fixed, and excludes the pavement', () => {
  const root = new THREE.Group()
  root.position.set(100, -17, 200)
  root.rotation.set(0.23, -1.25, 0.11)
  root.updateMatrixWorld()
  const camera = new THREE.PerspectiveCamera(62, 1.8, 0.05, 800)
  camera.position.copy(root.localToWorld(new THREE.Vector3(2.1, 1.7, -5)))
  camera.lookAt(root.position)
  camera.rotateZ(0.13)
  camera.updateMatrixWorld()
  const reflected = new THREE.PerspectiveCamera(), plane = new THREE.Vector4()
  assert.equal(mirrorView(camera, root, reflected, plane), true)
  reflected.updateMatrixWorld()
  const height = (p: THREE.Vector3) => plane.dot(new THREE.Vector4(p.x, p.y, p.z, 1))
  assert.ok(Math.abs(height(camera.position) + height(reflected.position)) < 1e-8)
  for (const v of [[0, 0, 3], [-1, 0, -1], [0.45, 0, 1.9]]) {
    const point = root.localToWorld(new THREE.Vector3(...v))
    const a = point.clone().project(camera), b = point.clone().project(reflected)
    assert.ok(Math.abs(a.x - b.x) < 1e-8 && Math.abs(a.y + b.y) < 1e-8)
  }
  assert.equal(reflected.layers.isEnabled(WORLD_LAYER), true)
  assert.equal(reflected.layers.isEnabled(CAR_LAYER), true)
  assert.equal(reflected.layers.isEnabled(0), false)
  assert.equal(camera.layers.mask, 1)
  camera.position.copy(root.position)
  assert.equal(mirrorView(camera, root, reflected, plane), false)
})

test('without a survey, the ground joins high and low sections without moving the road', () => {
  const { track, frame } = circuit()
  frame.baseM = 213
  const road = new RoadModel(track, frame)
  road.setFlatHeights(road.cx.map(x => x * 0.11))
  const before = road.heights.slice()
  const { grid, info } = estimateTerrain(road, frame)
  const raster = { ...info.grid, area: info.area }
  const ground = (x: number) => gridHeight(grid, raster, latAt(frame, 0), lonAt(frame, x)) - frame.baseM
  assert.ok(grid.every(Number.isFinite))
  assert.ok(ground(-70) < -6 && ground(70) > 6 && Math.abs(ground(0)) < 1)
  const { mesh } = buildTerrain(info, grid, frame, road, null)
  const position = (mesh.children[0] as THREE.Mesh).geometry.getAttribute('position')
  let checked = 0
  for (let i = 0; i < grid.length; i++) {
    const x = position.getX(i), z = position.getZ(i)
    const s = road.nearest(x, z)
    if (s < 0) continue
    const { h, o } = road.surface(x, z, s)
    if (Math.abs(o) > track.widthM / 2) continue
    assert.ok(Math.abs(position.getY(i) - (h - UNDER_ROAD_M)) < 1e-4)
    checked++
  }
  assert.ok(checked > 200)
  assert.deepEqual(road.heights, before)
  road.setFlatHeights(new Float32Array(road.n))
  assert.ok(estimateTerrain(road, frame).grid.every(h => h === frame.baseM))
})

test('generated asphalt and shoulders face upward and share the terrain’s north-up image coordinates', () => {
  const { track, frame } = circuit()
  const road = new RoadModel(track, frame)
  road.setFlatHeights(track.line.dist.map(() => 0))
  const shoulder = buildShoulders(road, { map: new THREE.Texture(), frame, area: track.area })
  for (const mesh of [buildRoadSurface(road), shoulder]) {
    const n = mesh.geometry.getAttribute('normal')
    for (let i = 0; i < n.count; i++) assert.ok(n.getY(i) > 0.95)
  }
  const p = shoulder.geometry.getAttribute('position'), uv = shoulder.geometry.getAttribute('uv')
  const { north, south, east, west } = track.area
  for (let i = 0; i < p.count; i++) {
    assert.ok(Math.abs(uv.getX(i) - (lonAt(frame, p.getX(i)) - west) / (east - west)) < 1e-6)
    assert.ok(Math.abs(uv.getY(i) - (north - latAt(frame, p.getZ(i))) / (north - south)) < 1e-6)
  }
  assert.equal(buildKerbs(road, []), null)
  for (const direction of ['left', 'right'] as const) {
    const kerb = buildKerbs(road, [{ ...track.corners[0], direction }], 'Virginia International Raceway')!
    kerb.geometry.computeBoundingBox()
    assert.ok(kerb.geometry.boundingBox!.max.y > 0.04)
    assert.ok(kerb.geometry.getAttribute('position').array.every(Number.isFinite))
  }
})
