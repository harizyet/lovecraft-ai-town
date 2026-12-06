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

// Roads sit on the tile grid in the simulation, but are drawn as winding lanes: a smooth
// displacement field applied to everything that belongs on a road -- the road surface,
// lamp posts and villagers walking along it. How far a stretch may swing depends on the
// free space around it (a clearance map), so lanes bend widely across open ground and
// stay put where they squeeze between buildings or water.
let clearance: Float32Array | null = null
let clearW = 0
let clearH = 0

// Tile distance (Chebyshev, capped) from each tile to the nearest building or water.
export function setWarpClearance(world: { width: number; height: number; tiles: { type: string }[][] }): void {
  const W = world.width
  const H = world.height
  const CAP = 8
  const d = new Float32Array(W * H).fill(CAP)
  const queue: number[] = []
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = world.tiles[y][x].type
      if (t === 'building' || t === 'water' || t === 'brackish_water') {
        d[y * W + x] = 0
        queue.push(y * W + x)
      }
    }
  }
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi]
    const cx = cur % W
    const cy = (cur / W) | 0
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx
        const ny = cy + dy
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue
        const ni = ny * W + nx
        if (d[ni] > d[cur] + 1) {
          d[ni] = d[cur] + 1
          queue.push(ni)
        }
      }
    }
  }
  // The map's own edge is an obstacle too: a road must not bend off the map.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const edge = Math.min(x, y, W - 1 - x, H - 1 - y) + 1
      if (edge < d[y * W + x]) d[y * W + x] = edge
    }
  }
  clearance = d
  clearW = W
  clearH = H
}

function clearanceAt(x: number, z: number): number {
  if (!clearance) return 2
  const fx = Math.min(clearW - 1.001, Math.max(0, x - 0.5))
  const fz = Math.min(clearH - 1.001, Math.max(0, z - 0.5))
  const x0 = Math.floor(fx)
  const z0 = Math.floor(fz)
  const tx = fx - x0
  const tz = fz - z0
  const a = clearance[z0 * clearW + x0]
  const b = clearance[z0 * clearW + x0 + 1]
  const c = clearance[(z0 + 1) * clearW + x0]
  const d = clearance[(z0 + 1) * clearW + x0 + 1]
  return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz
}

export function roadWarp(x: number, z: number): { dx: number; dz: number } {
  // How far this spot may move: little beside buildings/water, a lot in the open.
  const free = clearanceAt(x, z)
  const amp = Math.max(0.12, Math.min(2.6, 0.35 + (free - 2) * 0.75))
  const long = (a: number, b: number): number => valueNoise(x * 0.075 + a, z * 0.075 + b) - 0.5
  const mid = (a: number, b: number): number => valueNoise(x * 0.19 + a, z * 0.19 + b) - 0.5
  const rag = (a: number, b: number): number => valueNoise(x * 1.7 + a, z * 1.7 + b) - 0.5
  const bx = Math.tanh(2.6 * long(11.3, 3.1) + 1.2 * mid(7.7, 19.1))
  const bz = Math.tanh(2.6 * long(71.7, 29.4) + 1.2 * mid(53.2, 2.8))
  let dx = bx * amp + rag(5.5, 9.9) * 0.12
  let dz = bz * amp + rag(41.5, 17.2) * 0.12
  // Safety net: never leave the map.
  if (clearance) {
    dx = Math.max(0.25 - x, Math.min(clearW - 0.25 - x, dx))
    dz = Math.max(0.25 - z, Math.min(clearH - 0.25 - z, dz))
  }
  return { dx, dz }
}

// ---------------------------------------------------------------------------------
// Ground height. The simulation grid is flat; this is purely how the town is drawn:
// rolling hills in the open, levelled pads under buildings, flat banks around water,
// and a fade back to the moor at the map edge. Everything that stands on the ground
// (buildings, villagers, trees, lamps, roads) asks `groundHeight`.

let HF: Float32Array | null = null
let hfW = 0 // tiles
let hfH = 0

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

function fbm(x: number, z: number): number {
  return valueNoise(x, z) * 0.6 + valueNoise(x * 2.1 + 13, z * 2.1 + 7) * 0.28 + valueNoise(x * 4.3 + 5, z * 4.3 + 31) * 0.12
}

type HeightWorld = {
  width: number
  height: number
  tiles: { type: string; bridge?: boolean }[][]
  buildings: Map<string, { position: { x: number; y: number }; size: { x: number; y: number } }>
}


const MAX_GRADE = 0.2 // rise per tile along a road (about 11 degrees)

function carveRoads(world: HeightWorld, data: Float32Array, cw: number, W: number, H: number): void {
  const pts: { x: number; z: number; tx: number; ty: number; p: number }[] = []
  const at = new Map<string, number>()
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const ty = world.tiles[y]?.[x]?.type
      if ((ty !== 'road' && ty !== 'path') || world.tiles[y][x].bridge) continue
      const cx = x + 0.5
      const cz = y + 0.5
      const w = roadWarp(cx, cz)
      const wx = Math.max(0.5, Math.min(W - 0.5, cx + w.dx))
      const wz = Math.max(0.5, Math.min(H - 0.5, cz + w.dz))
      at.set(`${x},${y}`, pts.length)
      pts.push({ x: wx, z: wz, tx: x, ty: y, p: groundHeightOn(data, cw, W, H, wx, wz) })
    }
  }
  if (!pts.length) return
  // 1. smooth the profile along the roads (gaussian over nearby road tiles)
  const smooth = pts.map((a) => {
    let sw = 0
    let sh = 0
    for (const b of pts) {
      const d2 = (a.tx - b.tx) ** 2 + (a.ty - b.ty) ** 2
      if (d2 > 100) continue
      const w = Math.exp(-d2 / 18)
      sw += w
      sh += w * b.p
    }
    return sh / sw
  })
  // 2. cap the gradient between neighbouring road tiles
  for (let pass = 0; pass < 24; pass++) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        const j = at.get(`${a.tx + dx},${a.ty + dy}`)
        if (j === undefined) continue
        const diff = smooth[j] - smooth[i]
        if (Math.abs(diff) > MAX_GRADE) {
          const fix = (Math.abs(diff) - MAX_GRADE) / 2
          smooth[i] += Math.sign(diff) * fix
          smooth[j] -= Math.sign(diff) * fix
        }
      }
    }
  }
  pts.forEach((p, i) => (p.p = smooth[i]))
  // 3. pull the ground within reach of each lane toward its profile
  pullToProfile(data, cw, W, H, pts, 2.3, 0.85)
}

function pullToProfile(data: Float32Array, cw: number, W: number, H: number, pts: { x: number; z: number; p: number }[], R: number, inner: number): void {
  const next = data.slice()
  for (let cy = 0; cy <= H; cy++) {
    for (let cx = 0; cx <= W; cx++) {
      let wmax = 0
      let sw = 0
      let sp = 0
      for (const p of pts) {
        if (Math.abs(p.x - cx) > R || Math.abs(p.z - cy) > R) continue
        const d = Math.hypot(p.x - cx, p.z - cy)
        const w = 1 - smoothstep(inner, R, d)
        if (w <= 0) continue
        wmax = Math.max(wmax, w)
        sw += w
        sp += w * p.p
      }
      if (wmax > 0) {
        const i = cy * cw + cx
        next[i] = data[i] + (sp / sw - data[i]) * wmax
      }
    }
  }
  data.set(next)
}

// Brooks. Each one rises on a hill and runs downhill (steepest descent on a smoothed copy of
// the ground) until it reaches a lake, the map edge or the village. The ground along it is
// levelled into a shallow channel at a steadily falling height, so it really does flow.
let STREAMS: { x: number; z: number }[][] = []
export function getStreams(): { x: number; z: number }[][] {
  return STREAMS
}

function traceStreams(world: HeightWorld, data: Float32Array, cw: number, W: number, H: number, waterD: Float32Array): void {
  STREAMS = []
  const sm = data.slice()
  for (let pass = 0; pass < 3; pass++) {
    const src = sm.slice()
    for (let cy = 1; cy < H; cy++) {
      for (let cx = 1; cx < W; cx++) {
        let sum = 0
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += src[(cy + dy) * cw + cx + dx]
        sm[cy * cw + cx] = sum / 9
      }
    }
  }
  const nearBuilding = (x: number, z: number): boolean => {
    for (const b of world.buildings.values()) {
      if (x > b.position.x - 1.6 && x < b.position.x + b.size.x + 1.6 && z > b.position.y - 1.6 && z < b.position.y + b.size.y + 1.6) return true
    }
    return false
  }
  const cands: { x: number; y: number; h: number }[] = []
  for (let cy = 4; cy < H - 3; cy++) {
    for (let cx = 4; cx < W - 3; cx++) {
      const h = sm[cy * cw + cx]
      if (h > 0.8 && waterD[cy * cw + cx] > 1.5 && !nearBuilding(cx, cy)) cands.push({ x: cx, y: cy, h })
    }
  }
  cands.sort((a, b) => b.h - a.h)
  const sources: { x: number; y: number }[] = []
  for (const c of cands) {
    if (sources.length >= 3) break
    if (sources.every((s) => Math.hypot(s.x - c.x, s.y - c.y) > 16)) sources.push(c)
  }
  for (const src of sources) {
    let cx = src.x
    let cy = src.y
    const path: { x: number; z: number }[] = [{ x: cx, z: cy }]
    const seen = new Set<number>([cy * cw + cx])
    for (let step = 0; step < 110; step++) {
      let best = -1
      let bestScore = Infinity
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue
          const nx = cx + dx
          const ny = cy + dy
          if (nx < 1 || ny < 1 || nx >= W || ny >= H) continue
          const ni = ny * cw + nx
          if (seen.has(ni)) continue
          // lowest neighbour, with a little noise so brooks wander instead of ruling straight lines
          const score = sm[ni] + (hash2(nx * 3 + step, ny * 7) - 0.5) * 0.12 + (dx && dy ? 0.015 : 0)
          if (score < bestScore) {
            bestScore = score
            best = ni
          }
        }
      }
      if (best < 0 || sm[best] > sm[cy * cw + cx] + 0.02) break
      cx = best % cw
      cy = (best / cw) | 0
      seen.add(best)
      if (nearBuilding(cx, cy)) break
      path.push({ x: cx, z: cy })
      if ((waterD[best] < 1.2 && path.length >= 14) || cx <= 1 || cy <= 1 || cx >= W - 1 || cy >= H - 1) break
    }
    if (path.length < 7) continue
    // round the corners (chaikin) so the course curves
    let line = path
    for (let it = 0; it < 3; it++) {
      const out: { x: number; z: number }[] = [line[0]]
      for (let i = 0; i < line.length - 1; i++) {
        const a = line[i]
        const b = line[i + 1]
        out.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 })
      }
      out.push(line[line.length - 1])
      line = out
    }
    STREAMS.push(line)
    // profile: the smoothed ground along the course, never rising, a hair below the banks
    let level = Infinity
    const prof = line.map((q) => {
      level = Math.min(level, groundHeightOn(sm, cw, W, H, q.x, q.z))
      return { x: q.x, z: q.z, p: Math.max(0.02, level - 0.08) }
    })
    pullToProfile(data, cw, W, H, prof, 1.7, 0.6)
  }
}


// Bilinear-ish lookup used before the field is published (same triangle split).
function groundHeightOn(data: Float32Array, cw: number, W: number, H: number, x: number, z: number): number {
  const fx = Math.max(0, Math.min(W - 0.0001, x))
  const fz = Math.max(0, Math.min(H - 0.0001, z))
  const x0 = Math.floor(fx)
  const z0 = Math.floor(fz)
  const u = fx - x0
  const v = fz - z0
  const a = data[z0 * cw + x0]
  const b = data[z0 * cw + x0 + 1]
  const c = data[(z0 + 1) * cw + x0]
  const d = data[(z0 + 1) * cw + x0 + 1]
  return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v)
}

// 0..1: how wooded a spot is. Woods form irregular stands, thicker towards their middle.
export function forestDensity(x: number, z: number): number {
  return smoothstep(0.45, 0.62, fbm(x * 0.07 + 21, z * 0.07 + 57))
}

export const MAX_HILL = 3.4

export function setHeightField(world: HeightWorld): void {
  const W = world.width
  const H = world.height
  BRIDGES.clear()
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (world.tiles[y]?.[x]?.bridge) BRIDGES.add(y * W + x)
  const cw = W + 1
  const ch = H + 1
  const t = (x: number, y: number): string | undefined => (x < 0 || y < 0 || x >= W || y >= H ? undefined : world.tiles[y]?.[x]?.type)
  // distance (tiles) from each corner to the nearest water, and to a road
  const INF = 99
  const waterD = new Float32Array(cw * ch).fill(INF)
  const roadD = new Float32Array(cw * ch).fill(INF)
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      let wd = INF
      let rd = INF
      for (let dy = -4; dy <= 3; dy++) {
        for (let dx = -4; dx <= 3; dx++) {
          const ty = t(cx + dx, cy + dy)
          if (!ty) continue
          const dist = Math.max(Math.abs(dx + 0.5), Math.abs(dy + 0.5)) - 0.5
          if ((ty === 'water' || ty === 'brackish_water' || world.tiles[cy + dy]?.[cx + dx]?.bridge) && dist < wd) wd = dist
          if ((ty === 'road' || ty === 'path') && dist < rd) rd = dist
        }
      }
      waterD[cy * cw + cx] = wd
      roadD[cy * cw + cx] = rd
    }
  }
  const data = new Float32Array(cw * ch)
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      // broad hills with flat low country between them, plus a gentle roll everywhere
      const n = fbm(cx * 0.05 + 3.7, cy * 0.05 + 9.1)
      const hills = Math.pow(Math.max(0, (n - 0.33) / 0.45), 1.1) * MAX_HILL * 1.3
      const roll = (fbm(cx * 0.11 + 50, cy * 0.11 + 20) - 0.5) * 0.7
      let h = hills + roll + 0.35
      h *= smoothstep(0.5, 2, waterD[cy * cw + cx]) // lakes sit in flat ground
      h *= 0.35 + 0.65 * smoothstep(0.6, 4.5, roadD[cy * cw + cx]) // hills ease off near roads, which are then graded below
      const edge = Math.min(cx, cy, W - cx, H - cy)
      h *= smoothstep(0, 5, edge) // fades into the moor at the border
      data[cy * cw + cx] = Math.max(waterD[cy * cw + cx] < 1 ? 0 : -0.05, h)
    }
  }
  traceStreams(world, data, cw, W, H, waterD)
  // Roads: cut a corridor along the (warped) lane at a smooth, gently graded height, so
  // a road climbs a hill the way a real one does instead of following every bump.
  carveRoads(world, data, cw, W, H)
  // Level a pad under every building, blended into the slope around it.
  for (const b of world.buildings.values()) {
    const x0 = b.position.x
    const y0 = b.position.y
    const x1 = x0 + b.size.x
    const y1 = y0 + b.size.y
    let sum = 0
    let n = 0
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        if (cx < 0 || cy < 0 || cx > W || cy > H) continue
        sum += data[cy * cw + cx]
        n++
      }
    }
    if (!n) continue
    const pad = sum / n
    const M = 2.5
    for (let cy = Math.floor(y0 - M); cy <= Math.ceil(y1 + M); cy++) {
      for (let cx = Math.floor(x0 - M); cx <= Math.ceil(x1 + M); cx++) {
        if (cx < 0 || cy < 0 || cx > W || cy > H) continue
        const dx = Math.max(x0 - cx, 0, cx - x1)
        const dy = Math.max(y0 - cy, 0, cy - y1)
        const w = 1 - smoothstep(0.4, M, Math.hypot(dx, dy))
        const i = cy * cw + cx
        data[i] += (pad - data[i]) * w
      }
    }
  }
  HF = data
  hfW = W
  hfH = H
}

const BRIDGES = new Set<number>()
export const BRIDGE_LIFT = 0.14

// Where a villager's feet go: the ground, or the deck of a bridge.
export function standHeight(x: number, z: number): number {
  const g = groundHeight(x, z)
  return BRIDGES.has(Math.floor(z) * hfW + Math.floor(x)) ? g + BRIDGE_LIFT + 0.045 : g
}

// Height of the ground at a world position (tile units). Uses the same triangle split
// as the terrain mesh so things placed on it sit exactly on the drawn surface.
export function groundHeight(x: number, z: number): number {
  if (!HF) return 0
  const fx = Math.max(0, Math.min(hfW - 0.0001, x))
  const fz = Math.max(0, Math.min(hfH - 0.0001, z))
  const x0 = Math.floor(fx)
  const z0 = Math.floor(fz)
  const u = fx - x0
  const v = fz - z0
  const cw = hfW + 1
  const a = HF[z0 * cw + x0] // (0,0)
  const b = HF[z0 * cw + x0 + 1] // (1,0)
  const c = HF[(z0 + 1) * cw + x0] // (0,1)
  const d = HF[(z0 + 1) * cw + x0 + 1] // (1,1)
  // triangles (a, c, b) and (b, c, d): the split runs from b to c
  return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v)
}

export function heightAtCorner(cx: number, cy: number): number {
  return HF ? HF[cy * (hfW + 1) + cx] : 0
}

/** How loud a world sound at (x, z) is for the camera focus: 1 beside it, 0 beyond `radius`. */
export function earGain(x: number, z: number, focus: { x: number; z: number } | undefined, radius: number): number {
  if (!focus) return 0
  const d = Math.hypot(x - focus.x, z - focus.z) / Math.max(1, radius)
  return d >= 1 ? 0 : (1 - d) * (1 - d)
}
