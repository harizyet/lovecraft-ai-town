import * as THREE from 'three'
import { box, mat, glowTexture, groundHeight, hashString, mulberry } from './util'

// What is left of a building the Entity has torn down: a heap of charred timber and broken stone,
// burning fiercely at first and smouldering for good after.

export interface Ruin {
  id: string
  name: string
  x: number // top-left tile
  y: number
  w: number
  h: number
  at?: number // game minute it fell
}

export interface RuinView {
  group: THREE.Group
  tick: (t: number, darkness: number, nowMin: number) => void
}

const RAGE_MIN = 240 // game minutes of open flame before it begins to die down
const SMOULDER_MIN = 720 // and when it is down to embers

export function buildRuin(r: Ruin): RuinView {
  const rnd = mulberry(hashString(r.id))
  const g = new THREE.Group()
  g.position.set(r.x + r.w / 2, groundHeight(r.x + r.w / 2, r.y + r.h / 2), r.y + r.h / 2)
  const char = [mat(0x1b1714), mat(0x2a221c), mat(0x3a3029), mat(0x4a4540), mat(0x5a544d)]
  const bw = Math.max(1, r.w - 0.8)
  const bd = Math.max(1, r.h - 0.8)

  // scorched foundation
  const scorch = new THREE.Mesh(new THREE.PlaneGeometry(bw + 0.6, bd + 0.6), new THREE.MeshBasicMaterial({ color: 0x0c0a09, transparent: true, opacity: 0.85, depthWrite: false }))
  scorch.rotation.x = -Math.PI / 2
  scorch.position.y = 0.03
  g.add(scorch)

  // rubble: tumbled blocks, heaped towards the middle
  const blocks = Math.round(10 + bw * bd * 0.9)
  for (let i = 0; i < blocks; i++) {
    const s = 0.25 + rnd() * 0.55
    const m = box(s, s * (0.4 + rnd() * 0.7), s * (0.6 + rnd() * 0.8), char[Math.floor(rnd() * char.length)])
    const heap = 1 - Math.hypot((rnd() - 0.5) * 2, (rnd() - 0.5) * 2) * 0.5
    m.position.set((rnd() - 0.5) * bw, 0.1 + heap * 0.35 * rnd(), (rnd() - 0.5) * bd)
    m.rotation.set((rnd() - 0.5) * 0.5, rnd() * Math.PI, (rnd() - 0.5) * 0.5)
    g.add(m)
  }
  // broken beams standing and fallen
  for (let i = 0; i < 4 + Math.round(bw * bd * 0.15); i++) {
    const len = 0.9 + rnd() * 1.8
    const beam = box(0.14, len, 0.14, char[Math.floor(rnd() * 3)])
    beam.position.set((rnd() - 0.5) * bw, 0.15 + rnd() * 0.3, (rnd() - 0.5) * bd)
    beam.rotation.set((rnd() - 0.5) * 1.9, rnd() * Math.PI, (rnd() - 0.5) * 1.9)
    g.add(beam)
  }
  // a stub or two of wall still standing
  for (let i = 0; i < 2; i++) {
    const wall = box(0.25, 0.7 + rnd() * 0.9, 0.9 + rnd() * 1.2, char[3 + (i % 2)])
    wall.position.set((i ? 1 : -1) * (bw / 2 - 0.2), 0, (rnd() - 0.5) * bd * 0.6)
    wall.rotation.y = rnd() * 0.3
    g.add(wall)
  }

  // fire: stacked flame cones plus a hot glow, flickering out of step
  const flames: { mesh: THREE.Mesh; base: number; phase: number; big: boolean }[] = []
  const flameMat = (c: number, o: number) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false })
  const count = Math.min(9, 3 + Math.round(bw * bd * 0.35))
  for (let i = 0; i < count; i++) {
    const h = 1.0 + rnd() * 1.6
    const px = (rnd() - 0.5) * bw * 0.8
    const pz = (rnd() - 0.5) * bd * 0.8
    const outer = new THREE.Mesh(new THREE.ConeGeometry(0.34 + rnd() * 0.25, h, 7), flameMat(0xe02800, 0.75))
    const inner = new THREE.Mesh(new THREE.ConeGeometry(0.17, h * 0.65, 6), flameMat(0xff9a1c, 0.8))
    for (const [m, big] of [[outer, true], [inner, false]] as const) {
      m.position.set(px, 0.3 + (m.geometry as THREE.ConeGeometry).parameters.height / 2, pz)
      g.add(m)
      flames.push({ mesh: m, base: m.position.y, phase: rnd() * 6.28, big })
    }
  }
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xd04a10, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.9 }))
  glow.scale.set(bw * 2.4 + 3, bw * 1.6 + 2.4, 1)
  glow.position.y = 1.1
  g.add(glow)
  const pool = new THREE.Mesh(new THREE.CircleGeometry(Math.max(bw, bd) * 1.1 + 1.2, 24), new THREE.MeshBasicMaterial({ color: 0xff6a1a, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }))
  pool.rotation.x = -Math.PI / 2
  pool.position.y = 0.06
  g.add(pool)

  // drifting smoke
  const smoke: { s: THREE.Sprite; phase: number }[] = []
  for (let i = 0; i < 6; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x2a2623, transparent: true, depthWrite: false, opacity: 0.4 }))
    s.scale.set(1.6, 1.6, 1)
    g.add(s)
    smoke.push({ s, phase: i / 6 })
  }

    return {
    group: g,
    tick: (t, darkness, nowMin) => {
      // 1 while raging, easing to a low smoulder
      const age = r.at === undefined ? SMOULDER_MIN : Math.max(0, nowMin - r.at)
      const burn = Math.max(0.18, 1 - Math.max(0, age - RAGE_MIN) / (SMOULDER_MIN - RAGE_MIN))
      for (const f of flames) {
        const flick = 0.75 + 0.25 * Math.sin(t * (f.big ? 9 : 13) + f.phase) + 0.1 * Math.sin(t * 23 + f.phase * 3)
        const k = burn * flick
        f.mesh.scale.set(0.6 + 0.4 * k, Math.max(0.05, k), 0.6 + 0.4 * k)
        f.mesh.position.y = f.base - (1 - Math.max(0.05, k)) * (f.mesh.geometry as THREE.ConeGeometry).parameters.height * 0.5
        f.mesh.rotation.y = t * 1.5 + f.phase
        f.mesh.visible = burn > 0.3 || (f.phase % 2 < 1)
      }
      ;(glow.material as THREE.SpriteMaterial).opacity = (0.35 + 0.5 * darkness) * burn * (0.85 + 0.15 * Math.sin(t * 11))
      ;(pool.material as THREE.MeshBasicMaterial).opacity = (0.15 + 0.3 * darkness) * burn
      for (const m of smoke) {
        const u = (t * 0.18 + m.phase) % 1
        m.s.position.set(Math.sin(u * 5 + m.phase * 9) * 0.5, 1.2 + u * 4.5, Math.cos(u * 4 + m.phase * 7) * 0.5)
        const sc = 1.2 + u * 3.2
        m.s.scale.set(sc, sc, 1)
        ;(m.s.material as THREE.SpriteMaterial).opacity = 0.42 * (1 - u) * Math.max(0.35, burn)
      }
    },
  }
}
