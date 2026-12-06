import * as THREE from 'three'
import { glowTexture, groundHeight } from './util'

// The look of a world event (famine, drought, plague, bitter winter, omen, plenty): drifting
// snow, dust, spores or wisps, circling crows, and a tint for the fog and the light. The ground,
// water and villagers are dressed by Terrain and Agents; this is the air.

export type WorldEventKind =
  | 'famine' | 'drought' | 'plague' | 'harsh_winter' | 'omen' | 'bountiful_harvest'
  | 'shared_dreams' | 'the_stranger' | 'the_gate' | 'the_colour' | 'wrong_mind' | 'tide_pact'

export interface EventLook {
  kind: WorldEventKind | null
  level: number // eased 0..1
  fogColor: THREE.Color
  fogMul: number
  sunTint: THREE.Color
  sunMul: number
  hemiTint: THREE.Color
}

interface Config {
  fog: number
  fogMul: number
  sun: number
  sunMul: number
  hemi: number
  crows: number
  snow?: boolean
  dust?: boolean
  glow?: { color: number; size: number; rise: number; count: number }
}

const CONFIG: Record<WorldEventKind, Config> = {
  famine: { fog: 0x8a7f6a, fogMul: 1.3, sun: 0xd8c8a0, sunMul: 0.85, hemi: 0x8a8070, crows: 12 },
  drought: { fog: 0xc9b27a, fogMul: 1.2, sun: 0xffe0a0, sunMul: 1.15, hemi: 0xd8c288, crows: 0, dust: true },
  plague: { fog: 0x6f8a58, fogMul: 1.7, sun: 0xc8e0a0, sunMul: 0.8, hemi: 0x7fa070, crows: 0, glow: { color: 0x9acb5a, size: 0.18, rise: 0.15, count: 450 } },
  harsh_winter: { fog: 0xb8c8d8, fogMul: 1.4, sun: 0xd8e4f4, sunMul: 0.85, hemi: 0xa8bce0, crows: 0, snow: true },
  omen: { fog: 0x3a2a55, fogMul: 1.2, sun: 0x9a90e0, sunMul: 0.85, hemi: 0x5a4a98, crows: 6, glow: { color: 0x6affd0, size: 0.5, rise: 0.05, count: 90 } },
  shared_dreams: { fog: 0x1f3a46, fogMul: 1.5, sun: 0x7fb0c0, sunMul: 0.75, hemi: 0x40607a, crows: 0, glow: { color: 0x66ffcc, size: 0.3, rise: 0.08, count: 160 } },
  the_stranger: { fog: 0x2a2226, fogMul: 1.2, sun: 0xc0a890, sunMul: 0.8, hemi: 0x6a5a58, crows: 3 },
  the_gate: { fog: 0x2b2060, fogMul: 1.3, sun: 0xb0a0ff, sunMul: 0.85, hemi: 0x6050c0, crows: 0, glow: { color: 0xaa88ff, size: 0.35, rise: 0.02, count: 220 } },
  the_colour: { fog: 0x5a2a66, fogMul: 1.5, sun: 0xffa0e8, sunMul: 0.8, hemi: 0x9a50a0, crows: 0, glow: { color: 0xff4fd0, size: 0.22, rise: 0.3, count: 300 } },
  wrong_mind: { fog: 0x8a8a8a, fogMul: 1.1, sun: 0xe0e0f0, sunMul: 0.9, hemi: 0x909098, crows: 0 },
  tide_pact: { fog: 0x3a6a60, fogMul: 1.5, sun: 0x90d8c0, sunMul: 0.85, hemi: 0x4a8878, crows: 0, glow: { color: 0x7affc8, size: 0.2, rise: 0.12, count: 200 } },
  bountiful_harvest: { fog: 0xe8d9a8, fogMul: 0.85, sun: 0xffd890, sunMul: 1.15, hemi: 0xf0d8a0, crows: 0, glow: { color: 0xffd05a, size: 0.14, rise: 0.4, count: 380 } },
}

const WHITE = new THREE.Color(0xffffff)

class Field {
  readonly points: THREE.Points
  readonly pos: Float32Array
  readonly vel: Float32Array
  constructor(readonly n: number, size: number, color: number, additive: boolean) {
    this.pos = new Float32Array(n * 3)
    this.vel = new Float32Array(n * 3)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3))
    this.points = new THREE.Points(
      g,
      new THREE.PointsMaterial({ size, color, map: glowTexture(), transparent: true, opacity: 0, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, sizeAttenuation: true })
    )
    this.points.frustumCulled = false
    this.points.visible = false
    for (let i = 0; i < n; i++) {
      this.vel[i * 3] = (Math.random() - 0.5) * 0.5
      this.vel[i * 3 + 1] = Math.random()
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * 0.5
    }
  }
}

export class EventVisuals {
  readonly look: EventLook = { kind: null, level: 0, fogColor: new THREE.Color(), fogMul: 1, sunTint: new THREE.Color(), sunMul: 1, hemiTint: new THREE.Color() }
  private targetKind: WorldEventKind | null = null
  private targetLevel = 0
  private snow: Field
  private dust: Field
  private glow: Field
  private crows = new THREE.Group()
  private crowPhase: number[] = []
  private primed = new Set<Field>()
  // A column of light over the place the Colour fell, or the Gate stands.
  private pillar: THREE.Mesh
  private site: { x: number; y: number } | undefined

  constructor(scene: THREE.Scene, lowPower: boolean) {
    this.snow = new Field(lowPower ? 700 : 1600, 0.16, 0xffffff, false)
    this.dust = new Field(lowPower ? 300 : 700, 0.22, 0xcdb27a, false)
    this.glow = new Field(lowPower ? 250 : 500, 0.16, 0xffffff, true)
    scene.add(this.snow.points, this.dust.points, this.glow.points, this.crows)
    this.pillar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 1.0, 22, 20, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xff4fd0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false })
    )
    this.pillar.visible = false
    this.pillar.frustumCulled = false
    scene.add(this.pillar)
    const mat = new THREE.MeshBasicMaterial({ color: 0x0b0a0c, side: THREE.DoubleSide, transparent: true, opacity: 0, fog: false })
    for (let i = 0; i < 12; i++) {
      const bird = new THREE.Group()
      for (const sx of [-1, 1]) {
        const wing = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, sx * 0.55, 0.05, 0.12, sx * 0.4, 0, -0.18], 3)), mat.clone())
        wing.name = sx < 0 ? 'wl' : 'wr'
        bird.add(wing)
      }
      this.crowPhase.push(Math.random() * 6.28)
      bird.visible = false
      this.crows.add(bird)
    }
  }

  setEvent(kind: WorldEventKind | null, level: number, site?: { x: number; y: number }): void {
    this.targetKind = kind
    this.targetLevel = kind ? level : 0
    this.site = site
  }

  update(dt: number, t: number, focus: THREE.Vector3, extent: number): void {
    const L = this.look
    // ease toward the target; keep the old kind while fading out
    if (this.targetKind && this.targetKind !== L.kind && L.level < 0.02) L.kind = this.targetKind
    const goal = this.targetKind && this.targetKind === L.kind ? this.targetLevel : 0
    L.level += (goal - L.level) * Math.min(1, dt * 0.6)
    if (!L.kind || L.level < 0.002) {
      L.level = Math.max(0, L.level)
      for (const f of [this.snow, this.dust, this.glow]) f.points.visible = false
      this.crows.visible = false
      this.pillar.visible = false
      L.fogMul = 1
      L.sunMul = 1
      L.sunTint.copy(WHITE)
      L.hemiTint.copy(WHITE)
      L.fogColor.copy(WHITE)
      if (!this.targetKind) L.kind = null
      return
    }
    const c = CONFIG[L.kind]
    L.fogColor.setHex(c.fog)
    L.fogMul = 1 + (c.fogMul - 1) * L.level
    L.sunTint.setHex(c.sun)
    L.sunMul = 1 + (c.sunMul - 1) * L.level
    L.hemiTint.setHex(c.hemi)

    const E = Math.max(14, extent * 0.9)
    const run = (f: Field, on: boolean, opacity: number, fall: number, drift: number): void => {
      f.points.visible = on
      if (!on) return
      ;(f.points.material as THREE.PointsMaterial).opacity = opacity
      if (!this.primed.has(f)) {
        for (let i = 0; i < f.n; i++) {
          f.pos[i * 3] = focus.x + (Math.random() * 2 - 1) * E
          f.pos[i * 3 + 1] = Math.random() * 14
          f.pos[i * 3 + 2] = focus.z + (Math.random() * 2 - 1) * E
        }
        this.primed.add(f)
      }
      for (let i = 0; i < f.n; i++) {
        const o = i * 3
        f.pos[o] += (f.vel[o] * 0.5 + drift + Math.sin(t * 0.7 + i) * 0.2) * dt
        f.pos[o + 1] += fall * (0.6 + f.vel[o + 1] * 0.8) * dt
        f.pos[o + 2] += (f.vel[o + 2] * 0.5 + Math.cos(t * 0.6 + i * 1.3) * 0.2) * dt
        const ground = groundHeight(f.pos[o], f.pos[o + 2])
        if (fall < 0 && f.pos[o + 1] < ground) f.pos[o + 1] = 14
        if (fall > 0 && f.pos[o + 1] > 15) f.pos[o + 1] = ground
        if (f.pos[o] > focus.x + E) f.pos[o] -= 2 * E
        else if (f.pos[o] < focus.x - E) f.pos[o] += 2 * E
        if (f.pos[o + 2] > focus.z + E) f.pos[o + 2] -= 2 * E
        else if (f.pos[o + 2] < focus.z - E) f.pos[o + 2] += 2 * E
      }
      f.points.geometry.getAttribute('position').needsUpdate = true
    }
    run(this.snow, !!c.snow, 0.9 * L.level, -1.7, 0.5)
    run(this.dust, !!c.dust, 0.45 * L.level, 0.05, 1.6)
    if (c.glow) {
      const m = this.glow.points.material as THREE.PointsMaterial
      m.color.setHex(c.glow.color)
      m.size = c.glow.size
    }
    run(this.glow, !!c.glow, 0.85 * L.level, c.glow?.rise ?? 0, 0.1)

    // the column of light over the Colour or the Gate
    const showPillar = (L.kind === 'the_colour' || L.kind === 'the_gate') && !!this.site
    this.pillar.visible = showPillar
    if (showPillar && this.site) {
      const colour = L.kind === 'the_colour'
      const px = this.site.x + 0.5
      const pz = this.site.y + 0.5
      this.pillar.position.set(px, groundHeight(px, pz) + 11, pz)
      const mat = this.pillar.material as THREE.MeshBasicMaterial
      mat.color.setHex(colour ? 0xff4fd0 : 0xa78bff)
      mat.opacity = L.level * (0.2 + Math.sin(t * (colour ? 1.7 : 0.9)) * 0.07)
      this.pillar.scale.set(colour ? 1 : 1.6, 1, colour ? 1 : 1.6)
      this.pillar.rotation.y = t * 0.4
    }

    // crows wheeling over the village
    this.crows.visible = c.crows > 0
    this.crows.children.forEach((b, i) => {
      const bird = b as THREE.Group
      bird.visible = i < c.crows
      if (!bird.visible) return
      const r = 7 + (i % 4) * 3.2
      const a = t * (0.35 + (i % 3) * 0.06) * (i % 2 ? 1 : -1) + this.crowPhase[i]
      const x = focus.x + Math.cos(a) * r
      const z = focus.z + Math.sin(a) * r * 0.8
      bird.position.set(x, groundHeight(x, z) + 6 + (i % 3) * 1.4 + Math.sin(t * 0.9 + i) * 0.4, z)
      bird.rotation.y = -a + (i % 2 ? Math.PI / 2 : -Math.PI / 2)
      const flap = Math.sin(t * 7 + i * 1.7) * 0.5
      for (const w of bird.children) {
        const wing = w as THREE.Mesh
        wing.rotation.z = (wing.name === 'wl' ? -1 : 1) * flap
        ;(wing.material as THREE.MeshBasicMaterial).opacity = Math.min(1, L.level * 1.5)
      }
    })
  }
}
