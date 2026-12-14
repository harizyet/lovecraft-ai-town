import * as THREE from 'three'
import { Structure } from '@/types'
import { box, cyl, cone, sphere, mat, hipRoof, groundHeight } from './util'
import type { BuildCtx } from './Buildings'

// The village's monuments and water, built from the same plain shapes as its houses.

export interface StructureView {
  group: THREE.Group
  tick?: (t: number, minuteOfDay: number) => void
}

const STONE = 0x8b877c
const DARK_STONE = 0x62605a
const BRONZE = 0x4c6256
const WOOD = 0x6a4a30
const PAINT = 0xcfc9b6
const IRON = 0x23262a
const SLATE = 0x3a3d45

function water(): THREE.MeshStandardMaterial {
  return mat(0x2f5960, { rough: 0.15, metal: 0.35 })
}

// a round basin with a raised stone lip
function basin(g: THREE.Group, r: number, h: number, seg = 10): void {
  g.add(cyl(r, r * 1.05, h, mat(STONE), 0, 0, 0, seg))
  g.add(cyl(r - 0.18, r - 0.18, 0.04, water(), 0, h, 0, seg))
  const lip = new THREE.Mesh(new THREE.TorusGeometry(r - 0.1, 0.09, 5, seg), mat(DARK_STONE))
  lip.rotation.x = Math.PI / 2
  lip.position.y = h + 0.04
  lip.castShadow = true
  g.add(lip)
}

function clockTower(g: THREE.Group, ctx: BuildCtx): StructureView['tick'] {
  g.add(box(1.8, 0.35, 1.8, mat(DARK_STONE), 0, 0, 0))
  g.add(box(1.2, 2.6, 1.2, mat(0x7d4a3c), 0, 0.35, 0))
  g.add(box(1.4, 0.14, 1.4, mat(PAINT), 0, 2.95, 0))
  g.add(box(1.3, 0.95, 1.3, mat(PAINT), 0, 3.09, 0))
  g.add(box(1.5, 0.12, 1.5, mat(DARK_STONE), 0, 4.04, 0))
  const roof = hipRoof(1.3, 1.3, 1.1, 0.12, mat(SLATE))
  roof.position.y += 4.16
  g.add(roof)
  g.add(cyl(0.02, 0.02, 0.45, mat(IRON), 0, 5.2, 0, 5), sphere(0.08, mat(0xb8943a, { metal: 0.7, rough: 0.35 }), 0, 5.68, 0))
  g.add(box(0.36, 0.6, 0.06, mat(WOOD), 0, 0.35, 0.62))

  // a lit face on each side, with hands that keep the village's time
  const hands: { hour: THREE.Object3D; minute: THREE.Object3D }[] = []
  for (let side = 0; side < 4; side++) {
    const face = new THREE.Group()
    face.rotation.y = (side * Math.PI) / 2
    const dial = new THREE.Mesh(new THREE.CircleGeometry(0.42, 16), ctx.windowMat)
    dial.position.set(0, 3.57, 0.66)
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.43, 0.04, 5, 16), mat(IRON))
    rim.position.copy(dial.position)
    face.add(dial, rim)
    const hand = (length: number, width: number): THREE.Object3D => {
      const pivot = new THREE.Group()
      pivot.position.set(0, 3.57, 0.69)
      pivot.add(box(width, length, 0.02, mat(IRON), 0, 0, 0))
      face.add(pivot)
      return pivot
    }
    hands.push({ hour: hand(0.22, 0.06), minute: hand(0.34, 0.035) })
    g.add(face)
  }
  return (_t, minute) => {
    for (const h of hands) {
      h.hour.rotation.z = -((minute % 720) / 720) * Math.PI * 2
      h.minute.rotation.z = -((minute % 60) / 60) * Math.PI * 2
    }
  }
}

function statue(g: THREE.Group, s: Structure): void {
  g.add(box(1.7, 0.2, 1.7, mat(DARK_STONE), 0, 0, 0))
  g.add(box(1.2, 0.2, 1.2, mat(STONE), 0, 0.2, 0))
  g.add(box(0.75, 0.85, 0.75, mat(STONE), 0, 0.4, 0))
  g.add(box(0.9, 0.1, 0.9, mat(DARK_STONE), 0, 1.25, 0))
  const bronze = mat(BRONZE, { metal: 0.55, rough: 0.5 })
  const angel = s.name.includes('Angel')
  if (angel) {
    const stone = mat(PAINT)
    g.add(cone(0.3, 0.9, stone, 0, 1.35, 0, 8), sphere(0.14, stone, 0, 2.3, 0.08))
    for (const side of [-1, 1]) {
      const wing = box(0.5, 0.75, 0.06, stone, side * 0.3, 1.6, -0.14)
      wing.rotation.z = side * -0.35
      g.add(wing)
    }
    return
  }
  g.add(box(0.12, 0.45, 0.14, bronze, -0.1, 1.35, 0), box(0.12, 0.45, 0.14, bronze, 0.1, 1.35, 0))
  g.add(box(0.42, 0.55, 0.26, bronze, 0, 1.8, 0), sphere(0.15, bronze, 0, 2.52, 0), cyl(0.2, 0.2, 0.05, bronze, 0, 2.62, 0))
  const arm = box(0.1, 0.5, 0.1, bronze, 0.32, 2.05, 0.1) // pointing out to sea
  arm.rotation.z = -1.0
  g.add(arm, box(0.1, 0.45, 0.1, bronze, -0.27, 1.82, 0))
}

function obelisk(g: THREE.Group): void {
  g.add(box(0.95, 0.18, 0.95, mat(DARK_STONE), 0, 0, 0))
  g.add(box(0.65, 0.3, 0.65, mat(STONE), 0, 0.18, 0))
  g.add(cyl(0.16, 0.28, 1.9, mat(STONE), 0, 0.48, 0, 4))
  g.add(cone(0.16, 0.3, mat(DARK_STONE), 0, 2.38, 0, 4))
}

function fountain(g: THREE.Group): StructureView['tick'] {
  basin(g, 1.4, 0.3, 12)
  g.add(cyl(0.16, 0.24, 0.8, mat(STONE), 0, 0.3, 0))
  g.add(cyl(0.55, 0.2, 0.18, mat(STONE), 0, 1.1, 0, 10))
  g.add(cyl(0.46, 0.46, 0.03, water(), 0, 1.28, 0, 10))
  g.add(cyl(0.08, 0.1, 0.35, mat(STONE), 0, 1.3, 0), sphere(0.11, mat(DARK_STONE), 0, 1.72, 0))
  // drops thrown from the top and falling into the basin
  const drop = new THREE.MeshStandardMaterial({ color: 0xbfe0ea, emissive: 0x274a55, transparent: true, opacity: 0.8 })
  const drops: THREE.Mesh[] = []
  for (let i = 0; i < 24; i++) {
    const m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.035, 0), drop)
    drops.push(m)
    g.add(m)
  }
  return (t) => {
    drops.forEach((m, i) => {
      const k = (t * 0.7 + i / drops.length) % 1
      const a = (i % 8) * (Math.PI / 4)
      const r = 0.1 + k * 0.95
      m.position.set(Math.cos(a) * r, 1.75 + k * 0.9 - k * k * 2.3, Math.sin(a) * r)
    })
  }
}

function well(g: THREE.Group): void {
  basin(g, 0.46, 0.45, 9)
  for (const side of [-1, 1]) g.add(box(0.07, 1.2, 0.07, mat(WOOD), side * 0.4, 0, 0))
  g.add(box(0.9, 0.06, 0.06, mat(WOOD), 0, 1.05, 0))
  const roof = hipRoof(0.95, 0.75, 0.4, 0.06, mat(SLATE))
  roof.position.y += 1.2
  g.add(roof, cyl(0.1, 0.08, 0.16, mat(IRON), 0.1, 0.72, 0))
}

function bandstand(g: THREE.Group, ctx: BuildCtx): void {
  g.add(cyl(1.4, 1.45, 0.35, mat(STONE), 0, 0, 0, 8))
  g.add(cyl(1.36, 1.36, 0.05, mat(WOOD), 0, 0.35, 0, 8))
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8
    g.add(box(0.08, 1.25, 0.08, mat(PAINT), Math.cos(a) * 1.22, 0.4, Math.sin(a) * 1.22))
    const b = a + Math.PI / 8
    if (i === 1) continue // the step up
    const rail = box(0.86, 0.06, 0.05, mat(PAINT), Math.cos(b) * 1.13, 0.75, Math.sin(b) * 1.13)
    rail.rotation.y = Math.PI / 2 - b
    g.add(rail)
  }
  g.add(cyl(1.42, 1.42, 0.1, mat(PAINT), 0, 1.65, 0, 8))
  g.add(cone(1.55, 0.85, mat(0x4d6a58), 0, 1.75, 0, 8))
  g.add(sphere(0.09, mat(0xb8943a, { metal: 0.7, rough: 0.35 }), 0, 2.68, 0), sphere(0.1, ctx.windowMat, 0, 1.55, 0))
}

function trough(g: THREE.Group): void {
  g.add(box(1.7, 0.42, 0.62, mat(WOOD), 0, 0, 0))
  g.add(box(1.54, 0.04, 0.46, water(), 0, 0.4, 0))
  for (const x of [-0.86, 0.86]) g.add(box(0.1, 0.55, 0.66, mat(IRON), x, 0, 0))
  g.add(box(0.1, 0.95, 0.1, mat(IRON), 0.95, 0, -0.2), box(0.28, 0.07, 0.07, mat(IRON), 0.83, 0.86, -0.2))
}

function pond(g: THREE.Group, s: Structure): StructureView['tick'] {
  const rx = s.size.x / 2 - 0.15
  const rz = s.size.y / 2 - 0.15
  const sheet = new THREE.Mesh(new THREE.CircleGeometry(1, 20), water())
  sheet.rotation.x = -Math.PI / 2
  sheet.scale.set(rx, rz, 1)
  sheet.position.y = 0.07
  sheet.receiveShadow = true
  g.add(sheet)
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2
    const stone = sphere(0.16 + ((i * 7) % 5) * 0.015, mat(i % 3 ? STONE : DARK_STONE), Math.cos(a) * rx, 0.06, Math.sin(a) * rz, 0)
    stone.scale.y = 0.65
    g.add(stone)
  }
  const pads: THREE.Mesh[] = []
  for (const [x, z] of [[-0.8, 0.3], [0.5, -0.5], [0.9, 0.4]]) {
    const pad = cyl(0.17, 0.17, 0.02, mat(0x3f5a2e), x, 0.08, z, 7)
    pads.push(pad)
    g.add(pad)
  }
  // a duck going round
  const duck = new THREE.Group()
  duck.add(sphere(0.13, mat(PAINT), 0, 0.14, 0), sphere(0.07, mat(PAINT), 0.11, 0.27, 0), box(0.07, 0.03, 0.05, mat(0xd08a2a), 0.19, 0.24, 0))
  g.add(duck)
  return (t) => {
    const a = t * 0.18
    duck.position.set(Math.cos(a) * rx * 0.55, 0, Math.sin(a) * rz * 0.55)
    duck.rotation.y = -Math.atan2(Math.cos(a) * rz, -Math.sin(a) * rx)
    pads.forEach((p, i) => { p.position.y = 0.09 + Math.sin(t * 1.3 + i * 2) * 0.008 })
  }
}

export function buildStructure(s: Structure, ctx: BuildCtx): StructureView {
  const g = new THREE.Group()
  let tick: StructureView['tick']
  switch (s.kind) {
    case 'clock_tower': tick = clockTower(g, ctx); break
    case 'statue': statue(g, s); break
    case 'obelisk': obelisk(g); break
    case 'fountain': tick = fountain(g); break
    case 'well': well(g); break
    case 'bandstand': bandstand(g, ctx); break
    case 'trough': trough(g); break
    case 'pond': tick = pond(g, s); break
  }
  const x = s.position.x + s.size.x / 2
  const z = s.position.y + s.size.y / 2
  g.position.set(x, groundHeight(x, z), z)
  return { group: g, tick }
}
