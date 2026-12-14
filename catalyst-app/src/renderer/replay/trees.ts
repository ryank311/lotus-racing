// Aerial woodland mask, sampled in metres and drawn as instanced crowns.
// Each pair of cutouts shades as one canopy from either side.
import * as THREE from 'three'
import type { TerrainRaster } from './terrain'
import { gridHeight, imagePos, latAt, lonAt, type LocalFrame } from './geo'
import type { RoadModel } from './road'
import { patchCutoutMaterial } from './foliage'

const MAX_TREES = 45_000
const TILE_M = 400
/** No trees this close to the tarmac edge. */
const CLEAR_M = 15

// UVs are local to each quadrant of woodland.webp. Trunks sit at
// different places in the source. Rotate around the base of each trunk.
const TRUNKS = [[0.57, 0.94], [0.48, 0.95], [0.54, 0.88], [0.44, 0.87]]
const SPECIES = ['oak', 'maple', 'evergreen', 'sycamore'] as const

function treeGeometry(species: number): THREE.BufferGeometry {
  const [root, bottom] = TRUNKS[species]
  const pos: number[] = [], uv: number[] = [], winter: number[] = [], normals: number[] = [], indices: number[] = []
  for (let k = 0; k < 2; k++) {
    const a = k * Math.PI / 2, x = Math.cos(a), z = Math.sin(a)
    for (const y of [0, 0.45, 1]) {
      for (const u of [0, root, 1]) {
        const side = (u - root) * 1.1
        pos.push(x * side, y, z * side)
        // The normal turns upwards at the crown, out at its widest.
        const n = new THREE.Vector3(x * side, 0.2 + y * y, z * side).normalize()
        normals.push(n.x, n.y, n.z)
        uv.push(((species % 2) + 0.005 + u * 0.99) / 2, 1 - (Math.floor(species / 2) + bottom * (1 - y) + 0.03 * y) / 2)
        // Keep both crossed faces joined at the trunk. The bare atlas has
        // a centred trunk and the same top-down UVs as a single model tree.
        winter.push(u === root ? 0.5 : u, 1 - y)
      }
    }
    for (const j of [0, 1, 3, 4]) {
      const i = k * 9 + j
      indices.push(i, i + 1, i + 3, i + 1, i + 4, i + 3)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geometry.setAttribute('winterUv', new THREE.Float32BufferAttribute(winter, 2))
  geometry.setIndex(indices)
  return geometry
}

interface Tree { matrix: THREE.Matrix4; tint: THREE.Color }

export async function buildTrees(road: RoadModel, pixels: ImageData | null, info: TerrainRaster, grid: Float32Array, frame: LocalFrame): Promise<{ mesh: THREE.Group; count: number } | null> {
  const raster = { width: info.grid.width, height: info.grid.height, area: info.area }
  // Forest: dark, green-leaning pixels, averaged over a 3 × 3 patch.
  const forest = (x: number, z: number) => {
    // Only used without any terrain data. Break up the empty horizon.
    if (!pixels) {
      return Math.cos(x / 51 + z / 84) + Math.sin(z / 42 - x / 116) + 0.6 * Math.cos(z / 17 + x / 22) > -0.4
    }
    const { width, height, data } = pixels
    const lat = latAt(frame, z), lon = lonAt(frame, x)
    const [px, py] = imagePos(info.area, width, height, lat, lon)
    const i = Math.round(px), j = Math.round(py)
    if (i < 1 || j < 1 || i >= width - 1 || j >= height - 1) return false
    let r = 0, g = 0, b = 0
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const k = ((j + dy) * width + i + dx) * 4
      r += data[k]; g += data[k + 1]; b += data[k + 2]
    }
    r /= 9; g /= 9; b /= 9
    const lum = 0.299 * r + 0.587 * g + 0.114 * b
    return lum > 12 && lum < 118 && g >= r - 2 && g - (r + b) / 2 > 4
  }
  const west = info.area.west, east = info.area.east, south = info.area.south, north = info.area.north
  const x0 = (west - frame.lon0) * frame.mx, x1 = (east - frame.lon0) * frame.mx
  const z0 = -(north - frame.lat0) * frame.mz, z1 = -(south - frame.lat0) * frame.mz
  // Spacing so the forest fills without passing the cap.
  let seed = 12345
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const candidates: Array<[number, number]> = []
  const probe = pixels ? 12 : Math.max(16, Math.sqrt((x1 - x0) * (z1 - z0) / 18_000))
  for (let z = z0 + probe / 2; z < z1; z += probe) for (let x = x0 + probe / 2; x < x1; x += probe) {
    if (forest(x, z)) candidates.push([x, z])
  }
  if (!candidates.length) return null
  const perCell = pixels ? Math.max(1, Math.min(3, Math.floor(MAX_TREES / candidates.length))) : 1
  const tiles = new Map<string, Tree[][]>()
  const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion(), scale = new THREE.Vector3(), position = new THREE.Vector3()
  let count = 0
  for (const [cx, cz] of candidates) {
    for (let k = 0; k < perCell && count < MAX_TREES; k++) {
      const x = cx + (random() - 0.5) * probe, z = cz + (random() - 0.5) * probe
      const lat = latAt(frame, z), lon = lonAt(frame, x)
      if (k > 0 && !forest(x, z)) continue
      // Keep the trackside clear of invented reference points. Apply
      // this to the actual trunk, including its offset within the cell.
      const gap = pixels ? 32 : 112 + 15 * Math.cos(x / 30) + 12 * Math.sin(z / 25)
      const s = road.nearest(x, z, gap)
      if (s >= 0 && !pixels) {
        if ((road.cx[s] - x) ** 2 + (road.cz[s] - z) ** 2 < gap ** 2) continue
      } else if (s >= 0) {
        const surface = road.surface(x, z, s)
        const edge = surface.o >= 0 ? road.left[surface.s] : road.right[surface.s]
        if (Math.abs(surface.o) < edge + CLEAR_M) continue
      }
      const ground = gridHeight(grid, raster, lat, lon)
      if (!Number.isFinite(ground)) continue
      const species = Math.floor(random() * TRUNKS.length)
      const tall = (13 + random() * 11) * (species === 3 ? 0.72 : 1)
      position.set(x, ground - frame.baseM - 0.55, z)
      quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), random() * Math.PI * 2)
      const width = tall * (0.78 + random() * 0.28)
      matrix.compose(position, quaternion, scale.set(width, tall, width))
      const key = Math.floor(x / TILE_M) + ',' + Math.floor(z / TILE_M)
      let tile = tiles.get(key)
      if (!tile) tiles.set(key, tile = TRUNKS.map(() => []))
      const tint = new THREE.Color(0.48 + random() * 0.23, 0.72, 0.91 + random() * 0.3).multiplyScalar(0.36 + 0.23 * random())
      tile[species].push({ matrix: matrix.clone(), tint })
      count++
    }
  }
  if (!count) return null
  let map: THREE.Texture
  try {
    map = await new THREE.TextureLoader().loadAsync(new URL('./woodland.webp', import.meta.url).href)
  } catch (error) {
    console.warn('[replay] woodland texture unavailable', error)
    return null
  }
  map.colorSpace = THREE.SRGBColorSpace
  const materials = SPECIES.map(species => {
    const material = new THREE.MeshLambertMaterial({ map, alphaTest: 0.43 })
    material.defines = { CROSSED_CROWNS: 1 }
    patchCutoutMaterial(material, 'foliage', species)
    // A generated tree has a single copy of each face, whereas an imported
    // tree supplies a separate face (and UVs) for each side.
    material.side = THREE.DoubleSide
    return material
  })
  const shapes = TRUNKS.map((_, i) => treeGeometry(i))
  const group = new THREE.Group()
  group.name = 'trees'
  for (const tile of tiles.values()) {
    tile.forEach((trees, species) => {
      if (!trees.length) return
      const mesh = new THREE.InstancedMesh(shapes[species], materials[species], trees.length)
      mesh.name = 'tree'
      trees.forEach(({ matrix, tint }, i) => { mesh.setMatrixAt(i, matrix); mesh.setColorAt(i, tint) })
      mesh.computeBoundingSphere()
      group.add(mesh)
    })
  }
  return { mesh: group, count }
}
