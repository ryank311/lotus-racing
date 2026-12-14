// Only winter needs the bare hardwood atlas. Swap the actual diffuse map
// so the sun's depth pass and the car's reflection cameras see the same
// openings between limbs as the main view.
import * as THREE from 'three'
import type { Season } from './weather'

type TreeMaterial = THREE.MeshLambertMaterial | THREE.MeshStandardMaterial

// Long, repeating backdrop strips (e.g. VIR) need a deep stand of trees.
// Bake once from the same four crowns, drawing through the seam. Sink the
// lower trunks into the undergrowth instead of revealing the model's edge.
function winterWoodline(image: HTMLImageElement) {
  const canvas = document.createElement('canvas')
  const w = canvas.width = 1536, h = canvas.height = 384
  const ctx = canvas.getContext('2d')!
  const size = image.width / 2
  let seed = 317
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  for (let i = 0; i < 92; i++) {
    const tile = Math.floor(random() * 4)
    const x = random() * w, top = (0.045 + 0.41 * random()) * h
    const height = h * (1.05 + 0.25 * random()) - top
    const width = height * (0.53 + 0.47 * random())
    for (const left of [x - width / 2, x - width / 2 + (x < w / 2 ? w : -w)]) {
      if (left >= w || left + width <= 0) continue
      ctx.drawImage(image, tile % 2 * size, Math.floor(tile / 2) * size, size, size, left, top, width, height)
    }
  }
  ctx.globalCompositeOperation = 'source-atop'
  ctx.fillStyle = 'rgba(34, 32, 29, 0.36)'
  ctx.fillRect(0, 0, w, h)
  ctx.globalCompositeOperation = 'destination-over'
  const brush = ctx.createLinearGradient(0, h * 0.56, 0, h)
  brush.addColorStop(0, 'rgba(46, 43, 38, 0)')
  brush.addColorStop(1, '#24251e')
  ctx.fillStyle = brush
  ctx.fillRect(0, 0, w, h)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.flipY = false
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  // A model's long backdrop stretches across about sixteen tree heights.
  // Put the vertical seam in transparent air, away from the undergrowth.
  map.repeat.x = 4
  map.offset.y = 0.026
  return map
}

export class WinterTrees {
  private active: THREE.Object3D | null = null
  private originals = new Map<TreeMaterial, { map: THREE.Texture; alphaTest: number }>()
  private leafUvs = new Map<THREE.BufferGeometry, THREE.BufferAttribute | THREE.InterleavedBufferAttribute>()
  private atlas?: THREE.Texture
  private tiles = new Map<number, THREE.Texture>()
  private woodline?: THREE.Texture
  private loading?: Promise<void>
  private disposed = false

  constructor(private redraw: () => void) {}

  get ready() { return this.active ? this.loading : undefined }

  update(world: THREE.Object3D | null, season?: Season) {
    const next = season === 'winter' ? world : null
    if (next === this.active) return
    // Give each track its own maps back before the track disposes them.
    for (const [material, original] of this.originals) {
      material.map = original.map
      material.alphaTest = original.alphaTest
      material.needsUpdate = true
    }
    this.originals.clear()
    for (const [geometry, uv] of this.leafUvs) geometry.setAttribute('uv', uv)
    this.leafUvs.clear()
    this.active = next
    if (!next) return
    next.traverse(o => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        const material = m as TreeMaterial
        if (material.userData.winterTile == null || !material.map) continue
        this.originals.set(material, { map: material.map, alphaTest: material.alphaTest })
        if (mesh.geometry.hasAttribute('winterUv')) this.leafUvs.set(mesh.geometry, mesh.geometry.getAttribute('uv'))
      }
    })
    if (!this.originals.size) return
    if (this.atlas) this.apply(this.atlas)
    else this.loading ??= this.load()
  }

  private async load() {
    try {
      const atlas = await new THREE.TextureLoader().loadAsync(new URL('./branches.webp', import.meta.url).href)
      if (this.disposed) { atlas.dispose(); return }
      atlas.flipY = false
      atlas.colorSpace = THREE.SRGBColorSpace
      atlas.wrapS = atlas.wrapT = THREE.RepeatWrapping
      this.atlas = atlas
      // The user may have changed track or season while the image decoded.
      if (this.active) {
        this.apply(atlas)
        this.redraw()
      }
    } catch (error) {
      console.warn('[replay] winter branches unavailable', error)
    } finally {
      this.loading = undefined
    }
  }

  private apply(atlas: THREE.Texture) {
    for (const material of this.originals.keys()) {
      const tile: number | 'woodline' = material.userData.winterTile
      if (tile === 'woodline') {
        this.woodline ??= winterWoodline(atlas.image as HTMLImageElement)
        material.map = this.woodline
        material.needsUpdate = true
        continue
      }
      let map = this.tiles.get(tile)
      if (!map) {
        // Every integer UV interval lands in a valid cell, including the
        // negative V intervals common on imported trees. Keep clear of the
        // roots in the next row or they appear to float above the crown.
        map = atlas.clone()
        map.repeat.set(0.5, 0.5)
        map.offset.set((tile % 2 - 0.006) / 2, Math.floor(tile / 2) / 2)
        this.tiles.set(tile, map)
      }
      material.map = map
      material.alphaTest = 0.29
      material.needsUpdate = true
    }
    // The shadow pass caches its depth program with the original UV channel.
    // Rebind the shared crown's buffer so that pass also sees the bare tree.
    for (const geometry of this.leafUvs.keys()) geometry.setAttribute('uv', geometry.getAttribute('winterUv'))
  }

  dispose() {
    this.disposed = true
    this.update(null)
    for (const tile of this.tiles.values()) tile.dispose()
    this.tiles.clear()
    this.woodline?.dispose()
    this.atlas?.dispose()
  }
}
