import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { TileType } from '@/types'
import { World } from '@/world/World'
import { asphaltTextures, cobbleTextures, dirtTextures, vergeTexture, woodTextures } from './PathTextures'
import { hash2, valueNoise, mulberry, hashString, tileType, roadWarp, setWarpClearance, setHeightField, groundHeight, heightAtCorner, forestDensity, getStreams, BRIDGE_LIFT } from './util'

const BRIDGE_WIDEN = 0.55 // how far a bridge deck spreads past the tile on each side
// Ground, water, trees and the creeping-corruption layer. Palette is deliberately
// cold and damp: a New England hill town in late autumn, not a storybook meadow.

const GRASS_DARK = new THREE.Color(0x44563a)
const GRASS_LIGHT = new THREE.Color(0x778650)
const GRASS_DEAD = new THREE.Color(0x7a6f4a)
const BLIGHT = new THREE.Color(0x4a3558)
const ROAD = new THREE.Color(0x6e6c68)
const ROAD_DARK = new THREE.Color(0x4f4e4c)
const PATH = new THREE.Color(0x6b5a44)
const BED = new THREE.Color(0x1f3436)
const BANK = new THREE.Color(0x3a3228)
const ROCK = new THREE.Color(0x6d6a5c)
const CREST = new THREE.Color(0x8a8f5a)
const LITTER = new THREE.Color(0x2f3a26)

function colored(geometry: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry
  const c = new THREE.Color(hex)
  const n = g.getAttribute('position').count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r
    arr[i * 3 + 1] = c.g
    arr[i * 3 + 2] = c.b
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  g.deleteAttribute('uv')
  return g
}

// A bare, gnarled hill-country tree: twisted trunk, crooked limbs, a few clinging
// rust-coloured leaf clumps.
function gnarledTree(variant: number): THREE.BufferGeometry {
  const rnd = mulberry(variant * 977 + 13)
  const parts: THREE.BufferGeometry[] = []
  const bark = variant % 2 ? 0x2c241d : 0x352b22
  const h = 0.95 + rnd() * 0.5
  const trunk = new THREE.CylinderGeometry(0.035, 0.085, h, 5)
  trunk.translate(0, h / 2, 0)
  trunk.rotateZ((rnd() - 0.5) * 0.18)
  parts.push(colored(trunk, bark))
  const limbs = 4 + Math.floor(rnd() * 3)
  for (let i = 0; i < limbs; i++) {
    const len = 0.45 + rnd() * 0.5
    const limb = new THREE.CylinderGeometry(0.008, 0.03, len, 4)
    limb.translate(0, len / 2, 0)
    const tilt = 0.6 + rnd() * 0.7
    const turn = (i / limbs) * Math.PI * 2 + rnd()
    const base = h * (0.55 + rnd() * 0.4)
    limb.rotateZ(tilt)
    limb.rotateY(turn)
    limb.translate(0, base, 0)
    parts.push(colored(limb, bark))
    if (rnd() < 0.55) {
      // a clump of clinging leaves sits on the end of the limb (the tip after the same rotations)
      const leaf = new THREE.IcosahedronGeometry(0.08 + rnd() * 0.07, 0)
      const tipX = -len * Math.sin(tilt) * Math.cos(turn)
      const tipZ = len * Math.sin(tilt) * Math.sin(turn)
      leaf.translate(tipX * 0.92, base + len * Math.cos(tilt) * 0.92, tipZ * 0.92)
      parts.push(colored(leaf, [0x5e4a2c, 0x6b5a30, 0x474626][Math.floor(rnd() * 3)]))
    }
  }
  return mergeGeometries(parts)!
}

// A dark, sombre spruce for the treeline.
function spruce(variant: number): THREE.BufferGeometry {
  const rnd = mulberry(variant * 311 + 7)
  const parts: THREE.BufferGeometry[] = []
  const trunk = new THREE.CylinderGeometry(0.06, 0.09, 0.35, 5)
  trunk.translate(0, 0.17, 0)
  parts.push(colored(trunk, 0x2c241d))
  const tiers = 3 + Math.floor(rnd() * 2)
  for (let i = 0; i < tiers; i++) {
    const r = 0.5 - i * 0.1
    const c = new THREE.ConeGeometry(r, 0.55, 6)
    c.translate(0, 0.45 + i * 0.36, 0)
    parts.push(colored(c, i % 2 ? 0x23382a : 0x2a4130))
  }
  return mergeGeometries(parts)!
}

function rocks(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.16, 0)
  g.scale(1, 0.6, 0.85)
  return colored(g, 0x55534f)
}

function tuft(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  for (let i = 0; i < 3; i++) {
    const b = new THREE.ConeGeometry(0.03, 0.22, 3)
    b.translate(0, 0.11, 0)
    b.rotateZ((i - 1) * 0.35)
    b.rotateY(i * 1.9)
    parts.push(colored(b, 0x5d6e3a))
  }
  return mergeGeometries(parts)!
}

// A weathered boulder: a displaced icosphere, mossy where it faces the sky.
function boulder(variant: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.5, 1).toNonIndexed()
  const pos = g.getAttribute('position')
  const key = (x: number, y: number, z: number): number => hash2(Math.round(x * 50) + variant * 31, Math.round(y * 50) * 7 + Math.round(z * 50) * 13)
  for (let i = 0; i < pos.count; i++) {
    const k = 0.78 + key(pos.getX(i), pos.getY(i), pos.getZ(i)) * 0.5
    pos.setXYZ(i, pos.getX(i) * k * (1 + (variant % 3) * 0.12), pos.getY(i) * k * 0.7, pos.getZ(i) * k)
  }
  g.computeVertexNormals()
  const n = g.getAttribute('normal')
  const colors = new Float32Array(pos.count * 3)
  const stone = new THREE.Color(0x5a5852)
  const dark = new THREE.Color(0x3e3c39)
  const moss = new THREE.Color(0x55613a)
  const c = new THREE.Color()
  for (let i = 0; i < pos.count; i++) {
    c.copy(stone).lerp(dark, hash2(Math.floor(i / 3) + variant, 5) * 0.7)
    c.lerp(moss, Math.max(0, n.getY(i) - 0.35) * 0.9 * (variant % 2 ? 1 : 0.5))
    colors[i * 3] = c.r
    colors[i * 3 + 1] = c.g
    colors[i * 3 + 2] = c.b
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  g.deleteAttribute('uv')
  g.translate(0, 0.18, 0)
  return g
}

// A clump of reeds with a few cattail heads.
function reeds(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  for (let i = 0; i < 5; i++) {
    const h = 0.55 + hash2(i, 3) * 0.4
    const blade = new THREE.CylinderGeometry(0.008, 0.02, h, 3, 1, true)
    blade.translate(0, h / 2, 0)
    blade.rotateZ((hash2(i, 9) - 0.5) * 0.35)
    blade.rotateY(i * 0.9)
    blade.translate((hash2(i, 1) - 0.5) * 0.18, 0, (hash2(i, 2) - 0.5) * 0.18)
    parts.push(colored(blade, i % 2 ? 0x6e7240 : 0x7d7745))
    if (i % 3 === 0) {
      const head = new THREE.CylinderGeometry(0.03, 0.03, 0.16, 4, 1, true)
      head.translate(0, h + 0.02, 0)
      head.rotateZ((hash2(i, 9) - 0.5) * 0.35)
      head.rotateY(i * 0.9)
      head.translate((hash2(i, 1) - 0.5) * 0.18, 0, (hash2(i, 2) - 0.5) * 0.18)
      parts.push(colored(head, 0x4a3524))
    }
  }
  return mergeGeometries(parts)!
}

const CORR_PX = 12 // texture pixels per tile for the corruption overlay

export interface TerrainUniforms {
  time: { value: number }
}

export class Terrain {
  readonly group = new THREE.Group()
  readonly waterMaterial: THREE.MeshStandardMaterial
  private dynamic = new THREE.Group()
  trees: { x: number; z: number; s: number }[] = [] // where each stands and how big, for the photographer
  private baked: TileType[][] | null = null
  private corruptionTex: THREE.CanvasTexture
  private corruptionCanvas: HTMLCanvasElement
  private corrVals: Float32Array
  private corrWater: Uint8Array
  private corrDirty = false
  private lastPaint = -9
  private collapse = 0
  private appliedCollapse = -1
  private evKind: string | null = null
  private evLevel = 0
  private appliedEv = ''
  private snowMesh!: THREE.Mesh
  private puddleMesh!: THREE.Mesh
  private puddleGeo!: THREE.PlaneGeometry
  private wetLevel = 0
  private appliedWet = -1
  private puddleLevel = 0
  private rainT = 0
  private snowGeo!: THREE.PlaneGeometry
  private waterMeshes: THREE.Mesh[] = []
  private landMat: THREE.MeshStandardMaterial | null = null
  private liveMats: THREE.MeshStandardMaterial[] = []
  private waterMats: THREE.MeshStandardMaterial[] = []
  private fogTex: THREE.DataTexture
  private fogData: Uint8Array
  private corruptionSig = ''
  fogMesh: THREE.Mesh
  corruptionMesh: THREE.Mesh
  private normalMap: THREE.Texture
  private grain: THREE.Texture
  private tarmacTex = asphaltTextures()
  private cobbleTex = cobbleTextures()
  private dirtTex = dirtTextures()
  private woodTex = woodTextures()
  private vergeTex = vergeTexture()
  private corruptionGeo!: THREE.PlaneGeometry
  private fogGeo!: THREE.PlaneGeometry
  version = 0 // bumped whenever the ground is rebuilt, so things standing on it can re-seat
  private bakedBuildings = ''

  constructor(private world: World) {
    this.group.add(this.dynamic)

    // Water ripple normal map (tileable, procedural).
    const S = 128
    const height = new Float32Array(S * S)
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const u = (x / S) * Math.PI * 2
        const v = (y / S) * Math.PI * 2
        height[y * S + x] = Math.sin(u * 3 + Math.sin(v * 2) * 1.3) * 0.5 + Math.sin(v * 4 + Math.cos(u * 3) * 1.1) * 0.35 + Math.sin((u + v) * 5) * 0.15
      }
    }
    const nd = new Uint8Array(S * S * 4)
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = height[y * S + ((x + 1) % S)] - height[y * S + ((x + S - 1) % S)]
        const dy = height[((y + 1) % S) * S + x] - height[((y + S - 1) % S) * S + x]
        const n = new THREE.Vector3(-dx * 1.2, -dy * 1.2, 1).normalize()
        const i = (y * S + x) * 4
        nd[i] = (n.x * 0.5 + 0.5) * 255
        nd[i + 1] = (n.y * 0.5 + 0.5) * 255
        nd[i + 2] = (n.z * 0.5 + 0.5) * 255
        nd[i + 3] = 255
      }
    }
    this.normalMap = new THREE.DataTexture(nd, S, S, THREE.RGBAFormat)
    this.normalMap.wrapS = this.normalMap.wrapT = THREE.RepeatWrapping
    this.normalMap.repeat.set(world.width / 6, world.height / 6)
    this.normalMap.magFilter = THREE.LinearFilter
    this.normalMap.minFilter = THREE.LinearMipmapLinearFilter
    this.normalMap.generateMipmaps = true
    this.normalMap.needsUpdate = true

    // Fine speckle so big flat tiles don't look like vinyl.
    const gc = document.createElement('canvas')
    gc.width = gc.height = 128
    const g = gc.getContext('2d')!
    const img = g.createImageData(128, 128)
    for (let i = 0; i < 128 * 128; i++) {
      const v = 205 + Math.floor(Math.random() * 50)
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v
      img.data[i * 4 + 3] = 255
    }
    g.putImageData(img, 0, 0)
    this.grain = new THREE.CanvasTexture(gc)
    this.grain.wrapS = this.grain.wrapT = THREE.RepeatWrapping
    this.grain.repeat.set(world.width * 1.5, world.height * 1.5)
    this.grain.colorSpace = THREE.SRGBColorSpace

    this.waterMaterial = new THREE.MeshStandardMaterial({
      color: 0x2c5a60,
      roughness: 0.06,
      metalness: 0.0,
      transparent: true,
      opacity: 0.84,
      envMapIntensity: 2.6,
      normalMap: this.normalMap,
      normalScale: new THREE.Vector2(0.5, 0.5),
    })

    const w = world.width
    const h = world.height
    this.corrVals = new Float32Array(w * h)
    this.corrWater = new Uint8Array(w * h)
    this.corruptionCanvas = document.createElement('canvas')
    this.corruptionCanvas.width = w * CORR_PX
    this.corruptionCanvas.height = h * CORR_PX
    this.fogData = new Uint8Array(w * h * 4)
    this.corruptionTex = new THREE.CanvasTexture(this.corruptionCanvas)
    this.corruptionTex.colorSpace = THREE.SRGBColorSpace
    this.corruptionTex.magFilter = THREE.LinearFilter
    this.corruptionTex.minFilter = THREE.LinearFilter
    this.corruptionTex.generateMipmaps = false
    this.fogTex = this.makeDataTexture(this.fogData, w, h)
    // These overlays follow the ground (one vertex per tile corner), so hills don't hide them.
    const drape = (): THREE.PlaneGeometry => {
      const g = new THREE.PlaneGeometry(w, h, w, h)
      g.rotateX(-Math.PI / 2)
      g.translate(w / 2, 0, h / 2)
      return g
    }
    this.corruptionGeo = drape()
    this.snowGeo = drape()
    this.puddleGeo = drape()
    this.fogGeo = drape()
    this.corruptionMesh = new THREE.Mesh(this.corruptionGeo, new THREE.MeshBasicMaterial({ map: this.corruptionTex, transparent: true, depthWrite: false }))
    this.corruptionMesh.renderOrder = 1
    this.fogMesh = new THREE.Mesh(this.fogGeo, new THREE.MeshBasicMaterial({ map: this.fogTex, transparent: true, depthWrite: false }))
    this.fogMesh.renderOrder = 3
    // A patchy blanket of snow, draped over the ground and shown only in a bitter winter.
    const sc = document.createElement('canvas')
    sc.width = sc.height = 128
    const sg = sc.getContext('2d')!
    const simg = sg.createImageData(128, 128)
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const n = valueNoise(x * 0.09, y * 0.09) * 0.7 + valueNoise(x * 0.3 + 9, y * 0.3) * 0.3
        const o = (y * 128 + x) * 4
        simg.data[o] = simg.data[o + 1] = 240
        simg.data[o + 2] = 250
        simg.data[o + 3] = Math.round(Math.max(0, Math.min(1, (n - 0.12) * 1.8)) * 255)
      }
    }
    sg.putImageData(simg, 0, 0)
    const snowTex = new THREE.CanvasTexture(sc)
    snowTex.wrapS = snowTex.wrapT = THREE.RepeatWrapping
    snowTex.repeat.set(w / 9, h / 9)
    snowTex.colorSpace = THREE.SRGBColorSpace
    this.snowMesh = new THREE.Mesh(this.snowGeo, new THREE.MeshStandardMaterial({ map: snowTex, transparent: true, opacity: 0, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }))
    this.snowMesh.renderOrder = 2
    this.snowMesh.visible = false
    this.snowMesh.receiveShadow = true
    // Puddles: dark, glassy patches (a tiling blob mask) that grow with the rain, strongest on the
    // roads and in the flat low ground. Their ripples are the water's own normal map, run fast.
    const pc = document.createElement('canvas')
    pc.width = pc.height = 256
    const pg = pc.getContext('2d')!
    const pimg = pg.createImageData(256, 256)
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        const n = valueNoise(x * 0.045 % 11, y * 0.045 % 11) * 0.65 + valueNoise((x * 0.11) % 17 + 5, (y * 0.11) % 17) * 0.35
        const o = (y * 256 + x) * 4
        // (alphaMap reads the green channel)
        pimg.data[o] = pimg.data[o + 1] = pimg.data[o + 2] = Math.round(Math.max(0, Math.min(1, (n - 0.52) * 7)) * 255)
        pimg.data[o + 3] = 255
      }
    }
    pg.putImageData(pimg, 0, 0)
    const puddleTex = new THREE.CanvasTexture(pc)
    puddleTex.wrapS = puddleTex.wrapT = THREE.RepeatWrapping
    puddleTex.repeat.set(w / 5, h / 5)
    const puddleMat = new THREE.MeshStandardMaterial({ color: 0x56697a, alphaMap: puddleTex, vertexColors: true, transparent: true, opacity: 0, roughness: 0.02, metalness: 0.1, envMapIntensity: 4.5, normalMap: this.normalMap, normalScale: new THREE.Vector2(0.35, 0.35), depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })
    puddleMat.userData.noWet = true
    this.puddleMesh = new THREE.Mesh(this.puddleGeo, puddleMat)
    this.puddleMesh.renderOrder = 2.5
    this.puddleMesh.visible = false
    this.puddleMesh.receiveShadow = true
    this.group.add(this.corruptionMesh, this.fogMesh, this.snowMesh, this.puddleMesh)

    // The wide moor beyond the map, as four bands around it (a full plane would hide
    // the lake beds), fading into the fog.
    const moorMat = new THREE.MeshStandardMaterial({ color: 0x3a4a30, roughness: 1 })
    const band = (x0: number, z0: number, x1: number, z1: number): void => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), moorMat)
      m.rotation.x = -Math.PI / 2
      m.position.set((x0 + x1) / 2, -0.03, (z0 + z1) / 2)
      m.receiveShadow = true
      this.group.add(m)
    }
    const R = 450
    band(-R, -R, w + R, 0)
    band(-R, h, w + R, h + R)
    band(-R, 0, 0, h)
    band(w, 0, w + R, h)

    this.rebuild()
  }

  private makeDataTexture(data: Uint8Array, w: number, h: number): THREE.DataTexture {
    const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat)
    t.magFilter = THREE.LinearFilter
    t.minFilter = THREE.LinearFilter
    t.colorSpace = THREE.SRGBColorSpace
    t.needsUpdate = true
    return t
  }

  private buildingSignature(): string {
    let s = ''
    for (const b of this.world.buildings.values()) s += `${b.id}@${b.position.x},${b.position.y};`
    for (const id of this.world.structures.keys()) s += `${id};`
    return s
  }

  private isWater(t: TileType | undefined): boolean {
    return t === TileType.WATER || t === TileType.BRACKISH_WATER
  }

  // Water, or a road laid across it (a bridge): both have the lake bed beneath.
  private wetAt(x: number, y: number): boolean {
    const tile = this.world.tiles[y]?.[x]
    return !!tile && (this.isWater(tile.type) || !!tile.bridge)
  }

  // Rebuilt only when the map's tile types change (permanent blight, brackish water).
  private rebuild(): void {
    this.dynamic.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.geometry) m.geometry.dispose()
    })
    this.dynamic.clear()

    const { width: W, height: H } = this.world
    setWarpClearance(this.world)
    setHeightField(this.world)
    this.version++
    this.bakedBuildings = this.buildingSignature()
    for (const [geo, lift] of [[this.corruptionGeo, 0.05], [this.fogGeo, 0.55], [this.snowGeo, 0.065], [this.puddleGeo, 0.058]] as const) {
      const pos = geo.getAttribute('position')
      for (let i = 0; i < pos.count; i++) pos.setY(i, groundHeight(pos.getX(i), pos.getZ(i)) + lift)
      pos.needsUpdate = true
    }
    // where puddles may form: roads and paths most of all, flat grass a little, never steep ground
    {
      const pos = this.puddleGeo.getAttribute('position')
      const col = new Float32Array(pos.count * 4)
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i)
        const z = pos.getZ(i)
        const cx = Math.round(x)
        const cy = Math.round(z)
        let road = 0
        for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
          const t = tileType(this.world, cx + dx, cy + dy)
          if (t === TileType.ROAD || t === TileType.PATH) road = 1
        }
        const slope = Math.max(Math.abs(groundHeight(x + 0.6, z) - groundHeight(x - 0.6, z)), Math.abs(groundHeight(x, z + 0.6) - groundHeight(x, z - 0.6)))
        const flat = Math.max(0, 1 - slope / 0.45)
        const wetTile = this.wetAt(cx, cy) || this.wetAt(cx - 1, cy) || this.wetAt(cx, cy - 1) || this.wetAt(cx - 1, cy - 1)
        const a = wetTile ? 0 : (road ? 1 : 0.35) * flat
        col[i * 4] = col[i * 4 + 1] = col[i * 4 + 2] = 1
        col[i * 4 + 3] = a
      }
      this.puddleGeo.setAttribute('color', new THREE.BufferAttribute(col, 4))
    }
    const type = (x: number, y: number): TileType | undefined => tileType(this.world, x, y) as TileType | undefined

    // --- smooth land layer: shared corner vertices so meadow colour blends softly ---
    const cw = W + 1
    const ch = H + 1
    const colors = new Float32Array(cw * ch * 3)
    const positions = new Float32Array(cw * ch * 3)
    const tmp = new THREE.Color()
    for (let cy = 0; cy < ch; cy++) {
      for (let cx = 0; cx < cw; cx++) {
        const i = cy * cw + cx
        positions[i * 3] = cx
        positions[i * 3 + 1] = heightAtCorner(cx, cy)
        positions[i * 3 + 2] = cy
        // Average blight / water proximity over the four tiles touching this corner.
        let blight = 0
        let wet = 0
        for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
          const t = type(cx + dx, cy + dy)
          if (t === TileType.BLIGHTED) blight += 0.25
          if (this.isWater(t)) wet += 0.25
        }
        const n = valueNoise(cx * 0.22, cy * 0.22) * 0.65 + valueNoise(cx * 0.9 + 40, cy * 0.9) * 0.35
        tmp.copy(GRASS_DARK).lerp(GRASS_LIGHT, n)
        tmp.lerp(GRASS_DEAD, Math.max(0, valueNoise(cx * 0.15 + 90, cy * 0.15) - 0.55) * 1.2)
        // pale grass on the crests, bare stone where it steepens
        const hc = heightAtCorner(cx, cy)
        const slope = Math.max(
          Math.abs(hc - heightAtCorner(Math.min(W, cx + 1), cy)),
          Math.abs(hc - heightAtCorner(Math.max(0, cx - 1), cy)),
          Math.abs(hc - heightAtCorner(cx, Math.min(H, cy + 1))),
          Math.abs(hc - heightAtCorner(cx, Math.max(0, cy - 1)))
        )
        tmp.lerp(CREST, Math.max(0, Math.min(0.55, (hc - 1.2) * 0.25)))
        tmp.lerp(ROCK, Math.max(0, Math.min(0.75, (slope - 0.38) * 1.6)))
        tmp.lerp(LITTER, forestDensity(cx, cy) * 0.55) // dark needle-litter under the woods
        tmp.lerp(BLIGHT, blight * 0.85)
        tmp.lerp(BANK, wet * 0.7)
        colors[i * 3] = tmp.r
        colors[i * 3 + 1] = tmp.g
        colors[i * 3 + 2] = tmp.b
      }
    }
    const indices: number[] = []
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (this.wetAt(x, y)) continue
        const a = y * cw + x
        indices.push(a, a + cw, a + 1, a + 1, a + cw, a + cw + 1)
      }
    }
    const landGeo = new THREE.BufferGeometry()
    landGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    landGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    landGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((positions.length / 3) * 2).map((_, i) => (i % 2 === 0 ? positions[(i >> 1) * 3] / W : positions[(i >> 1) * 3 + 2] / H)), 2))
    landGeo.setIndex(indices)
    landGeo.computeVertexNormals()
    this.landMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, map: this.grain })
    this.landMat.userData.wetGloss = 0.45
    this.liveMats = []
    this.waterMats = []
    this.waterMeshes = []
    this.appliedCollapse = -1
    this.appliedEv = ''
    const land = new THREE.Mesh(landGeo, this.landMat)
    land.receiveShadow = true
    this.dynamic.add(land)

    // --- roads (cobbles) and paths (packed earth): textured quads on a worn verge ---
    // Every corner is pushed through roadWarp so the carriageway bends and its edges are a
    // little ragged. The texture is mapped in world space, so stones run on across tiles.
    type Surf = { pos: number[]; uv: number[]; col: number[] }
    const tarmac: Surf = { pos: [], uv: [], col: [] }
    const cobble: Surf = { pos: [], uv: [], col: [] }
    const earth: Surf = { pos: [], uv: [], col: [] }
    const wood: Surf = { pos: [], uv: [], col: [] }
    const isWay = (x: number, y: number): boolean => type(x, y) === TileType.ROAD || type(x, y) === TileType.PATH
    // where a brook meets a road it passes under a little wooden bridge: one per crossing, however many
    // tiles of road the brook runs over there
    const crossings = new Set<number>()
    for (const line of getStreams()) {
      for (const q of line) {
        const x = Math.floor(q.x)
        const y = Math.floor(q.z)
        if (!isWay(x, y) || this.world.tiles[y][x].bridge) continue
        if ([...crossings].some((i) => Math.hypot((i % W) - x, Math.floor(i / W) - y) < 3)) continue
        crossings.add(y * W + x)
      }
    }
    const planked = (x: number, y: number): boolean => !!this.world.tiles[y]?.[x]?.bridge || crossings.has(y * W + x)
    const vergePos: number[] = []
    const vergeUv: number[] = []
    const TEX = 3 // tiles per texture repeat
    const corner = (x: number, z: number, y: number): [number, number, number, number, number] => {
      const w = roadWarp(x, z)
      const wx = x + w.dx
      const wz = z + w.dz
      return [wx, groundHeight(wx, wz) + y, wz, wx, wz]
    }
    const quadInto = (surf: Surf, x0: number, z0: number, s: number, y: number, tex: boolean, grow: { l?: number; r?: number; u?: number; d?: number } = {}, turn = false): void => {
      const xa = x0 - (grow.l ?? 0)
      const xb = x0 + s + (grow.r ?? 0)
      const za = z0 - (grow.u ?? 0)
      const zb = z0 + s + (grow.d ?? 0)
      const c = [corner(xa, za, y), corner(xa, zb, y), corner(xb, za, y), corner(xb, zb, y)]
      for (const i of [0, 1, 2, 2, 1, 3]) {
        surf.pos.push(c[i][0], c[i][1], c[i][2])
        // turned a quarter, so that planks always lie across the way you walk
        if (tex) surf.uv.push(c[i][turn ? 4 : 3] / TEX, c[i][turn ? 3 : 4] / TEX)
      }
    }
    const vergeQuad = (x0: number, z0: number, s: number, y: number): void => {
      const c = [corner(x0, z0, y), corner(x0, z0 + s, y), corner(x0 + s, z0, y), corner(x0 + s, z0 + s, y)]
      const uvs = [[0, 0], [0, 1], [1, 0], [1, 1]]
      for (const i of [0, 1, 2, 2, 1, 3]) {
        vergePos.push(c[i][0], c[i][1], c[i][2])
        vergeUv.push(uvs[i][0], uvs[i][1])
      }
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const t = type(x, y)
        if (t !== TileType.ROAD && t !== TileType.PATH) continue
        const bridge = !!this.world.tiles[y][x].bridge
        const lift = bridge ? BRIDGE_LIFT : 0
        const isTarmac = t === TileType.ROAD && !this.world.tiles[y][x].cobble
        const surf = planked(x, y) ? wood : isTarmac ? tarmac : t === TileType.ROAD ? cobble : earth
        const turn = surf === wood && (isWay(x - 1, y) || isWay(x + 1, y))
        for (let sy = 0; sy < 2; sy++) {
          for (let sx = 0; sx < 2; sx++) {
            if (!bridge) { if (isTarmac) vergeQuad(x - 0.4 + sx * 0.5, y - 0.4 + sy * 0.5, 1.3, 0.02); else vergeQuad(x - 0.25 + sx * 0.5, y - 0.25 + sy * 0.5, 1.0, 0.02) }
            // a carriageway wide enough for a motor car: each tile of road spreads a little onto the
            // verge on any side that has no road beside it (so neighbouring road tiles never overlap)
            const WIDEN = 0.32
            const grow = bridge
              ? {
                  // a bridge is as wide as the road it carries, and a little more: room to pass on it
                  l: sx === 0 && type(x - 1, y) !== TileType.ROAD ? BRIDGE_WIDEN : 0,
                  r: sx === 1 && type(x + 1, y) !== TileType.ROAD ? BRIDGE_WIDEN : 0,
                  u: sy === 0 && type(x, y - 1) !== TileType.ROAD ? BRIDGE_WIDEN : 0,
                  d: sy === 1 && type(x, y + 1) !== TileType.ROAD ? BRIDGE_WIDEN : 0,
                }
              : isTarmac
              ? {
                  l: sx === 0 && type(x - 1, y) !== TileType.ROAD ? WIDEN : 0,
                  r: sx === 1 && type(x + 1, y) !== TileType.ROAD ? WIDEN : 0,
                  u: sy === 0 && type(x, y - 1) !== TileType.ROAD ? WIDEN : 0,
                  d: sy === 1 && type(x, y + 1) !== TileType.ROAD ? WIDEN : 0,
                }
              : {}
            quadInto(surf, x + sx * 0.5, y + sy * 0.5, 0.5, 0.045 + lift, true, grow, turn)
            const j = hash2(x * 2 + sx, y * 2 + sy)
            const shade = 0.86 + j * 0.2 // a little patchiness from tile to tile
            for (let k = 0; k < 6; k++) surf.col.push(shade, shade, shade)
          }
        }
      }
    }
    // the white-and-faded centre line down the middle of a straight stretch of road (not at junctions)
    const linePos: number[] = []
    const roadAt = (x: number, y: number): boolean => type(x, y) === TileType.ROAD && !this.world.tiles[y]?.[x]?.cobble
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!roadAt(x, y) || planked(x, y)) continue // no paint on planks
        const l = roadAt(x - 1, y), r = roadAt(x + 1, y), u = roadAt(x, y - 1), d = roadAt(x, y + 1)
        const horizontal = l && r && !u && !d
        const vertical = u && d && !l && !r
        if (!horizontal && !vertical) continue
        const lift = this.world.tiles[y][x].bridge ? BRIDGE_LIFT : 0
        const hw = 0.025
        // a dash of half a tile, split in two so it follows the bend of the road
        for (let k = 0; k < 2; k++) {
          const a0 = 0.2 + k * 0.3
          const pts = horizontal
            ? [corner(x + a0, y + 0.5 - hw, 0.05 + lift), corner(x + a0, y + 0.5 + hw, 0.05 + lift), corner(x + a0 + 0.3, y + 0.5 - hw, 0.05 + lift), corner(x + a0 + 0.3, y + 0.5 + hw, 0.05 + lift)]
            : [corner(x + 0.5 - hw, y + a0, 0.05 + lift), corner(x + 0.5 + hw, y + a0, 0.05 + lift), corner(x + 0.5 - hw, y + a0 + 0.3, 0.05 + lift), corner(x + 0.5 + hw, y + a0 + 0.3, 0.05 + lift)]
          if (hash2(x * 3 + k, y * 5) < 0.12) continue // worn away in places
          for (const i of [0, 1, 2, 2, 1, 3]) linePos.push(pts[i][0], pts[i][1], pts[i][2])
        }
      }
    }
    const mkSurface = (surf: Surf, textures: { map: THREE.Texture; bump: THREE.Texture }, rough: number, bump: number): THREE.Mesh | null => {
      if (!surf.pos.length) return null
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(surf.pos, 3))
      g.setAttribute('uv', new THREE.Float32BufferAttribute(surf.uv, 2))
      g.setAttribute('color', new THREE.Float32BufferAttribute(surf.col, 3))
      g.computeVertexNormals()
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: textures.map, bumpMap: textures.bump, bumpScale: bump, vertexColors: true, roughness: rough }))
      m.receiveShadow = true
      return m
    }
    const tarmacMesh = mkSurface(tarmac, this.tarmacTex, 0.7, 0.6)
    const cobbleMesh = mkSurface(cobble, this.cobbleTex, 0.85, 2.2)
    if (tarmacMesh) this.dynamic.add(tarmacMesh)
    const earthMesh = mkSurface(earth, this.dirtTex, 0.95, 1.4)
    if (cobbleMesh) this.dynamic.add(cobbleMesh)
    if (linePos.length) {
      const lg = new THREE.BufferGeometry()
      lg.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3))
      lg.computeVertexNormals()
      const lm = new THREE.Mesh(lg, new THREE.MeshStandardMaterial({ color: 0xcfc8a8, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }))
      lm.receiveShadow = true
      this.dynamic.add(lm)
    }
    if (earthMesh) this.dynamic.add(earthMesh)
    const woodMesh = mkSurface(wood, this.woodTex, 0.9, 2)
    if (woodMesh) this.dynamic.add(woodMesh)
    if (vergePos.length) {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(vergePos, 3))
      g.setAttribute('uv', new THREE.Float32BufferAttribute(vergeUv, 2))
      g.computeVertexNormals()
      const vm = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: this.vergeTex, transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }))
      vm.receiveShadow = true
      vm.renderOrder = 0.5
      this.dynamic.add(vm)
    }
    const plainQuad = (arr: number[], x: number, z: number, y: number, s: number): void => {
      arr.push(x, y, z, x, y, z + s, x + s, y, z, x + s, y, z, x, y, z + s, x + s, y, z + s)
    }
    const mkMesh = (pos: number[], col: number[] | null, color: number): THREE.Mesh => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
      if (col) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
      g.computeVertexNormals()
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, vertexColors: !!col, roughness: 0.78 }))
      m.receiveShadow = true
      return m
    }

    // Bridges are timber: a post-and-rail along every open edge of the deck, beams beneath, and piles
    // standing in the river. The rails follow the way round its turns, never across it.
    const rails: THREE.BufferGeometry[] = []
    const timber = (w: number, h: number, d: number, x: number, y: number, z: number, color: number): void => {
      const g = new THREE.BoxGeometry(w, h, d)
      g.translate(x, y, z)
      rails.push(colored(g, color))
    }
    const WOOD_RAIL = 0x7a5a3c
    const WOOD_POST = 0x5e4430
    const WOOD_DARK = 0x3d2c1f
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!planked(x, y)) continue
        const river = !!this.world.tiles[y][x].bridge
        const tarred = type(x, y) === TileType.ROAD && !this.world.tiles[y][x].cobble
        const w = roadWarp(x + 0.5, y + 0.5)
        const cx = x + 0.5 + w.dx
        const cz = y + 0.5 + w.dz
        const base = groundHeight(cx, cz)
        const top = base + BRIDGE_LIFT + 0.045
        const out = river ? 0.5 + BRIDGE_WIDEN - 0.05 : tarred ? 1.1 : 0.55
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (isWay(x + dx, y + dy)) continue
          const px = cx + dx * out
          const pz = cz + dy * out
          const length = 1.04
          for (const h of [0.2, 0.34]) timber(dy ? length : 0.06, 0.05, dy ? 0.06 : length, px, top + h, pz, WOOD_RAIL)
          for (const k of [-0.5, 0, 0.5]) timber(0.09, 0.4, 0.09, px + (dy ? k : 0), top + 0.2, pz + (dy ? 0 : k), WOOD_POST)
          if (river) {
            timber(dy ? length : 0.1, 0.14, dy ? 0.1 : length, px, top - 0.13, pz, WOOD_DARK)
            timber(0.14, 0.5, 0.14, px, top - 0.3, pz, WOOD_DARK)
          }
        }
      }
    }
    if (rails.length) {
      const m = new THREE.Mesh(mergeGeometries(rails)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true }))
      m.castShadow = true
      m.receiveShadow = true
      this.dynamic.add(m)
    }

    // Fences along the verge in runs of a few tiles: weathered post-and-rail, or a paler picket. They are
    // scenery only (villagers cross the grass freely) and stay clear of doors, footpaths, water and trees.
    const fenceParts: THREE.BufferGeometry[] = []
    const plain = (t: TileType | undefined): boolean => t === TileType.GRASS
    const FENCE_OFF = 0.8 // beyond the tile edge, outside the verge and the walkers on it
    const sides: [number, number][] = [[0, -1], [0, 1], [-1, 0], [1, 0]]
    const fenceAt = (x: number, y: number, side: number): boolean => {
      const [dx, dy] = sides[side]
      const t = this.world.tiles[y]?.[x]
      if (!t || t.type !== TileType.ROAD || t.cobble || t.bridge) return false
      const nx = x + dx
      const ny = y + dy
      if (!plain(type(nx, ny))) return false
      // the lawn beside it, both ways along the road, must be open: no door, footpath or yard gate fenced off
      for (const k of [-1, 1]) {
        const tt = type(nx + (dx === 0 ? k : 0), ny + (dy === 0 ? k : 0))
        if (tt !== TileType.GRASS && tt !== TileType.TREE) return false
      }
      const along = dx === 0 ? x : y
      return hash2(Math.floor(along / 5) + 31 * side, (dx === 0 ? ny : nx) + 7) < 0.55
    }
    const fenceStyle = (x: number, y: number): number => hash2(Math.floor((x + y) / 5) + 3, y * 0.37 + 11)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        for (let side = 0; side < 4; side++) {
          if (!fenceAt(x, y, side)) continue
          const [dx, dy] = sides[side]
          const horiz = dx === 0 // the fence runs along x
          // the fixed coordinate of the line, and where it starts and ends along the run
          const line = horiz ? (dy < 0 ? y - FENCE_OFF : y + 1 + FENCE_OFF) : dx < 0 ? x - FENCE_OFF : x + 1 + FENCE_OFF
          const a0 = horiz ? x : y
          const picket = fenceStyle(x, y) < 0.45
          const color = picket ? 0xc9c4b4 : 0x6b5a44
          const hasNext = horiz ? fenceAt(x + 1, y, side) : fenceAt(x, y + 1, side)
          const pt = (u: number): THREE.Vector3 => {
            const c = horiz ? corner(a0 + u, line, 0) : corner(line, a0 + u, 0)
            return new THREE.Vector3(c[0], c[1], c[2])
          }
          const step = picket ? 0.25 : 0.5
          const n = Math.round(1 / step)
          const pts: THREE.Vector3[] = []
          for (let i = 0; i <= n; i++) pts.push(pt(i * step))
          pts.forEach((p, i) => {
            if (i === n && hasNext) return // the next tile starts with this post
            const h = picket ? 0.34 : 0.5
            const g = new THREE.BoxGeometry(picket ? 0.05 : 0.07, h, picket ? 0.05 : 0.07)
            g.translate(p.x, p.y + h / 2, p.z)
            fenceParts.push(colored(g, color))
          })
          const heights = picket ? [0.2] : [0.2, 0.38]
          for (let i = 0; i < n; i++) {
            const p0 = pts[i]
            const p1 = pts[i + 1]
            const dir = p1.clone().sub(p0)
            const len = dir.length()
            const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir.normalize())
            for (const hh of heights) {
              const g = new THREE.BoxGeometry(len, 0.035, 0.03)
              g.applyMatrix4(new THREE.Matrix4().compose(p0.clone().add(p1).multiplyScalar(0.5).add(new THREE.Vector3(0, hh, 0)), q, new THREE.Vector3(1, 1, 1)))
              fenceParts.push(colored(g, color))
            }
          }
        }
      }
    }
    if (fenceParts.length) {
      const m = new THREE.Mesh(mergeGeometries(fenceParts)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true }))
      m.castShadow = true
      m.receiveShadow = true
      this.dynamic.add(m)
    }

    // --- water: sunken bed, earthen banks, translucent surface ---
    const bedPos: number[] = []
    const wallPos: number[] = []
    const surfPos: number[] = []
    const brackPos: number[] = []
    const depth = 0.28
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const t = type(x, y)
        if (!this.wetAt(x, y)) continue
        plainQuad(bedPos, x, y, -depth, 1)
        plainQuad(t === TileType.BRACKISH_WATER ? brackPos : surfPos, x, y, -0.07, 1)
        const sides: [number, number, number[]][] = [
          [-1, 0, [x, 0, y, x, 0, y + 1, x, -depth, y, x, -depth, y, x, 0, y + 1, x, -depth, y + 1]],
          [1, 0, [x + 1, 0, y + 1, x + 1, 0, y, x + 1, -depth, y + 1, x + 1, -depth, y + 1, x + 1, 0, y, x + 1, -depth, y]],
          [0, -1, [x + 1, 0, y, x, 0, y, x + 1, -depth, y, x + 1, -depth, y, x, 0, y, x, -depth, y]],
          [0, 1, [x, 0, y + 1, x + 1, 0, y + 1, x, -depth, y + 1, x, -depth, y + 1, x + 1, 0, y + 1, x + 1, -depth, y + 1]],
        ]
        for (const [dx, dy, verts] of sides) if (!this.wetAt(x + dx, y + dy)) wallPos.push(...verts)
      }
    }
    if (bedPos.length) this.dynamic.add(mkMesh(bedPos, null, BED.getHex()))
    if (wallPos.length) this.dynamic.add(mkMesh(wallPos, null, BANK.getHex()))
    const addSurface = (pos: number[], color: number): void => {
      if (!pos.length) return
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
      g.setAttribute('uv', new THREE.Float32BufferAttribute(Array.from({ length: pos.length / 3 }, (_, i) => [pos[i * 3], pos[i * 3 + 2]]).flat(), 2))
      g.computeVertexNormals()
      const m = new THREE.Mesh(g, this.waterMaterial.clone())
      ;(m.material as THREE.MeshStandardMaterial).color.setHex(color)
      ;(m.material as THREE.MeshStandardMaterial).userData.base = color
      this.waterMats.push(m.material as THREE.MeshStandardMaterial)
      this.waterMeshes.push(m)
      ;(m.material as THREE.MeshStandardMaterial).normalMap = this.normalMap
      m.userData.water = true
      m.receiveShadow = true
      this.dynamic.add(m)
    }
    addSurface(surfPos, 0x2c5a60)
    addSurface(brackPos, 0x56602a)

    // --- trees and ground clutter, instanced ---
    const treeTiles: [number, number][] = []
    const grassTiles: [number, number][] = []
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const t = type(x, y)
        if (this.world.tiles[y][x].structureId) continue
        if (t === TileType.TREE) treeTiles.push([x, y])
        else if (t === TileType.GRASS && hash2(x + 7, y + 3) < 0.28) grassTiles.push([x, y])
      }
    }
    const dummy = new THREE.Object3D()
    const col = new THREE.Color()
    // Scenery is split into square cells, one instanced mesh per variant per cell, so a cell
    // that is off screen (or outside the shadow camera) is skipped whole by the frustum test.
    // One big mesh per variant would always be "visible" and every tree would be drawn.
    const CELL = 15
    const instanced = (geos: THREE.BufferGeometry[], placements: { x: number; z: number; s: number; r: number; v: number }[], castShadow: boolean, detail = false): void => {
      geos.forEach((geo, gi) => {
        const mine = placements.filter((p) => p.v % geos.length === gi)
        if (!mine.length) return
        const im = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true })
        im.userData.wetGloss = 0.5
        this.liveMats.push(im)
        const cells = new Map<string, typeof mine>()
        for (const p of mine) {
          const key = `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`
          const list = cells.get(key)
          if (list) list.push(p)
          else cells.set(key, [p])
        }
        for (const group of cells.values()) {
          const mesh = new THREE.InstancedMesh(geo, im, group.length)
          group.forEach((p, i) => {
            dummy.position.set(p.x, groundHeight(p.x, p.z) - 0.02, p.z)
            dummy.rotation.set(0, p.r, 0)
            dummy.scale.setScalar(p.s)
            dummy.updateMatrix()
            mesh.setMatrixAt(i, dummy.matrix)
            const j = 0.82 + hash2(Math.floor(p.x * 7), Math.floor(p.z * 7)) * 0.3
            mesh.setColorAt(i, col.setRGB(j, j, j))
          })
          mesh.computeBoundingSphere() // so the cell can be culled
          mesh.castShadow = castShadow
          mesh.receiveShadow = true
          mesh.matrixAutoUpdate = false // static
          mesh.userData.detail = detail // fine detail that is dropped when the camera is far out
          mesh.userData.shadowLod = castShadow // trees stop casting shadows from far out
          this.dynamic.add(mesh)
        }
      })
    }
    const treeVariants = [gnarledTree(1), gnarledTree(2), gnarledTree(3), spruce(1), spruce(2)]
    const placements = treeTiles.map(([x, y]) => {
      const hv = hashString(`${x},${y}`)
      // a tree beside the motor road leans back from it, leaving room for those walking there
      const tarmac = (tx: number, ty: number): boolean => type(tx, ty) === TileType.ROAD && !this.world.tiles[ty]?.[tx]?.cobble
      const awayX = (tarmac(x - 1, y) ? 0.4 : 0) - (tarmac(x + 1, y) ? 0.4 : 0)
      const awayZ = (tarmac(x, y - 1) ? 0.4 : 0) - (tarmac(x, y + 1) ? 0.4 : 0)
      return { x: x + 0.5 + awayX + (hash2(x, y) - 0.5) * 0.4, z: y + 0.5 + awayZ + (hash2(y, x) - 0.5) * 0.4, s: 1.0 + hash2(x + 1, y + 1) * 0.7, r: hash2(x + 2, y) * 6.28, v: hv % 5 }
    })
    // Woods: purely scenery, kept clear of roads, buildings and water so they never crowd
    // the places villagers go. Spruce dominates the stands; a few gnarled oaks mix in.
    const busy = (x: number, y: number): boolean => {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const t = type(x + dx, y + dy)
          const near = Math.max(Math.abs(dx), Math.abs(dy)) <= 1
          if (t === TileType.ROAD || t === TileType.PATH || (t as string) === 'building') return true
          if (this.world.tiles[y + dy]?.[x + dx]?.structureId) return true
          if (near && (t === TileType.WATER || t === TileType.BRACKISH_WATER)) return true
        }
      }
      return false
    }
    const brookPts = getStreams().flat()
    const onBrook = (x: number, y: number): boolean => brookPts.some((q) => Math.abs(q.x - x - 0.5) < 1.3 && Math.abs(q.z - y - 0.5) < 1.3)
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        if (type(x, y) !== TileType.GRASS || busy(x, y) || onBrook(x, y)) continue
        const d = forestDensity(x + 0.5, y + 0.5)
        const roll = hash2(x * 3 + 1, y * 5 + 2)
        const count = d > 0.04 ? Math.floor(d * 3.4 + roll) : roll < 0.06 ? 1 : 0
        for (let k = 0; k < count; k++) {
          const px = x + 0.1 + hash2(x + k * 13, y + 71) * 0.8
          const pz = y + 0.1 + hash2(y + k * 17, x + 37) * 0.8
          const pick = hash2(x * 7 + k, y * 11)
          const spruceBias = d > 0.25 ? 0.72 : 0.3
          const v = pick < spruceBias ? 3 + (k % 2) : Math.floor(hash2(x + k, y) * 3)
          placements.push({ x: px, z: pz, s: 0.85 + hash2(x + k * 5, y * 3) * 0.55 + d * 0.35, r: hash2(x * 2, y + k) * 6.28, v })
        }
      }
    }
    instanced(treeVariants, placements, true)
    this.trees = placements
    const clutter = grassTiles.map(([x, y]) => ({ x: x + hash2(x, y + 11), z: y + hash2(x + 5, y), s: 0.7 + hash2(y, x + 3) * 0.7, r: hash2(x, y + 2) * 6.28, v: hash2(x + 9, y + 9) < 0.18 ? 1 : 0 }))
    instanced([tuft(), rocks()], clutter, false, true)

    // --- rocks: outcrops on steep ground, scattered boulders, stones along the shore ---
    const rockGeos = [boulder(1), boulder(2), boulder(3), boulder(4)]
    const rockPlace: { x: number; z: number; s: number; r: number; v: number }[] = []
    const cornerSlope = (x: number, y: number): number => {
      const a = heightAtCorner(x, y)
      return Math.max(Math.abs(a - heightAtCorner(x + 1, y)), Math.abs(a - heightAtCorner(x, y + 1)), Math.abs(a - heightAtCorner(x + 1, y + 1)))
    }
    const solid = (t: TileType | undefined): boolean => t === TileType.ROAD || t === TileType.PATH || (t as string) === 'building' || this.isWater(t)
    const reedPlace: { x: number; z: number; s: number; r: number; v: number }[] = []
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const t = type(x, y)
        if (t !== TileType.GRASS || this.world.tiles[y][x].structureId) continue
        const near = (dx: number, dy: number): TileType | undefined => type(x + dx, y + dy)
        const roadish = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]].some(([dx, dy]) => {
          const n = near(dx, dy)
          return n === TileType.ROAD || n === TileType.PATH || (n as string) === 'building'
        })
        const r1 = hash2(x * 5 + 3, y * 9 + 1)
        const slope = cornerSlope(x, y)
        const hgt = heightAtCorner(x, y)
        // outcrops: steep faces and high crests
        if (!roadish && (slope > 0.5 || hgt > 2.8) && r1 < 0.045) {
          const n = 1 + Math.floor(hash2(x, y * 3) * 3)
          for (let k = 0; k < n; k++) rockPlace.push({ x: x + hash2(x + k, y * 2) , z: y + hash2(y + k, x * 2), s: 0.7 + hash2(x * k, y + 4) * 1.1, r: hash2(x + k, y) * 6.28, v: Math.floor(hash2(x, y + k) * 4) })
        } else if (!roadish && r1 > 0.988) {
          rockPlace.push({ x: x + hash2(x, y + 8), z: y + hash2(x + 8, y), s: 0.45 + hash2(x + 2, y + 2) * 0.75, r: hash2(y, x) * 6.28, v: Math.floor(hash2(y + 1, x) * 4) })
        }
        // shore: reeds and stones where land meets water
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (!this.isWater(near(dx, dy))) continue
          const ex = x + 0.5 + dx * 0.46
          const ez = y + 0.5 + dy * 0.46
          if (hash2(x * 2 + dx, y * 3 + dy) < 0.45) {
            const n = 1 + Math.floor(hash2(x + dy, y + dx) * 2)
            for (let k = 0; k < n; k++) reedPlace.push({ x: ex + (dy ? (hash2(x + k, y) - 0.5) * 0.8 : 0), z: ez + (dx ? (hash2(y + k, x) - 0.5) * 0.8 : 0), s: 0.8 + hash2(x + k, y + 9) * 0.7, r: hash2(x, y + k) * 6.28, v: 0 })
          }
          if (hash2(x * 7 + dx, y * 5 + dy) < 0.1) rockPlace.push({ x: ex - dx * 0.1 + (dy ? (hash2(x, y) - 0.5) * 0.7 : 0), z: ez - dy * 0.1 + (dx ? (hash2(y, x) - 0.5) * 0.7 : 0), s: 0.3 + hash2(x + 5, y + 5) * 0.45, r: hash2(x + 1, y) * 6.28, v: Math.floor(hash2(x, y + 1) * 4) })
        }
      }
    }
    void solid
    instanced(rockGeos, rockPlace, true)
    instanced([reeds()], reedPlace, false, true)

    // lily pads drifting on the lakes
    const padGeo = colored(new THREE.CircleGeometry(0.17, 7), 0x3f5a2e)
    padGeo.rotateX(-Math.PI / 2)
    const pads: { x: number; z: number; s: number; r: number; v: number }[] = []
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (type(x, y) !== TileType.WATER) continue
        if (hash2(x * 11 + 2, y * 13 + 5) < 0.2) {
          const n = 1 + Math.floor(hash2(x, y) * 3)
          for (let k = 0; k < n; k++) pads.push({ x: x + 0.2 + hash2(x + k, y) * 0.6, z: y + 0.2 + hash2(y + k, x) * 0.6, s: 0.7 + hash2(x, y + k) * 0.8, r: hash2(x + k, y + k) * 6.28, v: 0 })
        }
      }
    }
    if (pads.length) {
      const mesh = new THREE.InstancedMesh(padGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), pads.length)
      pads.forEach((p, i) => {
        dummy.position.set(p.x, -0.055, p.z)
        dummy.rotation.set(0, p.r, 0)
        dummy.scale.setScalar(p.s)
        dummy.updateMatrix()
        mesh.setMatrixAt(i, dummy.matrix)
      })
      this.dynamic.add(mesh)
    }

    // --- brooks: a bank, then the moving water on top ---
    for (const line of getStreams()) {
      const bank: number[] = []
      const flow: number[] = []
      const uv: number[] = []
      let dist = 0
      const strip = (arr: number[], w: number, lift: number, withUv: boolean): void => {
        for (let i = 0; i < line.length - 1; i++) {
          const a = line[i]
          const b = line[i + 1]
          const tt = type(Math.floor((a.x + b.x) / 2), Math.floor((a.z + b.z) / 2))
          const under = tt === TileType.ROAD || tt === TileType.PATH || (tt as string) === 'building' || this.isWater(tt)
          const dx = b.x - a.x
          const dz = b.z - a.z
          const len = Math.hypot(dx, dz) || 1
          const nx = (-dz / len) * 0.5
          const nz = (dx / len) * 0.5
          // taper the ends so the brook thins into the hillside
          const taper = (k: number): number => Math.min(1, k / 6, (line.length - 1 - k) / 3)
          const wa = w * Math.max(0.25, taper(i))
          const wb = w * Math.max(0.25, taper(i + 1))
          if (i === 0) dist = 0
          const ya = groundHeight(a.x, a.z) + lift
          const yb = groundHeight(b.x, b.z) + lift
          if (!under && tt !== undefined) {
            arr.push(a.x + nx * wa, ya, a.z + nz * wa, b.x + nx * wb, yb, b.z + nz * wb, a.x - nx * wa, ya, a.z - nz * wa)
            arr.push(b.x + nx * wb, yb, b.z + nz * wb, b.x - nx * wb, yb, b.z - nz * wb, a.x - nx * wa, ya, a.z - nz * wa)
            if (withUv) uv.push(0, dist, 0, dist + len * 0.5, 1, dist, 0, dist + len * 0.5, 1, dist + len * 0.5, 1, dist)
          }
          dist += len * 0.5
        }
      }
      strip(bank, 1.15, 0.03, false)
      strip(flow, 0.7, 0.065, true)
      if (bank.length) this.dynamic.add(mkMesh(bank, null, BANK.getHex()))
      if (flow.length) {
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.Float32BufferAttribute(flow, 3))
        g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
        g.computeVertexNormals()
        const m = new THREE.Mesh(g, this.waterMaterial.clone())
        ;(m.material as THREE.MeshStandardMaterial).color.setHex(0x356c70)
        ;(m.material as THREE.MeshStandardMaterial).userData.base = 0x356c70
        this.waterMats.push(m.material as THREE.MeshStandardMaterial)
        this.waterMeshes.push(m)
        ;(m.material as THREE.MeshStandardMaterial).normalMap = this.normalMap
        m.receiveShadow = true
        m.userData.stream = true
        this.dynamic.add(m)
      }
    }

    this.dynamic.traverse((o) => {
      if (o.userData.detail) o.visible = this.detailOn
      if (o.userData.shadowLod) o.castShadow = this.detailOn
    })
    this.baked = this.world.tiles.map((row) => row.map((t) => t.type))
    this.corruptionSig = ''
  }

  setCollapse(level: number): void {
    this.collapse = level
  }

  // Ash-grey ground, ruptured by cracks that glow violet and then ember-red as the
  // corruption deepens. The glow is unlit, so it stands out most at night.
  private paintCorruption(): void {
    const W = this.world.width
    const H = this.world.height
    const ctx = this.corruptionCanvas.getContext('2d')!
    const cw = this.corruptionCanvas.width
    const ch = this.corruptionCanvas.height
    const img = ctx.createImageData(cw, ch)
    const d = img.data
    const val = (tx: number, ty: number): number => this.corrVals[Math.max(0, Math.min(H - 1, ty)) * W + Math.max(0, Math.min(W - 1, tx))]
    const smoothstep = (a: number, b: number, x: number): number => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
      return t * t * (3 - 2 * t)
    }
    for (let py = 0; py < ch; py++) {
      const v = (py + 0.5) / CORR_PX
      const ty = Math.floor(v - 0.5)
      const fy = v - 0.5 - ty
      for (let px = 0; px < cw; px++) {
        const u = (px + 0.5) / CORR_PX
        const tx = Math.floor(u - 0.5)
        const fx = u - 0.5 - tx
        const c = (val(tx, ty) * (1 - fx) + val(tx + 1, ty) * fx) * (1 - fy) + (val(tx, ty + 1) * (1 - fx) + val(tx + 1, ty + 1) * fx) * fy
        const o = (py * cw + px) * 4
        if (c < 0.02) {
          d[o] = 30
          d[o + 1] = 20
          d[o + 2] = 38
          d[o + 3] = 0
          continue
        }
        const water = this.corrWater[Math.max(0, Math.min(H - 1, Math.floor(v))) * W + Math.max(0, Math.min(W - 1, Math.floor(u)))] === 1
        let r = water ? 18 : 74
        let g = water ? 10 : 58
        let b = water ? 32 : 78
        let a = (water ? Math.min(0.9, c * 1.4) : smoothstep(0.04, 0.9, c) * 0.58)
        if (c > 0.26) {
          // two sets of fissures; the second only opens up once things are truly bad
          const n1 = valueNoise(u * 0.5 + 11.3, v * 0.5 + 4.7) * 0.62 + valueNoise(u * 1.3 + 3.1, v * 1.3 + 9.9) * 0.38
          const n2 = valueNoise(u * 0.85 + 70.2, v * 0.85 + 31.4) * 0.7 + valueNoise(u * 2.1 + 8.8, v * 2.1 + 40.1) * 0.3
          const w1 = 0.004 + 0.017 * Math.pow(c, 1.4)
          const w2 = c > 0.55 ? 0.003 + 0.012 * Math.pow((c - 0.55) / 0.45, 1.2) : 0
          const r1 = Math.abs(n1 - 0.5)
          const r2 = w2 ? Math.abs(n2 - 0.5) : 9
          const ridge = Math.min(r1 / w1, w2 ? r2 / w2 : 9)
          if (ridge < 2.6) {
            const hot = valueNoise(u * 0.3 + 90, v * 0.3 + 12)
            const glowR = 150 + hot * 105
            const glowG = 50 + hot * 40
            const glowB = 255 - hot * 190
            const k = ridge < 0.55 ? 1 : ridge < 1.2 ? 1 - smoothstep(0.55, 1.2, ridge) * 0.5 : (1 - smoothstep(1.2, 2.6, ridge)) * 0.5
            r = r + (glowR - r) * k
            g = g + (glowG - g) * k
            b = b + (glowB - b) * k
            a = Math.max(a, k * Math.min(1, c * 1.6))
          }
        }
        d[o] = r
        d[o + 1] = g
        d[o + 2] = b
        d[o + 3] = Math.round(a * 255)
      }
    }
    ctx.putImageData(img, 0, 0)
    this.corruptionTex.needsUpdate = true
  }

  // Rain: `wet` darkens the ground and trees a little; `puddle` fills the hollows and roads.
  setWet(wet: number, puddle: number): void {
    this.wetLevel = wet
    this.puddleLevel = puddle
    this.puddleMesh.visible = puddle > 0.02
    ;(this.puddleMesh.material as THREE.MeshStandardMaterial).opacity = Math.min(0.9, puddle * 0.95)
  }

  // Level of detail: from far out, grass tufts, pebbles and reeds are specks; skip them.
  private detailOn = true
  setDetail(visibleTiles: number): void {
    const on = this.detailOn ? visibleTiles < 40 : visibleTiles < 34
    if (on === this.detailOn) return
    this.detailOn = on
    this.dynamic.traverse((o) => {
      if (o.userData.detail) o.visible = on
      if (o.userData.shadowLod) o.castShadow = on
    })
  }

  setEvent(kind: string | null, level: number): void {
    this.evKind = kind
    this.evLevel = kind ? level : 0
  }

  // Colour the ground, trees and water for the collapse and for any world event in force.
  private applyCollapse(): void {
    const cl = (this.appliedCollapse = this.collapse)
    const k = this.evLevel
    const kind = this.evKind
    this.appliedEv = `${kind}:${k.toFixed(2)}`
    const LAND: Record<string, [number, number, number]> = {
      famine: [0.9, 0.88, 0.8], drought: [1.35, 1.2, 0.72], plague: [0.82, 1.0, 0.72], harsh_winter: [0.95, 1.0, 1.12], omen: [0.85, 0.85, 1.0], bountiful_harvest: [1.15, 1.1, 0.78],
      shared_dreams: [0.85, 0.97, 1.02], the_stranger: [0.92, 0.9, 0.9], the_gate: [0.95, 0.9, 1.1], the_colour: [1.12, 0.82, 1.18], wrong_mind: [0.96, 0.96, 0.98], tide_pact: [0.86, 1.0, 0.96],
    }
    const TREE: Record<string, [number, number, number]> = {
      famine: [1.0, 0.9, 0.8], drought: [1.3, 1.0, 0.6], plague: [0.85, 1.05, 0.7], harsh_winter: [1.25, 1.3, 1.4], omen: [0.9, 0.9, 1.1], bountiful_harvest: [1.1, 1.0, 0.8],
      shared_dreams: [0.85, 1.0, 1.05], the_stranger: [0.92, 0.9, 0.9], the_gate: [0.95, 0.9, 1.15], the_colour: [1.15, 0.78, 1.25], wrong_mind: [0.96, 0.96, 0.98], tide_pact: [0.85, 1.05, 0.95],
    }
    const mix = (table: Record<string, [number, number, number]>): [number, number, number] => {
      const m = kind ? table[kind] : undefined
      return m ? [1 + (m[0] - 1) * k, 1 + (m[1] - 1) * k, 1 + (m[2] - 1) * k] : [1, 1, 1]
    }
    const lm = mix(LAND)
    const dry = 1 - this.wetLevel * 0.16 // wet ground is darker
    this.appliedWet = this.wetLevel
    this.landMat?.color.setRGB((1 - cl * 0.22) * lm[0] * dry, (1 - cl * 0.3) * lm[1] * dry, (1 - cl * 0.2) * lm[2] * dry)
    const tm = mix(TREE)
    for (const m of this.liveMats) m.color.setRGB((1 - cl * 0.62) * tm[0] * dry, (1 - cl * 0.66) * tm[1] * dry, (1 - cl * 0.6) * tm[2] * dry)
    const WATER: Record<string, number> = { famine: 0x4a5a58, drought: 0x77683a, plague: 0x4f6a35, harsh_winter: 0xd5e6ef, omen: 0x23324a, shared_dreams: 0x1d3a3a, the_gate: 0x2a2a60, the_colour: 0x7a2a8a, tide_pact: 0x2f6b55 }
    const ink = new THREE.Color(0x150a1e)
    const tint = new THREE.Color()
    for (const m of this.waterMats) {
      m.color.setHex((m.userData.base as number) ?? 0x2c5a60)
      if (kind && WATER[kind]) m.color.lerp(tint.setHex(WATER[kind]), k * (kind === 'harsh_winter' ? 0.92 : 0.7))
      m.color.lerp(ink, cl * 0.92)
      m.opacity = kind === 'harsh_winter' ? 0.84 + 0.14 * k : 0.84
      m.emissive.setHex(0x6a22a0)
      m.emissiveIntensity = cl * 0.8
    }
    // a drought draws the lakes down; ice sits a touch higher
    for (const w of this.waterMeshes) w.position.y = kind === 'drought' ? -0.11 * k : kind === 'harsh_winter' ? 0.02 * k : 0
    const snow = this.snowMesh.material as THREE.MeshStandardMaterial
    this.snowMesh.visible = kind === 'harsh_winter' && k > 0.01
    snow.opacity = 0.9 * (kind === 'harsh_winter' ? k : 0)
  }

  update(elapsedSec: number, darkness: number, storm: number): void {
    // Rebuild on a permanent tile change.
    let dirty = false
    if (this.baked) {
      outer: for (let y = 0; y < this.world.height; y++) {
        const row = this.baked[y]
        for (let x = 0; x < this.world.width; x++) {
          if (row[x] !== this.world.tiles[y][x].type) {
            dirty = true
            break outer
          }
        }
      }
    }
    if (!dirty && this.buildingSignature() !== this.bakedBuildings) dirty = true
    if (dirty) this.rebuild()

    // Water drift.
    this.normalMap.offset.set((elapsedSec * 0.012) % 1, (elapsedSec * 0.008) % 1)
    void darkness
    void storm

    // Corruption + fog textures, rewritten only when a tile's value changed.
    const W = this.world.width
    let sig = 0
    let count = 0
    for (let y = 0; y < this.world.height; y++) {
      for (let x = 0; x < W; x++) {
        const c = this.world.tiles[y][x].corruption
        if (c) {
          count++
          sig += c * (1 + ((x * 31 + y * 17) % 13))
        }
      }
    }
    const key = `${count}:${sig.toFixed(4)}`
    if (key !== this.corruptionSig) {
      this.corruptionSig = key
      this.fogData.fill(0)
      for (let y = 0; y < this.world.height; y++) {
        for (let x = 0; x < W; x++) {
          const tile = this.world.tiles[y][x]
          const i = (y * W + x) * 4
          this.corrVals[y * W + x] = tile.corruption ?? 0
          this.corrWater[y * W + x] = this.isWater(tile.type) || tile.bridge ? 1 : 0
          this.fogData[i] = 0xa8
          this.fogData[i + 1] = 0x90
          this.fogData[i + 2] = 0xb8
          const c = tile.corruption
          if (c && c >= 0.5) this.fogData[i + 3] = Math.round((c - 0.5) * 0.7 * 255)
        }
      }
      this.fogTex.needsUpdate = true
      this.corrDirty = true
    }
    // Painting the cracked, glowing overlay is the costly bit: at most about once a second.
    if (this.corrDirty && elapsedSec - this.lastPaint > 1) {
      this.corrDirty = false
      this.lastPaint = elapsedSec
      this.paintCorruption()
    }

    // The collapse look is applied to the shared materials only when it has moved.
    if (Math.abs(this.collapse - this.appliedCollapse) > 0.004 || Math.abs(this.wetLevel - this.appliedWet) > 0.01 || `${this.evKind}:${this.evLevel.toFixed(2)}` !== this.appliedEv) this.applyCollapse()
  }
}
