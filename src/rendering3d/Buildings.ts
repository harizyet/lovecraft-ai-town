import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { Building, BuildingType } from '@/types'
import { box, cyl, cone, sphere, mat, gableRoof, gambrelRoof, hipRoof, groundGlow, hashString, groundHeight, mulberry, tint } from './util'

// Procedural 1920s New England architecture: weathered clapboard, brick, fieldstone,
// gambrel roofs, a white meetinghouse steeple, gas lanterns -- and, where the cults
// have been, things that do not belong.

export interface BuildCtx {
  windowMat: THREE.MeshStandardMaterial // warm lit windows (shared; intensity set by lighting)
  glassMat: THREE.MeshStandardMaterial // stained glass
  greenMat: THREE.MeshStandardMaterial // apothecary jars
  fireMat: THREE.MeshStandardMaterial // forge fire
  sigilMat: THREE.MeshBasicMaterial // cult glyphs
  poolMat: THREE.MeshBasicMaterial // warm ground pool in front of doors
  walls: Record<'clapboard' | 'brick' | 'stone' | 'shingle', THREE.Texture>
}

export interface BuildingView {
  group: THREE.Group
  top: number // world y just above the roof, for labels
  openAir: boolean // villagers stay visible inside the footprint
  tick?: (t: number, darkness: number) => void
  // Where villagers go in and out. `pivot` is the hinged leaf, if the building has one.
  door: { x: number; z: number; pivot?: THREE.Object3D; open: number }
}

const OPEN_AIR = new Set<BuildingType>([BuildingType.TOWN_SQUARE, BuildingType.PARK, BuildingType.MARKET, BuildingType.FARM, BuildingType.CULT_SHRINE, BuildingType.CARPENTER_WORKSHOP])

export function isOpenAir(type: BuildingType): boolean {
  return OPEN_AIR.has(type)
}

export function createWallTextures(): BuildCtx['walls'] {
  const mk = (draw: (g: CanvasRenderingContext2D) => void): THREE.Texture => {
    const c = document.createElement('canvas')
    c.width = c.height = 128
    const g = c.getContext('2d')!
    draw(g)
    const t = new THREE.CanvasTexture(c)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 4
    return t
  }
  const clapboard = mk((g) => {
    g.fillStyle = '#e8e8e8'
    g.fillRect(0, 0, 128, 128)
    for (let i = 0; i < 4; i++) {
      const y = i * 32
      const grad = g.createLinearGradient(0, y, 0, y + 32)
      grad.addColorStop(0, 'rgba(0,0,0,0.38)')
      grad.addColorStop(0.12, 'rgba(255,255,255,0.0)')
      grad.addColorStop(1, 'rgba(0,0,0,0.08)')
      g.fillStyle = grad
      g.fillRect(0, y, 128, 32)
    }
    for (let i = 0; i < 400; i++) {
      g.fillStyle = `rgba(0,0,0,${Math.random() * 0.07})`
      g.fillRect(Math.random() * 128, Math.random() * 128, 1 + Math.random() * 14, 1)
    }
  })
  const brick = mk((g) => {
    g.fillStyle = '#bdbdbd'
    g.fillRect(0, 0, 128, 128)
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 5; col++) {
        const x = col * 28 - (row % 2 ? 14 : 0)
        const v = 205 + Math.random() * 50
        g.fillStyle = `rgb(${v},${v * 0.92},${v * 0.9})`
        g.fillRect(x + 1.5, row * 16 + 1.5, 25, 13)
      }
    }
  })
  const stone = mk((g) => {
    g.fillStyle = '#9a9a9a'
    g.fillRect(0, 0, 128, 128)
    let y = 0
    while (y < 128) {
      const h = 22 + Math.random() * 14
      let x = -Math.random() * 20
      while (x < 128) {
        const w = 24 + Math.random() * 28
        const v = 175 + Math.random() * 70
        g.fillStyle = `rgb(${v},${v},${v * 0.97})`
        g.fillRect(x + 1.5, y + 1.5, w - 3, h - 3)
        x += w
      }
      y += h
    }
  })
  const shingle = mk((g) => {
    g.fillStyle = '#d4d4d4'
    g.fillRect(0, 0, 128, 128)
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const x = col * 16 + (row % 2 ? 8 : 0)
        const v = 185 + Math.random() * 60
        g.fillStyle = `rgb(${v},${v},${v})`
        g.beginPath()
        g.moveTo(x, row * 16)
        g.lineTo(x + 15, row * 16)
        g.lineTo(x + 15, row * 16 + 12)
        g.quadraticCurveTo(x + 8, row * 16 + 17, x, row * 16 + 12)
        g.fill()
      }
    }
  })
  return { clapboard, brick, stone, shingle }
}

const wallMatCache = new Map<string, THREE.MeshStandardMaterial>()
function wallMat(ctx: BuildCtx, kind: 'clapboard' | 'brick' | 'stone' | 'shingle', color: number): THREE.MeshStandardMaterial {
  const key = `${kind}${color}`
  let m = wallMatCache.get(key)
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, map: ctx.walls[kind], roughness: 0.95, flatShading: true })
    wallMatCache.set(key, m)
  }
  return m
}

// A box whose UVs are scaled to world size, so siding/brick density is constant.
function wall(ctx: BuildCtx, kind: 'clapboard' | 'brick' | 'stone' | 'shingle', color: number, w: number, h: number, d: number, x = 0, y = 0, z = 0): THREE.Mesh {
  const g = new THREE.BoxGeometry(w, h, d)
  const uv = g.getAttribute('uv')
  const dims: [number, number][] = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]]
  const scale = kind === 'clapboard' ? [1.6, 2.0] : kind === 'brick' ? [1.8, 1.8] : [1.1, 1.1]
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v
      uv.setXY(i, uv.getX(i) * dims[f][0] * scale[0], uv.getY(i) * dims[f][1] * scale[1])
    }
  }
  const m = new THREE.Mesh(g, wallMat(ctx, kind, color))
  m.position.set(x, y + h / 2, z)
  m.castShadow = true
  m.receiveShadow = true
  return m
}

function roofMat(ctx: BuildCtx, color: number): THREE.MeshStandardMaterial {
  return wallMat(ctx, 'shingle', color)
}

const PAL = {
  clap: [0xb3ad99, 0x9bb0ad, 0xc2b08e, 0x8fa196, 0xcbc4ae, 0xa8a38c],
  brick: [0x9a5242, 0x8a4a3a, 0xa8604a],
  slate: [0x4f5a66, 0x5b6470, 0x46505a],
  shingle: [0x7a5a42, 0x86644a, 0x6a4f3a],
  trim: 0xc9c4b4,
  door: [0x2a2019, 0x3a2a1f, 0x1f2a24],
  shutter: [0x2d4538, 0x3a3f4c, 0x4a2c2c],
}

function pick<T>(arr: T[], rnd: () => number): T {
  return arr[Math.floor(rnd() * arr.length)]
}

function addWindow(g: THREE.Group, ctx: BuildCtx, x: number, y: number, z: number, faceDir: 'z+' | 'x+' | 'x-', rnd: () => number, w = 0.3, h = 0.4, shutters = true): void {
  const rotY = faceDir === 'z+' ? 0 : faceDir === 'x+' ? Math.PI / 2 : -Math.PI / 2
  const wg = new THREE.Group()
  wg.position.set(x, y, z)
  wg.rotation.y = rotY
  const frame = box(w + 0.1, h + 0.1, 0.04, mat(PAL.trim), 0, -h / 2 - 0.05, 0)
  const pane = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.05), ctx.windowMat)
  pane.position.set(0, -h / 2, 0.02)
  wg.add(frame, pane)
  const bar = box(0.02, h, 0.06, mat(PAL.trim), 0, -h, 0.03)
  bar.position.y = -h / 2
  wg.add(bar)
  if (shutters) {
    const sc = mat(pick(PAL.shutter, rnd))
    wg.add(box(0.1, h + 0.1, 0.03, sc, -(w / 2 + 0.12), -h - 0.05, 0.0), box(0.1, h + 0.1, 0.03, sc, w / 2 + 0.12, -h - 0.05, 0.0))
  }
  g.add(wg)
}

function addDoor(g: THREE.Group, x: number, z: number, rnd: () => number, w = 0.42, h = 0.78): void {
  g.add(box(w + 0.14, h + 0.1, 0.05, mat(PAL.trim), x, 0, z))
  g.add(box(w, h, 0.06, mat(0x0c0907), x, 0, z + 0.015)) // the dark doorway behind the leaf
  // The leaf hangs from a hinge on its left edge and swings outward when opened.
  const pivot = new THREE.Group()
  pivot.position.set(x - w / 2, 0, z + 0.05)
  pivot.userData.keep = true
  pivot.add(box(w, h, 0.05, mat(pick(PAL.door, rnd)), w / 2, 0, 0))
  pivot.add(box(0.05, 0.05, 0.08, mat(0xb08d3a, { metal: 0.6 }), w * 0.8, h * 0.45, 0.02))
  g.add(pivot)
  if (!g.userData.door) g.userData.door = { x, z, pivot }
}

function chimney(g: THREE.Group, ctx: BuildCtx, x: number, y: number, z: number, h: number): void {
  g.add(wall(ctx, 'brick', 0x6b3b30, 0.28, h, 0.28, x, y, z))
  g.add(box(0.36, 0.06, 0.36, mat(0x4a4a48), x, y + h, z))
}

function lantern(g: THREE.Group, ctx: BuildCtx, x: number, y: number, z: number): void {
  g.add(box(0.03, 0.03, 0.12, mat(0x1a1a1a), x, y, z - 0.06))
  const l = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, 0.1), ctx.windowMat)
  l.position.set(x, y - 0.1, z + 0.02)
  g.add(l)
}

// Weathered headstones for the churchyard.
function headstones(g: THREE.Group, rnd: () => number, x0: number, z0: number, cols: number, rows: number): void {
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (rnd() < 0.2) continue
      const s = box(0.2, 0.28 + rnd() * 0.14, 0.05, mat(0x6d6d68), x0 + c * 0.42 + (rnd() - 0.5) * 0.08, 0, z0 + r * 0.5)
      s.rotation.z = (rnd() - 0.5) * 0.25
      s.rotation.y = (rnd() - 0.5) * 0.3
      g.add(s)
    }
  }
}

function fence(g: THREE.Group, x0: number, x1: number, z: number, color = 0xb9b5a6): void {
  const n = Math.max(2, Math.round((x1 - x0) / 0.28))
  g.add(box(x1 - x0, 0.04, 0.03, mat(color), (x0 + x1) / 2, 0.22, z))
  g.add(box(x1 - x0, 0.04, 0.03, mat(color), (x0 + x1) / 2, 0.1, z))
  for (let i = 0; i <= n; i++) g.add(box(0.05, 0.3, 0.04, mat(color), x0 + ((x1 - x0) * i) / n, 0, z))
}

function bareTree(rnd: () => number, scale = 1): THREE.Group {
  const t = new THREE.Group()
  const bark = mat(0x2d251e)
  const h = (0.9 + rnd() * 0.5) * scale
  t.add(cyl(0.06 * scale, 0.13 * scale, h, bark, 0, 0, 0, 5))
  for (let i = 0; i < 5; i++) {
    const limb = cyl(0.015, 0.045 * scale, 0.55 * scale, bark, 0, 0, 0, 4)
    limb.position.set(0, h * (0.6 + rnd() * 0.35), 0)
    limb.rotation.z = 0.7 + rnd() * 0.6
    limb.rotation.y = (i / 5) * 6.28 + rnd()
    limb.geometry.translate(0, 0.27 * scale, 0)
    t.add(limb)
  }
  return t
}

function bench(x: number, z: number, rot: number): THREE.Group {
  const b = new THREE.Group()
  const wood = mat(0x4a3a2c)
  const iron = mat(0x1d1d1d, { metal: 0.5 })
  b.add(box(0.7, 0.04, 0.2, wood, 0, 0.22, 0), box(0.7, 0.2, 0.03, wood, 0, 0.28, -0.1))
  b.add(box(0.04, 0.22, 0.2, iron, -0.3, 0, 0), box(0.04, 0.22, 0.2, iron, 0.3, 0, 0))
  b.position.set(x, 0, z)
  b.rotation.y = rot
  return b
}

function gasPost(ctx: BuildCtx, x: number, z: number): THREE.Group {
  const p = new THREE.Group()
  const iron = mat(0x1d201f, { metal: 0.6, rough: 0.5 })
  p.add(cyl(0.05, 0.08, 0.14, iron, 0, 0, 0, 6), cyl(0.025, 0.04, 0.9, iron, 0, 0.14, 0, 6))
  p.add(box(0.14, 0.03, 0.14, iron, 0, 1.03, 0))
  const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 0.12), ctx.windowMat)
  lamp.position.y = 1.14
  p.add(lamp, cone(0.12, 0.1, iron, 0, 1.22, 0, 4))
  p.position.set(x, 0, z)
  return p
}

// ---------------------------------------------------------------------------------

export function buildBuilding(b: Building, ctx: BuildCtx): BuildingView {
  const rnd = mulberry(hashString(b.id))
  const W = b.size.x
  const D = b.size.y
  const g = new THREE.Group()
  g.position.set(b.position.x + W / 2, groundHeight(b.position.x + W / 2, b.position.y + D / 2), b.position.y + D / 2)
  let top = 2.4
  let tick: BuildingView['tick']

  const bw = W - 0.8
  const bd = D - 0.8
  const longX = bw >= bd
  const frontZ = bd / 2
  const slate = pick(PAL.slate, rnd)
  const shingle = pick(PAL.shingle, rnd)
  const clap = pick(PAL.clap, rnd)

  const doorPool = (z: number, size = 1.8): void => {
    const p = groundGlow(0xffc060, size, ctx.poolMat)
    p.position.set(0, 0.05, z + size * 0.3)
    g.add(p)
  }

  const frontWindows = (y: number, n: number, span: number, hw = 0.3): void => {
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? 0 : -span / 2 + (span * i) / (n - 1)
      addWindow(g, ctx, x, y, frontZ + 0.01, 'z+', rnd, hw, 0.4)
    }
  }

  switch (b.type) {
    case BuildingType.HOME:
    case BuildingType.SHOP:
    case BuildingType.RESTAURANT: {
      const wh = 1.45
      g.add(wall(ctx, 'clapboard', clap, bw, wh, bd))
      g.add(box(bw + 0.06, 0.1, bd + 0.06, mat(0x55524a), 0, 0, 0)) // stone foundation
      const rise = 1.0
      const roof = gambrelRoof(longX ? bd : bw, longX ? bw : bd, rise, 0.22, roofMat(ctx, shingle), longX)
      roof.position.y = wh
      g.add(roof)
      // gable-end trim
      g.add(chimney_at(g, ctx, longX ? bw * 0.3 : 0, wh + 0.3, longX ? 0 : bd * 0.3, 0.9))
      const doorX = b.type === BuildingType.HOME ? 0 : -0.3
      addDoor(g, doorX, frontZ + 0.01, rnd)
      lantern(g, ctx, doorX + 0.38, 0.95, frontZ + 0.05)
      frontWindows(1.05, bw > 3.5 ? 3 : 2, bw * 0.62)
      if (b.type === BuildingType.SHOP || b.type === BuildingType.RESTAURANT) {
        // striped awning
        const awn = new THREE.Group()
        const cols = b.type === BuildingType.SHOP ? [0x3f5a46, 0xcfc8b0] : [0x7a2e2e, 0xcfc8b0]
        for (let i = 0; i < 6; i++) {
          const s = box(0.3, 0.03, 0.5, mat(cols[i % 2]), -0.75 + i * 0.3, 0, 0)
          s.rotation.x = 0.35
          awn.add(s)
        }
        awn.position.set(-0.3 + (b.type === BuildingType.SHOP ? 0.6 : 0.6) * 0, 0.95, frontZ + 0.28)
        awn.position.x = -0.3
        g.add(awn)
        g.add(box(0.5, 0.3, 0.04, mat(0x1d2a22), 0.9, 0.7, frontZ + 0.06)) // sign board
      } else {
        // dormer on the gambrel
        const dz = longX ? frontZ - 0.35 : 0
        g.add(box(0.5, 0.45, 0.4, mat(clap), 0, wh + 0.25, dz))
        const dr = gableRoof(0.4, 0.5, 0.25, 0.06, roofMat(ctx, shingle), false)
        dr.position.set(0, wh + 0.7, dz)
        g.add(dr)
        addWindow(g, ctx, 0, wh + 0.55, dz + 0.21, 'z+', rnd, 0.22, 0.28, false)
      }
      fence(g, -W / 2 + 0.2, -0.45, D / 2 - 0.12)
      fence(g, 0.45, W / 2 - 0.2, D / 2 - 0.12)
      doorPool(frontZ)
      top = wh + rise + 0.5
      break
    }

    case BuildingType.TAVERN: {
      const wh = 1.9
      g.add(wall(ctx, 'clapboard', 0x6f5a45, bw, wh, bd))
      g.add(box(bw + 0.06, 0.12, bd + 0.06, mat(0x55524a), 0, 0, 0))
      const roof = gambrelRoof(longX ? bd : bw, longX ? bw : bd, 1.1, 0.25, roofMat(ctx, slate), longX)
      roof.position.y = wh
      g.add(roof)
      chimney(g, ctx, bw * 0.28, wh + 0.2, 0, 1.0)
      addDoor(g, 0, frontZ + 0.01, rnd, 0.5, 0.85)
      frontWindows(1.0, 2, bw * 0.72, 0.34)
      frontWindows(1.62, 3, bw * 0.7, 0.28)
      // hanging sign
      g.add(box(0.04, 0.04, 0.5, mat(0x1d1d1d), 0.9, 1.35, frontZ + 0.26))
      const sign = box(0.46, 0.32, 0.03, mat(0x5a2f22), 0.9, 1.0, frontZ + 0.5)
      g.add(sign)
      g.add(box(0.2, 0.12, 0.035, mat(0xb08d3a), 0.9, 1.1, frontZ + 0.52))
      // barrels
      for (let i = 0; i < 3; i++) g.add(cyl(0.14, 0.14, 0.3, mat(0x5a432b), -bw / 2 + 0.2 + i * 0.3, 0, frontZ + 0.35, 8))
      lantern(g, ctx, -0.45, 0.95, frontZ + 0.05)
      lantern(g, ctx, 0.45, 0.95, frontZ + 0.05)
      doorPool(frontZ, 2.4)
      top = wh + 1.6
      break
    }

    case BuildingType.MANOR: {
      const wh = 2.1
      g.add(wall(ctx, 'brick', pick(PAL.brick, rnd), bw, wh, bd))
      g.add(wall(ctx, 'stone', 0x77746c, bw + 0.08, 0.28, bd + 0.08))
      const roof = hipRoof(bw, bd, 1.0, 0.25, roofMat(ctx, slate))
      roof.position.y = wh
      g.add(roof)
      chimney(g, ctx, -bw * 0.28, wh + 0.1, 0, 1.1)
      chimney(g, ctx, bw * 0.28, wh + 0.1, 0, 1.1)
      // cupola / widow's walk
      g.add(box(0.5, 0.35, 0.5, mat(0xc9c4b4), 0, wh + 0.95, 0))
      const cr = hipRoof(0.5, 0.5, 0.3, 0.06, mat(slate))
      cr.position.y = wh + 1.3
      g.add(cr)
      // portico
      for (const sx of [-0.4, 0.4]) g.add(cyl(0.07, 0.07, 1.4, mat(0xdcd8cc), sx, 0.3, frontZ + 0.35, 8))
      const pr = gableRoof(1.0, 0.6, 0.3, 0.06, mat(0xc9c4b4), false)
      pr.position.set(0, 1.7, frontZ + 0.35)
      g.add(pr)
      addDoor(g, 0, frontZ + 0.01, rnd, 0.5, 0.95)
      frontWindows(0.9, 2, bw * 0.78, 0.3)
      frontWindows(1.62, 4, bw * 0.78, 0.3)
      for (const sx of [-1, 1]) fence(g, sx * 0.5 + (sx > 0 ? 0 : -W / 2 + 0.35), sx > 0 ? W / 2 - 0.35 : -0.5, D / 2 - 0.1, 0x1d1d1d)
      doorPool(frontZ, 2.6)
      top = wh + 1.9
      break
    }

    case BuildingType.FARM: {
      const bh = 1.55
      const barnW = bw * 0.62
      const barnD = bd * 0.6
      const bx = -bw * 0.18
      const bz = -bd * 0.18
      g.add(wall(ctx, 'clapboard', 0x6e332a, barnW, bh, barnD, bx, 0, bz))
      const roof = gambrelRoof(barnW, barnD, 1.1, 0.18, roofMat(ctx, 0x55565a), false)
      roof.position.set(bx, bh, bz)
      g.add(roof)
      // double doors with white X bracing
      const df = bz + barnD / 2 + 0.01
      g.add(box(0.8, 1.05, 0.05, mat(0x5b2a22), bx, 0, df))
      for (const r of [0.6, -0.6]) {
        const x1 = box(0.04, 1.25, 0.03, mat(0xd8d4c4), bx, 0, df + 0.03)
        x1.rotation.z = r
        x1.position.y = 0.52
        g.add(x1)
      }
      // silo
      g.add(cyl(0.34, 0.36, 2.0, mat(0x8d8a80), bx + barnW / 2 + 0.4, 0, bz, 10))
      g.add(cone(0.38, 0.35, mat(0x3a3a3c), bx + barnW / 2 + 0.4, 2.0, bz, 10))
      // hay + crop furrows
      for (let i = 0; i < 2; i++) g.add(sphere(0.2, mat(0x9a8a45), -bw / 2 + 0.3 + i * 0.45, 0.15, bd * 0.3 - 0.2, 0))
      const fz0 = bd * 0.05
      for (let r = 0; r < 4; r++) {
        const f = box(bw * 0.5, 0.1, 0.1, mat(r % 2 ? 0x4a5130 : 0x3b4527), bw * 0.2, 0, fz0 + r * 0.26 + 0.3)
        g.add(f)
      }
      fence(g, -W / 2 + 0.15, W / 2 - 0.15, D / 2 - 0.1, 0x7a6d58)
      top = bh + 1.5
      break
    }

    case BuildingType.MARKET: {
      g.add(box(W - 0.3, 0.06, D - 0.3, mat(0x57544e), 0, 0, 0))
      const cols: [number, number][] = [[0x6b2f2f, 0xcfc8b0], [0x2f4a3b, 0xcfc8b0], [0x3a4157, 0xcfc8b0], [0x6b5a2f, 0xcfc8b0]]
      const nx = Math.max(2, Math.floor((W - 0.6) / 1.8))
      const nz = D >= 5 ? 2 : 1
      let k = 0
      for (let ix = 0; ix < nx; ix++) {
        for (let iz = 0; iz < nz; iz++) {
          const sx = -((nx - 1) * 1.8) / 2 + ix * 1.8
          const sz = nz === 1 ? 0 : -D * 0.2 + iz * D * 0.4
          const c = cols[k++ % cols.length]
          for (const [px, pz] of [[-0.7, -0.4], [0.7, -0.4], [-0.7, 0.4], [0.7, 0.4]]) g.add(cyl(0.03, 0.03, 1.2, mat(0x3a2e24), sx + px, 0.06, sz + pz, 5))
          for (let s = 0; s < 6; s++) {
            const slat = box(0.25, 0.03, 1.0, mat(c[s % 2]), sx - 0.75 + s * 0.3 + 0.15, 0, sz)
            slat.position.y = 1.3
            slat.rotation.x = 0.0
            g.add(slat)
          }
          g.add(box(1.0, 0.35, 0.5, mat(0x5a4632), sx, 0.06, sz + 0.05)) // counter
          for (let p = 0; p < 4; p++) g.add(sphere(0.07, mat([0x8a2f26, 0x6f7a2d, 0xb0792d, 0x5a3a52][p]), sx - 0.3 + p * 0.2, 0.45, sz + 0.05, 0))
        }
      }
      top = 1.9
      break
    }

    case BuildingType.CHURCH: {
      const nave = { w: bw, d: bd * 0.78 }
      const wh = 2.25 // the meetinghouse is the tallest, widest thing in the village
      const white = 0xcfcabb
      g.add(wall(ctx, 'clapboard', white, nave.w, wh, nave.d, 0, 0, -bd * 0.11))
      g.add(box(nave.w + 0.06, 0.1, nave.d + 0.06, mat(0x55524a), 0, 0, -bd * 0.11))
      const roof = gableRoof(nave.w, nave.d, 1.35, 0.22, roofMat(ctx, slate), false)
      roof.position.set(0, wh, -bd * 0.11)
      g.add(roof)
      // bell tower at the front
      const tw = Math.min(1.5, nave.w * 0.3)
      const tz = bd / 2 - tw / 2
      g.add(wall(ctx, 'clapboard', white, tw, 3.7, tw, 0, 0, tz))
      g.add(box(tw + 0.08, 0.06, tw + 0.08, mat(0x2a2a2a), 0, 3.7, tz))
      g.add(box(tw * 0.8, 0.6, tw * 0.8, mat(0x1d1a18), 0, 3.76, tz)) // open belfry
      g.add(cone(tw * 0.62, 2.4, mat(slate), 0, 4.36, tz, 8))
      g.add(cyl(0.012, 0.012, 0.5, mat(0x1d1d1d), 0, 6.76, tz, 4))
      g.add(box(0.2, 0.02, 0.02, mat(0xb08d3a), 0, 7.1, tz), box(0.02, 0.2, 0.02, mat(0xb08d3a), 0, 7.0, tz))
      addDoor(g, 0, tz + tw / 2 + 0.01, rnd, 0.5, 0.95)
      // tall stained-glass windows along both sides
      const sideX = nave.w / 2
      for (let i = 0; i < 4; i++) {
        for (const sx of [-1, 1]) {
          const w = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.1, 0.3), ctx.glassMat)
          w.position.set(sx * (sideX + 0.01), 1.15, -bd * 0.11 - nave.d * 0.36 + i * nave.d * 0.24)
          g.add(w)
        }
      }
      const rose = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.05, 8), ctx.glassMat)
      rose.rotation.x = Math.PI / 2
      rose.position.set(0, 3.0, tz + tw / 2 + 0.03)
      g.add(rose)
      // steps and the churchyard
      g.add(box(0.9, 0.08, 0.3, mat(0x6d6a63), 0, 0, tz + tw / 2 + 0.2), box(0.8, 0.08, 0.2, mat(0x6d6a63), 0, 0.08, tz + tw / 2 + 0.15))
      headstones(g, rnd, -W / 2 + 0.45, D / 2 - 0.35, 2, 3)
      headstones(g, rnd, W / 2 - 1.1, D / 2 - 0.35, 2, 3)
      const yewt = bareTree(rnd, 0.8)
      yewt.position.set(-W / 2 + 0.3, 0, -D / 2 + 0.4)
      g.add(yewt)
      lantern(g, ctx, 0.42, 0.95, tz + tw / 2 + 0.05)
      doorPool(tz + tw / 2, 2.0)
      top = 7.4
      break
    }

    case BuildingType.PIER: {
      // A weathered boathouse on the shore, with a wooden jetty running out over the water.
      const wh = 1.2
      g.add(wall(ctx, 'clapboard', 0x6f6a5e, bw, wh, bd)) // grey, salt-bleached boards
      g.add(box(bw + 0.06, 0.08, bd + 0.06, mat(0x4a4338), 0, 0, 0)) // sill
      const roof = gableRoof(longX ? bd : bw, longX ? bw : bd, 0.65, 0.2, roofMat(ctx, 0x4d5a52), longX)
      roof.position.y = wh
      g.add(roof)
      addDoor(g, -0.3, frontZ + 0.01, rnd, 0.5, 0.85)
      addWindow(g, ctx, 0.55, 0.9, frontZ + 0.01, 'z+', rnd, 0.28, 0.3)
      lantern(g, ctx, 0.0, 0.95, frontZ + 0.05)
      doorPool(frontZ)
      // nets spread to dry on poles beside the door, and creels and a barrel
      for (const nx of [-bw / 2 + 0.2, -bw / 2 + 1.0]) g.add(cyl(0.03, 0.03, 0.9, mat(0x5a432b), nx, 0, frontZ + 0.4, 5))
      g.add(box(0.8, 0.5, 0.03, mat(0x9a8f6a), -bw / 2 + 0.6, 0.35, frontZ + 0.4))
      g.add(cyl(0.16, 0.16, 0.34, mat(0x5a432b), bw / 2 - 0.3, 0, frontZ + 0.35, 8))
      for (let i = 0; i < 3; i++) g.add(box(0.2, 0.12, 0.16, mat(0x7a5a34), bw / 2 - 0.9 + i * 0.22, 0, frontZ + 0.55))
      // the jetty: planks on piles, running out toward the water
      const side = b.waterSide ?? 's'
      const jet = new THREE.Group()
      const reach = 3.0
      const jw = 0.7
      for (let i = 0; i < 12; i++) jet.add(box(jw, 0.04, 0.2, mat(i % 2 ? 0x77684a : 0x6a5c40), 0, 0.17, i * 0.25 + 0.15))
      for (let i = 0; i < 4; i++) for (const sx of [-jw / 2, jw / 2]) jet.add(cyl(0.05, 0.05, 0.7, mat(0x3f3324), sx, -0.18, i * 0.9 + 0.2, 6))
      jet.add(box(jw, 0.03, 0.04, mat(0x3f3324), 0, 0.2, 0.0))
      const bollard = cyl(0.05, 0.06, 0.16, mat(0x2a2a2a), jw / 2 - 0.05, 0.2, reach - 0.1, 6)
      jet.add(bollard)
      // a rowboat tied alongside
      const hull = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 6), mat(0x4a5a66))
      hull.scale.set(0.8, 0.28, 1.5)
      hull.position.set(jw / 2 + 0.5, 0.05, reach * 0.55)
      jet.add(hull)
      jet.add(box(0.5, 0.04, 0.12, mat(0x7a5a34), jw / 2 + 0.5, 0.18, reach * 0.55)) // a thwart
      jet.add(cyl(0.015, 0.015, 0.9, mat(0x5a432b), jw / 2 + 0.78, 0.2, reach * 0.5, 4).rotateX(Math.PI / 2)) // an oar
      // from the edge of the boathouse, toward the water
      const rot = { s: 0, n: Math.PI, e: Math.PI / 2, w: -Math.PI / 2 }[side]
      jet.rotation.y = rot
      const edge = side === 's' || side === 'n' ? bd / 2 : bw / 2
      const lateral = side === 's' ? bw * 0.32 : side === 'n' ? -bw * 0.25 : 0
      const lx = side === 's' || side === 'n' ? lateral : (side === 'e' ? edge : -edge)
      const lz = side === 's' ? edge : side === 'n' ? -edge : 0
      jet.position.set(lx, 0, lz)
      g.add(jet)
      top = 2.2
      break
    }

    case BuildingType.CARPENTER_WORKSHOP: {
      const wh = 1.2
      const cw = bw * 0.6
      g.add(wall(ctx, 'clapboard', 0x5d4a37, cw, wh, bd * 0.7, -bw * 0.18, 0, -bd * 0.1))
      const roof = gableRoof(bd * 0.7, cw, 0.7, 0.2, roofMat(ctx, shingle), true)
      roof.position.set(-bw * 0.18, wh, -bd * 0.1)
      roof.rotation.y = Math.PI / 2
      g.add(roof)
      addDoor(g, -bw * 0.18, bd * 0.25 + 0.01, rnd)
      // log stacks, planks and a sawhorse in the yard
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3 - r; c++) g.add(cyl(0.1, 0.1, 0.9, mat(0x6b4e32), bw * 0.3 + c * 0.2 + r * 0.1, r * 0.17, bd * 0.15, 6).rotateX(Math.PI / 2))
      for (let i = 0; i < 4; i++) g.add(box(1.0, 0.04, 0.16, mat(0x8a7350), bw * 0.28, i * 0.05, -bd * 0.28))
      const horse = box(0.6, 0.05, 0.1, mat(0x4a3a2c), bw * 0.1, 0.4, bd * 0.38)
      g.add(horse, box(0.05, 0.4, 0.05, mat(0x4a3a2c), bw * 0.1 - 0.25, 0, bd * 0.38), box(0.05, 0.4, 0.05, mat(0x4a3a2c), bw * 0.1 + 0.25, 0, bd * 0.38))
      addWindow(g, ctx, -bw * 0.18 + 0.7, 0.95, bd * 0.25 + 0.01, 'z+', rnd, 0.3, 0.35)
      top = wh + 1.2
      break
    }

    case BuildingType.WORKSHOP: {
      const wh = 1.35
      g.add(wall(ctx, 'brick', pick(PAL.brick, rnd), bw, wh, bd))
      const roof = gableRoof(longX ? bd : bw, longX ? bw : bd, 0.7, 0.18, roofMat(ctx, slate), longX)
      roof.position.y = wh
      g.add(roof)
      chimney(g, ctx, bw * 0.3, wh + 0.2, -bd * 0.2, 1.1)
      addDoor(g, 0, frontZ + 0.01, rnd, 0.6, 0.85)
      frontWindows(1.0, 2, bw * 0.7)
      doorPool(frontZ)
      top = wh + 1.5
      break
    }

    case BuildingType.GUARDHOUSE: {
      const wh = 1.3
      g.add(wall(ctx, 'stone', 0x777570, bw, wh, bd * 0.7, 0, 0, bd * 0.15))
      // a slate roof over the main block (it used to be a slab sunk into the top of the wall, which
      // covered the windows and fought with them for the same pixels)
      const ghRoof = gableRoof(longX ? bd * 0.7 : bw, longX ? bw : bd * 0.7, 0.6, 0.16, roofMat(ctx, slate), longX)
      ghRoof.position.set(0, wh, bd * 0.15)
      g.add(ghRoof)
      // tower
      const tw = Math.min(1.2, bw * 0.4)
      g.add(wall(ctx, 'stone', 0x6d6b66, tw, 3.0, tw, -bw / 2 + tw / 2 + 0.2, 0, -bd * 0.25))
      const tx = -bw / 2 + tw / 2 + 0.2
      const tz = -bd * 0.25
      g.add(box(tw + 0.2, 0.12, tw + 0.2, mat(0x55534e), tx, 3.0, tz))
      for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]]) g.add(box(0.2, 0.2, 0.2, mat(0x55534e), tx + dx * (tw / 2 + 0.02), 3.12, tz + dz * (tw / 2 + 0.02)))
      g.add(cyl(0.015, 0.015, 1.0, mat(0x222222), tx, 3.12, tz, 4))
      const flag = box(0.4, 0.22, 0.02, mat(0x5a1f1f), tx + 0.2, 3.85, tz)
      g.add(flag)
      const slit = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.35, 0.05), ctx.windowMat)
      slit.position.set(tx, 2.2, tz + tw / 2 + 0.01)
      g.add(slit)
      addDoor(g, 0.3, bd * 0.5 + 0.01, rnd, 0.5, 0.85)
      // the window sits clear of the door: it used to be centred on the same spot as the door frame, so the
      // two coplanar frames fought for the same pixels
      addWindow(g, ctx, -0.85, 0.95, bd * 0.5 + 0.01, 'z+', rnd, 0.3, 0.4)
      // blue police-style lamp
      const bl = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), new THREE.MeshStandardMaterial({ color: 0x223a66, emissive: 0x3a6cd0, emissiveIntensity: 0.6 }))
      bl.position.set(0.85, 1.05, bd * 0.5 + 0.12)
      g.add(bl, cyl(0.02, 0.02, 0.5, mat(0x1d1d1d), 0.85, 0.65, bd * 0.5 + 0.12, 4))
      doorPool(bd * 0.5)
      top = 4.3
      break
    }

    case BuildingType.APOTHECARY: {
      const wh = 1.45
      g.add(wall(ctx, 'clapboard', 0x4d5f55, bw, wh, bd))
      g.add(box(bw + 0.06, 0.1, bd + 0.06, mat(0x55524a), 0, 0, 0))
      const roof = gambrelRoof(longX ? bd : bw, longX ? bw : bd, 0.95, 0.22, roofMat(ctx, 0x3f5249), longX)
      roof.position.y = wh
      g.add(roof)
      chimney(g, ctx, bw * 0.3, wh + 0.3, 0, 0.8)
      addDoor(g, 0.45, frontZ + 0.01, rnd)
      // the dispensary's bay window with glowing green jars
      g.add(box(1.0, 0.55, 0.3, mat(0xc9c4b4), -0.45, 0.45, frontZ + 0.14))
      const jars = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.34, 0.05), ctx.greenMat)
      jars.position.set(-0.45, 0.72, frontZ + 0.3)
      g.add(jars)
      addWindow(g, ctx, 0, 1.2, frontZ + 0.01, 'z+', rnd, 0.3, 0.36)
      // hanging sign: the doctor's brass plate and a mortar and pestle
      g.add(box(0.04, 0.04, 0.45, mat(0x1d1d1d), 1.0, 1.2, frontZ + 0.22))
      g.add(cyl(0.1, 0.07, 0.12, mat(0xb08d3a, { metal: 0.6 }), 1.0, 0.8, frontZ + 0.45, 6))
      for (let i = 0; i < 3; i++) g.add(box(0.22, 0.14, 0.14, mat(0x3a2d22), -bw / 2 + 0.2 + i * 0.28, 0, frontZ + 0.28)) // herb planters
      doorPool(frontZ)
      top = wh + 1.4
      break
    }

    case BuildingType.TOWN_SQUARE: {
      g.add(box(W - 0.2, 0.06, D - 0.2, mat(0x5e5c58), 0, 0, 0))
      g.add(box(W - 0.9, 0.03, D - 0.9, mat(0x6c6a65), 0, 0.06, 0))
      // soldier's monument: stepped base, shaft, urn
      g.add(box(1.5, 0.15, 1.5, mat(0x77746c), 0, 0.09, 0), box(1.1, 0.15, 1.1, mat(0x7d7a72), 0, 0.24, 0), box(0.7, 0.55, 0.7, mat(0x8a877e), 0, 0.39, 0))
      g.add(cyl(0.14, 0.2, 1.7, mat(0x93908a), 0, 0.94, 0, 4))
      g.add(sphere(0.16, mat(0x93908a), 0, 2.78, 0, 1))
      for (const [x, z, r] of [[0, -1.5, 0], [0, 1.5, Math.PI], [-1.7, 0, Math.PI / 2], [1.7, 0, -Math.PI / 2]] as [number, number, number][]) g.add(bench(x, z, r))
      for (const [x, z] of [[-W / 2 + 0.5, -D / 2 + 0.5], [W / 2 - 0.5, -D / 2 + 0.5], [-W / 2 + 0.5, D / 2 - 0.5], [W / 2 - 0.5, D / 2 - 0.5]]) g.add(gasPost(ctx, x, z))
      top = 3.2
      break
    }

    case BuildingType.PARK: {
      g.add(box(W - 0.2, 0.04, D - 0.2, mat(0x4a5a38), 0, 0, 0))
      // gravel crossing paths
      g.add(box(W - 0.6, 0.02, 0.45, mat(0x6e675a), 0, 0.04, 0), box(0.45, 0.02, D - 0.6, mat(0x6e675a), 0, 0.04, 0))
      // bandstand
      g.add(cyl(0.7, 0.7, 0.12, mat(0x77746c), 0, 0.04, 0, 8))
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2
        g.add(cyl(0.03, 0.03, 1.2, mat(0xd8d4c4), Math.cos(a) * 0.6, 0.16, Math.sin(a) * 0.6, 5))
      }
      g.add(cone(0.9, 0.5, mat(0x2e4a3c), 0, 1.34, 0, 6))
      for (let i = 0; i < 4; i++) {
        const t = bareTree(rnd, 1)
        t.position.set(((i % 2) * 2 - 1) * (W / 2 - 0.7), 0, (i < 2 ? -1 : 1) * (D / 2 - 0.7))
        t.rotation.y = rnd() * 6
        g.add(t)
      }
      g.add(bench(-1.2, 0.7, 0), bench(1.2, -0.7, Math.PI))
      top = 2.0
      break
    }

    case BuildingType.CULT_SHRINE:
    default: {
      // A ring of leaning standing stones around an altar that should not be there.
      g.add(cyl(W / 2 - 0.3, W / 2 - 0.2, 0.06, mat(0x23242a), 0, 0, 0, 14))
      const stones = 7
      for (let i = 0; i < stones; i++) {
        const a = (i / stones) * Math.PI * 2 + rnd() * 0.2
        const r = Math.min(W, D) / 2 - 0.55
        const h = 1.3 + rnd() * 0.9
        const s = box(0.38 + rnd() * 0.2, h, 0.22 + rnd() * 0.12, mat(0x2b2c33), Math.cos(a) * r, 0, Math.sin(a) * r)
        s.rotation.y = -a
        s.rotation.z = (rnd() - 0.5) * 0.22
        g.add(s)
      }
      g.add(box(0.9, 0.5, 0.6, mat(0x1f2025), 0, 0, 0), box(1.1, 0.1, 0.8, mat(0x2b2c33), 0, 0.5, 0))
      // Elder sign glyph painted in sickly light on the ground
      const c = document.createElement('canvas')
      c.width = c.height = 256
      const x = c.getContext('2d')!
      x.strokeStyle = '#9dffb5'
      x.lineWidth = 6
      x.shadowColor = '#7dff9a'
      x.shadowBlur = 14
      x.beginPath()
      x.arc(128, 128, 112, 0, Math.PI * 2)
      x.stroke()
      x.beginPath()
      x.arc(128, 128, 96, 0, Math.PI * 2)
      x.lineWidth = 2
      x.stroke()
      x.lineWidth = 5
      x.beginPath()
      for (let i = 0; i < 5; i++) {
        const a = -Math.PI / 2 + (i * 4 * Math.PI) / 5
        if (i === 0) x.moveTo(128 + Math.cos(a) * 90, 128 + Math.sin(a) * 90)
        else x.lineTo(128 + Math.cos(a) * 90, 128 + Math.sin(a) * 90)
      }
      x.closePath()
      x.stroke()
      x.beginPath()
      x.ellipse(128, 128, 30, 15, 0, 0, Math.PI * 2)
      x.stroke()
      x.beginPath()
      x.arc(128, 128, 8, 0, Math.PI * 2)
      x.fillStyle = '#9dffb5'
      x.fill()
      const tex = new THREE.CanvasTexture(c)
      tex.colorSpace = THREE.SRGBColorSpace
      const sigil = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(W, D) - 0.6, Math.min(W, D) - 0.6), new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.8 }))
      sigil.rotation.x = -Math.PI / 2
      sigil.position.y = 0.075
      sigil.userData.keep = true
      g.add(sigil)
      // writhing tentacles rising behind the altar
      const tentMat = new THREE.MeshStandardMaterial({ color: 0x24402f, roughness: 0.5, flatShading: true, emissive: 0x0d2a1a })
      const tents: THREE.Mesh[] = []
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + 0.6
        const pts = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.15, 0.5, 0.1), new THREE.Vector3(-0.1, 1.0, 0.2), new THREE.Vector3(0.2, 1.5 + rnd() * 0.5, -0.1)]
        const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 10, 0.09, 5), tentMat)
        tube.scale.set(1.5, 1.7, 1.5)
        tube.position.set(Math.cos(a) * 0.35, 0.3, Math.sin(a) * 0.35)
        tube.castShadow = true
        tube.userData.keep = true
        g.add(tube)
        tents.push(tube)
      }
      // floating shards
      const shardMat = new THREE.MeshBasicMaterial({ color: 0x9dffb5 })
      const shards = Array.from({ length: 5 }, () => {
        const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), shardMat)
        m.userData.keep = true
        g.add(m)
        return m
      })
      const pool = groundGlow(0x59ff9a, Math.min(W, D) + 1.5)
      ;(pool.material as THREE.MeshBasicMaterial).opacity = 0.35
      pool.userData.keep = true
      g.add(pool)
      tick = (t) => {
        const seed = b.position.x * 3.1
        tents.forEach((m, i) => {
          m.rotation.y = Math.sin(t * 0.9 + i + seed) * 0.35
          m.scale.y = 1 + Math.sin(t * 1.3 + i * 2) * 0.07
        })
        shards.forEach((m, i) => {
          const a = t * 0.6 + (i / shards.length) * Math.PI * 2
          m.position.set(Math.cos(a) * 0.9, 1.4 + Math.sin(t * 1.5 + i) * 0.15, Math.sin(a) * 0.9)
          m.rotation.set(t + i, t * 1.3, 0)
        })
        sigil.material.opacity = 0.55 + Math.sin(t * 1.7) * 0.25
        ;(pool.material as THREE.MeshBasicMaterial).opacity = 0.25 + Math.sin(t * 1.7) * 0.1
      }
      top = 2.4
      break
    }
  }

  mergeStatic(g)
  const d = g.userData.door as { x: number; z: number; pivot?: THREE.Object3D } | undefined
  const door = { x: g.position.x + (d?.x ?? 0), z: g.position.z + (d?.z ?? frontZ), pivot: d?.pivot, open: 0 }
  return { group: g, top, openAir: isOpenAir(b.type), tick, door }
}

// A building is dozens of tiny boxes; draw them as a handful of meshes, one per
// material. Anything that animates is flagged `keep` and left alone.
function mergeStatic(root: THREE.Group): void {
  root.updateMatrixWorld(true)
  const inverse = new THREE.Matrix4().copy(root.matrixWorld).invert()
  const buckets = new Map<string, { material: THREE.Material; cast: boolean; recv: boolean; geos: THREE.BufferGeometry[] }>()
  const consumed: THREE.Mesh[] = []
  root.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh || m.userData.keep || Array.isArray(m.material)) return
    let keep = false
    for (let p: THREE.Object3D | null = m; p && p !== root; p = p.parent) if (p.userData.keep) keep = true
    if (keep) return
    const mt = m.material as THREE.Material
    const key = `${mt.uuid}|${m.castShadow}|${m.receiveShadow}`
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name)
    if (!g.getAttribute('normal')) g.computeVertexNormals()
    if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2))
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, m.matrixWorld))
    let b = buckets.get(key)
    if (!b) buckets.set(key, (b = { material: mt, cast: m.castShadow, recv: m.receiveShadow, geos: [] }))
    b.geos.push(g)
    consumed.push(m)
  })
  for (const m of consumed) {
    m.removeFromParent()
    m.geometry.dispose()
  }
  for (const b of buckets.values()) {
    const merged = mergeGeometries(b.geos)
    if (!merged) continue
    const mesh = new THREE.Mesh(merged, b.material)
    mesh.castShadow = b.cast
    mesh.receiveShadow = b.recv
    root.add(mesh)
  }
}

function chimney_at(g: THREE.Group, ctx: BuildCtx, x: number, y: number, z: number, h: number): THREE.Object3D {
  const c = new THREE.Group()
  c.add(wall(ctx, 'brick', 0x6b3b30, 0.26, h, 0.26))
  c.add(box(0.34, 0.05, 0.34, mat(tint(0x4a4a48, 1)), 0, h, 0))
  c.position.set(x, y, z)
  void g
  return c
}
