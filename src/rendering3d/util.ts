import * as THREE from 'three'

// Shared helpers for the 3D renderer. One world unit = one map tile.

export function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function hash2(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

export function mulberry(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Smooth value noise, used for meadow patchiness.
export function valueNoise(x: number, y: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const a = hash2(x0, y0)
  const b = hash2(x0 + 1, y0)
  const c = hash2(x0, y0 + 1)
  const d = hash2(x0 + 1, y0 + 1)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

const matCache = new Map<string, THREE.MeshStandardMaterial>()

// Flat-shaded matte material, cached by colour so a whole town shares a handful.
export function mat(color: number, opts: { rough?: number; metal?: number; emissive?: number; emissiveIntensity?: number } = {}): THREE.MeshStandardMaterial {
  const key = `${color}|${opts.rough ?? ''}|${opts.metal ?? ''}|${opts.emissive ?? ''}|${opts.emissiveIntensity ?? ''}`
  let m = matCache.get(key)
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color,
      roughness: opts.rough ?? 0.92,
      metalness: opts.metal ?? 0,
      flatShading: true,
      emissive: opts.emissive ?? 0x000000,
      emissiveIntensity: opts.emissiveIntensity ?? 1,
    })
    matCache.set(key, m)
  }
  return m
}

export function tint(color: number, factor: number): number {
  const c = new THREE.Color(color)
  c.multiplyScalar(factor)
  return c.getHex()
}

export function lerpColor(a: number, b: number, t: number): THREE.Color {
  return new THREE.Color(a).lerp(new THREE.Color(b), Math.max(0, Math.min(1, t)))
}

export function box(w: number, h: number, d: number, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material)
  m.position.set(x, y + h / 2, z) // y is the bottom edge
  m.castShadow = true
  m.receiveShadow = true
  return m
}

export function cyl(rTop: number, rBottom: number, h: number, material: THREE.Material, x = 0, y = 0, z = 0, seg = 8): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, seg), material)
  m.position.set(x, y + h / 2, z)
  m.castShadow = true
  m.receiveShadow = true
  return m
}

export function cone(r: number, h: number, material: THREE.Material, x = 0, y = 0, z = 0, seg = 8): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, seg), material)
  m.position.set(x, y + h / 2, z)
  m.castShadow = true
  m.receiveShadow = true
  return m
}

export function sphere(r: number, material: THREE.Material, x = 0, y = 0, z = 0, detail = 1): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.IcosahedronGeometry(r, detail), material)
  m.position.set(x, y, z)
  m.castShadow = true
  return m
}

// A prism roof: ridge runs along X (ridgeAlongX) or Z. `width` is the span across the
// slope, `length` the ridge direction. y=0 is the eave line.
// Roof UVs: along the ridge (x) and up the slope, so shingle courses run level.
function roofUV(g: THREE.BufferGeometry): void {
  const pos = g.getAttribute('position')
  const uv = new Float32Array(pos.count * 2)
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = pos.getX(i) * 1.6
    uv[i * 2 + 1] = (pos.getZ(i) >= 0 ? 1 : -1) * Math.hypot(pos.getY(i), pos.getZ(i)) * 1.6 + pos.getY(i) * 0.4
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
}

export function gableRoof(span: number, length: number, rise: number, overhang: number, material: THREE.Material, ridgeAlongX: boolean): THREE.Mesh {
  const hs = span / 2 + overhang
  const hl = length / 2 + overhang
  // Local: ridge along X. Slopes face +Z / -Z.
  const v = [
    // front slope
    -hl, 0, hs, hl, 0, hs, hl, rise, 0,
    -hl, 0, hs, hl, rise, 0, -hl, rise, 0,
    // back slope
    hl, 0, -hs, -hl, 0, -hs, -hl, rise, 0,
    hl, 0, -hs, -hl, rise, 0, hl, rise, 0,
    // gable ends
    -hl, 0, -hs, -hl, 0, hs, -hl, rise, 0,
    hl, 0, hs, hl, 0, -hs, hl, rise, 0,
  ]
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3))
  g.computeVertexNormals()
  roofUV(g)
  const m = new THREE.Mesh(g, material)
  if (!ridgeAlongX) m.rotation.y = Math.PI / 2
  m.castShadow = true
  m.receiveShadow = true
  return m
}

// A gambrel (barn-style, double-pitch) roof, the classic New England silhouette.
export function gambrelRoof(span: number, length: number, rise: number, overhang: number, material: THREE.Material, ridgeAlongX: boolean): THREE.Mesh {
  const hs = span / 2 + overhang
  const hl = length / 2 + overhang
  const k = hs * 0.55 // knuckle half-span
  const kh = rise * 0.62 // knuckle height
  const prof: [number, number][] = [[-hs, 0], [-k, kh], [0, rise], [k, kh], [hs, 0]]
  const v: number[] = []
  for (let i = 0; i < prof.length - 1; i++) {
    const [z0, y0] = prof[i]
    const [z1, y1] = prof[i + 1]
    v.push(-hl, y0, z0, hl, y0, z0, hl, y1, z1, -hl, y0, z0, hl, y1, z1, -hl, y1, z1)
  }
  // gable ends (fan)
  for (let i = 1; i < prof.length - 1; i++) {
    const [z0, y0] = prof[0]
    const [z1, y1] = prof[i]
    const [z2, y2] = prof[i + 1]
    v.push(-hl, y0, z0, -hl, y2, z2, -hl, y1, z1)
    v.push(hl, y0, z0, hl, y1, z1, hl, y2, z2)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3))
  g.computeVertexNormals()
  roofUV(g)
  const m = new THREE.Mesh(g, material)
  if (!ridgeAlongX) m.rotation.y = Math.PI / 2
  m.castShadow = true
  m.receiveShadow = true
  return m
}

export function hipRoof(w: number, d: number, rise: number, overhang: number, material: THREE.Material): THREE.Mesh {
  const g = new THREE.ConeGeometry(0.7071, rise, 4, 1)
  g.rotateY(Math.PI / 4)
  const m = new THREE.Mesh(g, material)
  m.scale.set(w + overhang * 2, 1, d + overhang * 2)
  m.position.y = rise / 2
  m.castShadow = true
  m.receiveShadow = true
  return m
}

let glowTex: THREE.Texture | null = null
export function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.35, 'rgba(255,255,255,0.45)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  glowTex = new THREE.CanvasTexture(c)
  glowTex.colorSpace = THREE.SRGBColorSpace
  return glowTex
}

// A flat additive pool of light on the ground (windows, lamps, fires).
export function groundGlow(color: number, size: number, material?: THREE.MeshBasicMaterial): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    material ?? new THREE.MeshBasicMaterial({ map: glowTexture(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 })
  )
  m.rotation.x = -Math.PI / 2
  m.position.y = 0.05
  m.renderOrder = 2
  return m
}

// World.getTile does not bounds-check; neighbour lookups at the map edge need to.
export function tileType(world: { width: number; height: number; tiles: { type: string }[][] }, x: number, y: number): string | undefined {
  if (x < 0 || y < 0 || x >= world.width || y >= world.height) return undefined
  return world.tiles[y][x].type
}

// Roads sit on the tile grid in the simulation, but are drawn meandering: a smooth
// displacement field (broad bends plus a little raggedness) applied to everything that
// belongs on a road -- the road surface, lamp posts, and villagers walking along it.
export function roadWarp(x: number, z: number): { dx: number; dz: number } {
  const bendX = valueNoise(x * 0.16 + 11.3, z * 0.16 + 3.1) - 0.5
  const bendZ = valueNoise(x * 0.16 + 71.7, z * 0.16 + 29.4) - 0.5
  const rag = 0.07
  const ragX = valueNoise(x * 1.7 + 5.5, z * 1.7 + 9.9) - 0.5
  const ragZ = valueNoise(x * 1.7 + 41.5, z * 1.7 + 17.2) - 0.5
  return { dx: bendX * 1.6 + ragX * rag * 2, dz: bendZ * 1.6 + ragZ * rag * 2 }
}
