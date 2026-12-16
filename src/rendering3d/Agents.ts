import * as THREE from 'three'
import { AgentState, EmotionalState, WeatherCondition } from '@/types'
import { World } from '@/world/World'
import { box, cyl, cone, sphere, mat, hashString, tint, roadWarp, groundHeight, standHeight, glowTexture, earGain } from './util'
import { kerbPosition } from './kerb'
import { TileType } from '@/types'
import { isOpenAir } from './Buildings'
import { audio } from '@/audio/AudioManager'
import { genderOf } from '@/utils/Gender'

// Villagers as small low-poly figures in 1920s dress. One shared pose rig (legs and
// arms swing when they walk, breathe when they stand), with hats, coats and props
// chosen from the villager's job.

export const COAT_COLORS = [0x6b3a3a, 0x3a5a5a, 0x3a4f6b, 0x4f5f43, 0x8a7440, 0x6b4a5a, 0x3f4f7a, 0x4a3a6b]
export const SKIN = [0xe0b894, 0xd1a07a, 0xb98760, 0x8d5f3f, 0xf0cfb0]
// A villager's skin tone follows their ancestry; within it, the name's hash picks the shade.
const SKIN_BY_ANCESTRY: Record<string, number[]> = {
  black: [0x8d5f3f, 0x6e4630, 0x5a3825, 0x7a5236],
  native: [0xb98760, 0xa5744f, 0xc08f66],
  italian: [0xd1a07a, 0xc99a7a, 0xe0b894],
}
export function skinFor(ancestry: string | undefined, h: number): number {
  const palette = (ancestry && SKIN_BY_ANCESTRY[ancestry]) || SKIN
  return palette[h % palette.length]
}
export const HAIR = [0x1d1612, 0x3a2a1c, 0x5a4026, 0x8a6a3a, 0x7a7a78, 0x2a1d14]

export const EMOTION_COLORS: Record<EmotionalState, number> = {
  [EmotionalState.HAPPY]: 0x4caf50,
  [EmotionalState.NEUTRAL]: 0x999999,
  [EmotionalState.SAD]: 0x2196f3,
  [EmotionalState.ANGRY]: 0xf44336,
  [EmotionalState.AFRAID]: 0x9c27b0,
  [EmotionalState.EXCITED]: 0xff9800,
  [EmotionalState.TIRED]: 0x607d8b,
  [EmotionalState.HUNGRY]: 0x795548,
  [EmotionalState.PANICKED]: 0xe040fb,
  [EmotionalState.GRIEVING]: 0x3949ab,
  [EmotionalState.AMBIVALENT]: 0x9e9e9e,
  [EmotionalState.DETERMINED]: 0x00bfa5,
}

type CarryKind = 'oil' | 'bullseye' | 'torch'

export type Hat = 'none' | 'fedora' | 'bowler' | 'flatcap' | 'cloche' | 'straw' | 'constable' | 'hood' | 'broad' | 'helm' | 'kerchief'
type Prop = 'none' | 'rod' | 'hammer' | 'saw' | 'baton' | 'bag' | 'pitchfork' | 'book' | 'staff' | 'sword' | 'tankard' | 'ledger' | 'lantern'

export interface Outfit {
  coat?: number
  hat: Hat
  hatColor?: number
  prop: Prop
  apron?: number
  longCoat?: boolean
  scale?: number
  glowEyes?: boolean
  collar?: boolean
}

export const JOB_OUTFITS: Record<string, Outfit> = {
  Fisherman: { coat: 0xb89a2e, hat: 'broad', hatColor: 0xc9a82a, prop: 'rod', longCoat: true }, // oilskins and a sou'wester
  Carpenter: { coat: 0x7a6a4a, hat: 'flatcap', hatColor: 0x5a4a32, prop: 'saw', apron: 0x8a7a58 },
  Merchant: { coat: 0x3a3048, hat: 'bowler', hatColor: 0x1d1a1f, prop: 'bag' },
  'Constable': { coat: 0x1f2a46, hat: 'constable', prop: 'baton', longCoat: true },
  Doctor: { coat: 0xd8d6cc, hat: 'none', prop: 'bag', longCoat: true },
  Selectman: { coat: 0x2c2c34, hat: 'bowler', hatColor: 0x14141a, prop: 'ledger', longCoat: true },
  Innkeeper: { coat: 0x6b4a3a, hat: 'none', prop: 'tankard', apron: 0xd6d2c2 },
  Farmer: { coat: 0x4f5f43, hat: 'straw', prop: 'pitchfork' },
  Priest: { coat: 0x141416, hat: 'none', prop: 'book', longCoat: true, collar: true },
  Prophet: { coat: 0x2a1a3e, hat: 'hood', hatColor: 0x2a1a3e, prop: 'staff', longCoat: true, glowEyes: true, scale: 1.08 },
  Investigator: { coat: 0x6b5d45, hat: 'fedora', hatColor: 0x3a342a, prop: 'lantern', longCoat: true, scale: 1.08 }, // trench coat, fedora, electric lantern
  Examiner: { coat: 0x15110f, hat: 'broad', hatColor: 0x0f0c0a, prop: 'book', longCoat: true, collar: true, scale: 1.08 }, // the bishop's man
}

const sharedGeo = {
  head: new THREE.IcosahedronGeometry(0.115, 1),
  limb: new THREE.BoxGeometry(0.075, 0.28, 0.075),
  leg: new THREE.BoxGeometry(0.095, 0.3, 0.1),
  eye: new THREE.BoxGeometry(0.025, 0.025, 0.02),
  gem: new THREE.OctahedronGeometry(0.06, 0),
  ring: new THREE.RingGeometry(0.42, 0.52, 28),
  arrow: new THREE.ConeGeometry(0.1, 0.22, 4),
}

function coatGeometry(long: boolean): THREE.LatheGeometry {
  const pts = long
    ? [[0.0, 0.1], [0.24, 0.1], [0.22, 0.3], [0.17, 0.52], [0.15, 0.66], [0.0, 0.68]]
    : [[0.0, 0.26], [0.2, 0.26], [0.18, 0.4], [0.16, 0.58], [0.14, 0.66], [0.0, 0.68]]
  return new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 8)
}
// A 1920s skirt: straight and loose, from a low waist to the mid-calf.
const skirtGeo = new THREE.LatheGeometry([[0.0, 0.1], [0.2, 0.1], [0.185, 0.22], [0.15, 0.34], [0.0, 0.36]].map(([x, y]) => new THREE.Vector2(x, y)), 8)
const coatShort = coatGeometry(false)
const coatLong = coatGeometry(true)

export class AgentView {
  readonly root = new THREE.Group()
  readonly body = new THREE.Group()
  private legL!: THREE.Object3D
  private legR!: THREE.Object3D
  private armL!: THREE.Object3D
  private armR!: THREE.Object3D
  private gem: THREE.Mesh
  private ring: THREE.Mesh
  private arrow: THREE.Mesh
  private gemMat = new THREE.MeshBasicMaterial({ color: 0x999999 })
  private demonLight?: THREE.PointLight
  private demonSigil?: THREE.Mesh
  private kind = ''
  private lastX = 0
  private lastZ = 0
  private phase = Math.random() * 6
  private stepIdx = 0
  /** set when a foot came down this frame; the layer reads and clears it */
  stepped = false
  private yaw = 0
  private moveAmount = 0
  private seed: number
  height = 1.1
  inside = 0 // 0 = visible, 1 = indoors
  warpBlend = 0 // 1 while on a road, so they follow its bends
  ill = 0 // 0..1: sickness or hunger: stooped, slow
  lantern = 0 // 0..1: how lit the light they carry is (it comes on after dark)
  private carryKind: CarryKind = 'oil'
  private carry?: THREE.Group
  private carryGlow?: THREE.Sprite
  private carryBeam?: THREE.Mesh
  private carryPool?: THREE.Mesh
  shiver = 0 // 0..1: bitter cold
  sickTint = false
  wasClosed = false // was inside a closed building last frame
  exiting = 0 // seconds left of coming out through a door
  warpSeen = -1
  doorStage = 0 // 0 = heading for the front of the house, 1 = at the front and stepping to the door
  x = 0
  z = 0
  initialised = false
  private wet = 0 // 0..1, eases toward the current rain
  private stormy = 0
  private brolly = 0 // 0..1, umbrella up
  private umbrella: THREE.Group

  constructor(readonly id: string, seed: number) {
    this.seed = seed
    this.root.add(this.body)
    // Umbrellas hang off the root so they survive a change of outfit.
    const umbrellaCols = [0x1b1b20, 0x23304a, 0x3a2a2a, 0x2c3a2c]
    const uc = mat(umbrellaCols[seed % umbrellaCols.length], { rough: 0.9 })
    this.umbrella = new THREE.Group()
    const canopy = cone(0.62, 0.3, uc, 0, 0, 0, 8)
    canopy.castShadow = false
    const shaft = cyl(0.015, 0.015, 0.6, mat(0x3a2e22), 0, -0.3, 0, 4)
    shaft.castShadow = false
    this.umbrella.add(canopy, shaft)
    this.umbrella.visible = false
    this.root.add(this.umbrella)
    this.gem = new THREE.Mesh(sharedGeo.gem, this.gemMat)
    this.ring = new THREE.Mesh(sharedGeo.ring, new THREE.MeshBasicMaterial({ color: 0xffd700, transparent: true, opacity: 0.9, side: THREE.DoubleSide }))
    this.ring.rotation.x = -Math.PI / 2
    this.ring.position.y = 0.06
    this.ring.visible = false
    this.arrow = new THREE.Mesh(sharedGeo.arrow, new THREE.MeshBasicMaterial({ color: 0xffd700 }))
    this.arrow.rotation.x = Math.PI
    this.arrow.visible = false
    this.root.add(this.gem, this.ring, this.arrow)
    // An invisible, generous hit volume so a villager is easy to click or tap.
    const proxy = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.5, 6), new THREE.MeshBasicMaterial({ visible: false }))
    proxy.position.y = 0.75
    this.root.add(proxy)
  }

  // (Re)build the figure when its look-defining state changes.
  setLook(agent: AgentState, job: string | undefined): void {
    const kind = `${agent.demon ? 'D' : agent.alive ? 'A' : 'X'}|${job ?? ''}|${agent.outsider?.kind ?? ''}|${agent.transformation?.stage ?? 0}`
    if (kind === this.kind) return
    this.kind = kind
    this.body.clear()
    if (this.demonLight) {
      this.root.remove(this.demonLight)
      this.demonLight = undefined
    }
    this.demonSigil = undefined
    if (agent.demon) this.buildDemon()
    else this.buildPerson(agent, job)
  }

  private buildPerson(agent: AgentState, job: string | undefined): void {
    const h = hashString(agent.name)
    const outsiderJob = agent.outsider?.kind === 'investigator' ? 'Investigator' : agent.outsider?.kind === 'examiner' ? 'Examiner' : undefined
    const female = genderOf(agent) === 'female'
    const outfit: Outfit = adaptOutfit((job && JOB_OUTFITS[job]) || (outsiderJob && JOB_OUTFITS[outsiderJob]) || this.civilian(h), female, h)
    let coatColor = outfit.coat ?? COAT_COLORS[h % COAT_COLORS.length]
    // salt-stained and damp: the coat takes on the sea's colour as the change goes on
    if (agent.transformation) coatColor = new THREE.Color(coatColor).lerp(new THREE.Color(0x4d8a7a), 0.18 * agent.transformation.stage).getHex()
    const skin = mat(skinFor(agent.ancestry, h >>> 3))
    // the tide's change: the skin goes cold and green-grey, a little more at each stage
    if (agent.transformation) skin.color.lerp(new THREE.Color(0x5f9a86), 0.35 + agent.transformation.stage * 0.2)
    // women wear a skirt to mid-calf over dark stockings; men wear trousers
    const trouser = mat(female ? 0x2f2823 : tint(coatColor, 0.55))
    const s = (outfit.scale ?? 1) * (female ? 0.95 : 1)
    this.body.scale.setScalar(1.45 * s)
    this.height = 1.0 * 1.45 * s

    const legs = new THREE.Group()
    const mkLeg = (x: number): THREE.Object3D => {
      const p = new THREE.Group()
      p.position.set(x, 0.3, 0)
      const l = new THREE.Mesh(sharedGeo.leg, trouser)
      l.position.y = -0.15
      l.castShadow = true
      p.add(l)
      const shoe = box(0.1, 0.06, 0.16, mat(0x1d1612), 0, -0.3, 0.03)
      p.add(shoe)
      return p
    }
    this.legL = mkLeg(-0.07)
    this.legR = mkLeg(0.07)
    legs.add(this.legL, this.legR)
    this.body.add(legs)

    const coat = new THREE.Mesh(outfit.longCoat && !female ? coatLong : coatShort, mat(coatColor))
    coat.castShadow = true
    this.body.add(coat)
    if (female) {
      const skirt = new THREE.Mesh(skirtGeo, mat(outfit.longCoat ? coatColor : tint(coatColor, 0.85)))
      skirt.castShadow = true
      this.body.add(skirt)
    }
    if (outfit.apron) this.body.add(box(0.26, 0.4, 0.05, mat(outfit.apron), 0, 0.22, 0.17))
    if (outfit.collar) this.body.add(box(0.12, 0.05, 0.1, mat(0xf0eee6), 0, 0.66, 0.1))

    const mkArm = (x: number): THREE.Object3D => {
      const p = new THREE.Group()
      p.position.set(x, 0.62, 0)
      const a = new THREE.Mesh(sharedGeo.limb, mat(coatColor))
      a.position.y = -0.13
      a.castShadow = true
      p.add(a)
      const hand = sphere(0.04, skin, 0, -0.29, 0, 0)
      p.add(hand)
      return p
    }
    this.armL = mkArm(-0.2)
    this.armR = mkArm(0.2)
    this.body.add(this.armL, this.armR)

    const head = new THREE.Group()
    head.position.y = 0.8
    const skull = new THREE.Mesh(sharedGeo.head, skin)
    skull.castShadow = true
    head.add(skull)
    const eyeMat = outfit.glowEyes ? new THREE.MeshBasicMaterial({ color: 0xb6ff8a }) : mat(0x141414)
    for (const ex of [-0.04, 0.04]) {
      const e = new THREE.Mesh(sharedGeo.eye, eyeMat)
      e.position.set(ex, 0.01, 0.105)
      head.add(e)
    }
    // hair under the hat
    if (outfit.hat !== 'helm' && outfit.hat !== 'hood') {
      const hairMat = mat(HAIR[(h >>> 5) % HAIR.length])
      // a woman's hair is a bob that falls to the jaw, or is pinned up in a bun
      const bob = female && (h >>> 8) % 2 === 0
      const hair = openFaced(female ? 0.135 : 0.125, bob ? 0.78 : 0.55, hairMat)
      hair.position.set(0, 0.01, -0.012)
      head.add(hair)
      if (female && !bob) head.add(sphere(0.055, hairMat, 0, 0.0, -0.125, 0))
    }
    this.addHat(head, outfit)
    this.body.add(head)
    this.addProp(outfit.prop)
    this.buildCarry(job, agent.outsider?.kind)
    this.gem.position.y = this.height + 0.28
    this.arrow.position.y = this.height + 0.95
  }

  private civilian(h: number): Outfit {
    return civilianOutfit(h)
  }

  private addHat(head: THREE.Group, o: Outfit): void {
    const c = mat(o.hatColor ?? 0x2a2a2a)
    switch (o.hat) {
      case 'fedora':
        head.add(cyl(0.2, 0.2, 0.025, c, 0, 0.07, 0, 10), cyl(0.1, 0.12, 0.11, c, 0, 0.08, 0, 8))
        break
      case 'bowler':
      {
        const dome = sphere(0.11, c, 0, 0.1, 0, 1)
        dome.scale.set(1, 0.8, 1)
        head.add(cyl(0.16, 0.16, 0.02, c, 0, 0.075, 0, 10), dome)
        break
      }
      case 'flatcap': {
        head.add(cyl(0.13, 0.14, 0.05, c, 0, 0.08, 0, 8), box(0.18, 0.02, 0.1, c, 0, 0.09, 0.12))
        break
      }
      case 'cloche':
      {
        const crown = openFaced(0.138, 0.65, c)
        crown.position.y = 0.02
        head.add(crown, cyl(0.16, 0.16, 0.015, c, 0, 0.065, 0, 10))
      }
        break
      case 'kerchief':
      {
        const scarf = openFaced(0.138, 0.7, c)
        scarf.position.set(0, 0.015, -0.012)
        head.add(scarf)
      }
        break
      case 'straw':
        head.add(cyl(0.25, 0.25, 0.015, mat(0xb59a54), 0, 0.075, 0, 10), cyl(0.1, 0.11, 0.09, mat(0xb59a54), 0, 0.08, 0, 8))
        break
      case 'constable':
        head.add(cyl(0.1, 0.13, 0.2, mat(0x14181f), 0, 0.07, 0, 8), sphere(0.045, mat(0xc9b36a, { metal: 0.6 }), 0, 0.3, 0, 0), box(0.12, 0.05, 0.02, mat(0xc9b36a, { metal: 0.6 }), 0, 0.14, 0.12))
        break
      case 'hood':
        head.add(cone(0.19, 0.4, c, 0, 0.0, -0.02, 6), sphere(0.15, c, 0, 0.02, -0.04, 1))
        break
      case 'broad':
        head.add(cyl(0.3, 0.3, 0.015, c, 0, 0.075, 0, 12), cyl(0.1, 0.12, 0.2, c, 0, 0.08, 0, 8))
        break
      case 'helm':
        head.add(cyl(0.135, 0.14, 0.26, mat(o.hatColor ?? 0x9a9da2, { metal: 0.7, rough: 0.4 }), 0, -0.06, 0, 8), sphere(0.135, mat(o.hatColor ?? 0x9a9da2, { metal: 0.7, rough: 0.4 }), 0, 0.2, 0, 1), box(0.14, 0.015, 0.02, mat(0x111111), 0, 0.03, 0.14))
        break
      default:
        break
    }
  }

  private addProp(prop: Prop): void {
    const hand = this.armR
    const add = (m: THREE.Object3D, x = 0, y = -0.29, z = 0.04): void => {
      m.position.set(x, y, z)
      hand.add(m)
    }
    const wood = mat(0x5a432b)
    const iron = mat(0x2a2a2c, { metal: 0.7, rough: 0.4 })
    switch (prop) {
      case 'rod': {
        // a long pole carried upright, a line and a small hook
        add(cyl(0.012, 0.012, 1.1, wood, 0, 0, 0, 5), 0, -0.3)
        add(cyl(0.003, 0.003, 0.4, mat(0xd8d4c4), 0, 0, 0, 3), 0.0, 0.5, 0.05)
        add(box(0.14, 0.1, 0.1, mat(0x7a5a34)), 0.1, -0.5, 0.06) // a creel
        break
      }
      case 'hammer':
        add(cyl(0.015, 0.015, 0.32, wood, 0, 0, 0, 5))
        add(box(0.16, 0.08, 0.08, iron), 0, 0.02)
        break
      case 'saw':
        add(box(0.02, 0.1, 0.34, mat(0x9a9a98, { metal: 0.6 })), 0, -0.05, 0.1)
        break
      case 'baton':
        add(cyl(0.02, 0.02, 0.32, mat(0x14110e), 0, 0, 0, 5), 0, -0.2)
        break
      case 'bag':
        add(box(0.2, 0.14, 0.08, mat(0x1d140e), 0, 0, 0), 0, -0.4, 0.0)
        break
      case 'pitchfork':
        add(cyl(0.015, 0.015, 1.0, wood, 0, 0, 0, 5), 0, -0.4)
        for (const px of [-0.05, 0, 0.05]) add(box(0.012, 0.14, 0.012, iron), px, 0.62)
        break
      case 'book':
        add(box(0.12, 0.03, 0.16, mat(0x14110e), 0, 0, 0), 0, -0.3, 0.1)
        break
      case 'staff':
        add(cyl(0.02, 0.02, 1.15, mat(0x2a1f18), 0, 0, 0, 5), 0, -0.45)
        add(sphere(0.07, new THREE.MeshBasicMaterial({ color: 0xb6ff8a }), 0, 0, 0, 1), 0, 0.7)
        break
      case 'sword':
        add(box(0.03, 0.5, 0.012, mat(0xc9ccd0, { metal: 0.9, rough: 0.3 })), 0, -0.1)
        add(box(0.14, 0.025, 0.03, iron), 0, -0.34)
        break
      case 'tankard':
        add(cyl(0.05, 0.045, 0.1, mat(0x8a8a86, { metal: 0.6 }), 0, 0, 0, 8), 0, -0.34, 0.08)
        break
      case 'ledger':
        add(box(0.12, 0.16, 0.025, mat(0x3a2418), 0, 0, 0), 0, -0.34, 0.1)
        break
      case 'lantern':
        add(box(0.1, 0.12, 0.1, new THREE.MeshBasicMaterial({ color: 0xffc766 })), 0, -0.52, 0.06)
        add(box(0.01, 0.2, 0.01, iron), 0, -0.36, 0.06)
        break
      default:
        break
    }
  }

  // The light a villager carries after dark. 1920s New England: a brass-and-glass hurricane oil
  // lantern for most; the Constable has a police bull's-eye lantern (a glow and a pool of light, no beam); the
  // Investigator has one of the new electric hand torches.
  private buildCarry(job: string | undefined, outsider: string | undefined): void {
    this.carryKind = job === 'Constable' ? 'bullseye' : outsider === 'investigator' || job === 'Investigator' ? 'torch' : 'oil'
    const brass = mat(0x9a7a3a, { metal: 0.7, rough: 0.4 })
    const iron = mat(0x1f1f21, { metal: 0.6, rough: 0.5 })
    const glass = new THREE.MeshBasicMaterial({ color: this.carryKind === 'torch' ? 0xfff2cc : 0xffc766 })
    const g = new THREE.Group()
    // they hold it out a little in front of the left hand
    g.position.set(0, -0.3, 0.03)
    if (this.carryKind === 'torch') {
      // an electric torch: a nickel-plated barrel with the lamp-head forward
      const barrel = cyl(0.026, 0.026, 0.2, mat(0x8a8d92, { metal: 0.8, rough: 0.35 }), 0, -0.1, 0, 8)
      barrel.rotation.x = Math.PI / 2
      barrel.position.set(0, -0.02, 0.1)
      const head = cyl(0.045, 0.03, 0.05, mat(0x8a8d92, { metal: 0.8, rough: 0.35 }), 0, 0, 0, 8)
      head.rotation.x = Math.PI / 2
      head.position.set(0, -0.02, 0.215)
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.04, 10), glass)
      lens.position.set(0, -0.02, 0.242)
      g.add(barrel, head, lens)
    } else {
      // a hurricane lantern: brass base, glass chimney, cap, wire bail
      const lenW = this.carryKind === 'bullseye' ? 0.034 : 0.03
      g.add(cyl(0.036, 0.04, 0.022, brass, 0, -0.205, 0, 8))
      g.add(cyl(lenW, lenW, 0.09, glass, 0, -0.185, 0, 8))
      g.add(cone(0.04, 0.035, brass, 0, -0.095, 0, 8))
      const bail = new THREE.Mesh(new THREE.TorusGeometry(0.034, 0.004, 4, 10, Math.PI), iron)
      bail.position.set(0, -0.09, 0)
      g.add(bail)
      if (this.carryKind === 'bullseye') {
        const lens = new THREE.Mesh(new THREE.CircleGeometry(0.03, 10), new THREE.MeshBasicMaterial({ color: 0xfff0c8 }))
        lens.position.set(0, -0.145, 0.04)
        g.add(lens)
      }
    }
    // the glow around it, a pool on the ground, and (for the electric torch only) a soft cone of light
    const warm = this.carryKind === 'torch' ? 0xfff0cc : 0xffb050
    this.carryGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: warm, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0, fog: false }))
    this.carryGlow.scale.setScalar(this.carryKind === 'torch' ? 0.5 : 0.8)
    this.carryGlow.position.set(0, this.carryKind === 'torch' ? -0.02 : -0.17, this.carryKind === 'torch' ? 0.24 : 0)
    g.add(this.carryGlow)
    if (this.carryKind === 'torch') {
      const len = 2.4
      const cg = new THREE.ConeGeometry(0.75, len, 14, 1, true)
      cg.translate(0, -len / 2, 0)
      cg.rotateX(-Math.PI / 2)
      this.carryBeam = new THREE.Mesh(cg, new THREE.MeshBasicMaterial({ color: warm, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false }))
      this.carryBeam.position.set(0, this.carryKind === 'torch' ? -0.02 : -0.145, this.carryKind === 'torch' ? 0.24 : 0.04)
      this.carryBeam.rotation.x = 0.28
      g.add(this.carryBeam)
    }
    g.visible = false
    this.armL.add(g)
    this.carry = g
    this.carryPool = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 3.6), new THREE.MeshBasicMaterial({ map: glowTexture(), color: warm, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }))
    this.carryPool.rotation.x = -Math.PI / 2
    this.carryPool.position.y = 0.07
    this.carryPool.renderOrder = 2
    this.carryPool.visible = false
    this.root.add(this.carryPool)
  }

  // World position of the lamp, for the shared pool of real lights.
  carryPosition(out: THREE.Vector3): boolean {
    if (!this.carry || this.lantern < 0.3 || this.inside > 0.5) return false
    this.carry.updateWorldMatrix(true, false)
    out.set(0, this.carryKind === 'torch' ? -0.02 : -0.17, this.carryKind === 'torch' ? 0.24 : 0).applyMatrix4(this.carry.matrixWorld)
    return true
  }

  get carryColor(): number {
    return this.carryKind === 'torch' ? 0xfff0cc : 0xffb050
  }

  // Lamp on or off (night, and out of doors), eased so it does not pop.
  setLantern(on: boolean, dt: number, t: number): void {
    this.lantern += ((on ? 1 : 0) - this.lantern) * Math.min(1, dt * 2.2)
    const lit = this.lantern > 0.03
    if (this.carry) this.carry.visible = lit
    if (this.carryPool) {
      this.carryPool.visible = lit
      ;(this.carryPool.material as THREE.MeshBasicMaterial).opacity = 0.5 * this.lantern * (0.9 + Math.sin(t * 9 + this.seed) * 0.08)
    }
    if (this.carryGlow) (this.carryGlow.material as THREE.SpriteMaterial).opacity = 0.85 * this.lantern * (0.92 + Math.sin(t * 13 + this.seed) * 0.06)
    if (this.carryBeam) (this.carryBeam.material as THREE.MeshBasicMaterial).opacity = 0.1 * this.lantern
    // carrying it: the left arm comes forward and the lamp swings a little as they walk
    if (lit) {
      this.armL.rotation.x += (-0.85 - this.armL.rotation.x) * this.lantern
      this.armL.rotation.z = 0.05 * this.lantern
      if (this.carry) this.carry.rotation.x = Math.sin(this.phase) * 0.18 * this.moveAmount * this.lantern
    }
  }

  private buildDemon(): void {
    this.body.scale.setScalar(1.7)
    this.height = 2.5 * 1.7
    const skin = new THREE.MeshStandardMaterial({ color: 0x6b0f0f, roughness: 0.6, emissive: 0x330000, flatShading: true })
    const dark = new THREE.MeshStandardMaterial({ color: 0x140606, roughness: 0.7, flatShading: true })
    const torso = new THREE.Mesh(new THREE.LatheGeometry([[0, 0.5], [0.55, 0.5], [0.5, 1.0], [0.42, 1.55], [0.3, 1.9], [0, 1.95]].map(([x, y]) => new THREE.Vector2(x, y)), 8), skin)
    torso.castShadow = true
    this.body.add(torso)
    const mkLeg = (x: number): THREE.Object3D => {
      const p = new THREE.Group()
      p.position.set(x, 0.55, 0)
      const l = box(0.28, 0.55, 0.28, dark, 0, -0.55, 0)
      p.add(l)
      return p
    }
    this.legL = mkLeg(-0.22)
    this.legR = mkLeg(0.22)
    this.body.add(this.legL, this.legR)
    const mkArm = (x: number): THREE.Object3D => {
      const p = new THREE.Group()
      p.position.set(x, 1.7, 0)
      p.add(box(0.2, 0.9, 0.2, skin, 0, -0.85, 0))
      p.add(cone(0.1, 0.3, dark, 0, -1.15, 0))
      return p
    }
    this.armL = mkArm(-0.62)
    this.armR = mkArm(0.62)
    this.body.add(this.armL, this.armR)
    const head = new THREE.Group()
    head.position.y = 2.15
    head.add(sphere(0.3, skin, 0, 0, 0, 1))
    for (const sx of [-1, 1]) {
      const horn = cone(0.07, 0.55, dark, sx * 0.2, 0.18, 0, 5)
      horn.rotation.z = -sx * 0.5
      head.add(horn)
      const eye = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.05, 0.04), new THREE.MeshBasicMaterial({ color: 0xffd600 }))
      eye.position.set(sx * 0.12, 0.04, 0.27)
      head.add(eye)
    }
    this.body.add(head)
    // bat wings
    for (const sx of [-1, 1]) {
      const w = new THREE.Mesh(new THREE.ConeGeometry(0.7, 1.4, 3), dark)
      w.position.set(sx * 0.8, 1.6, -0.3)
      w.rotation.set(0, 0, sx * 1.1)
      this.body.add(w)
    }
    // A hellish presence: a burning halo, and a sigil seared into the ground that turns slowly.
    const aura = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xff3a14, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.75, fog: false }))
    aura.scale.set(5.5, 5.5, 1)
    aura.position.y = 1.5
    this.body.add(aura)
    const sig = document.createElement('canvas')
    sig.width = sig.height = 256
    const g = sig.getContext('2d')!
    g.translate(128, 128)
    g.strokeStyle = '#ff5a2a'
    g.lineWidth = 5
    g.shadowColor = '#ff2a00'
    g.shadowBlur = 14
    g.beginPath()
    g.arc(0, 0, 118, 0, Math.PI * 2)
    g.stroke()
    g.lineWidth = 3
    g.beginPath()
    g.arc(0, 0, 100, 0, Math.PI * 2)
    g.stroke()
    g.beginPath()
    for (let i = 0; i < 6; i++) {
      const a = ((i * 2) % 5) * ((Math.PI * 2) / 5) - Math.PI / 2
      if (i === 0) g.moveTo(Math.cos(a) * 100, Math.sin(a) * 100)
      else g.lineTo(Math.cos(a) * 100, Math.sin(a) * 100)
    }
    g.stroke()
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2
      g.beginPath()
      g.moveTo(Math.cos(a) * 104, Math.sin(a) * 104)
      g.lineTo(Math.cos(a) * 116, Math.sin(a) * 116)
      g.stroke()
    }
    const sigTex = new THREE.CanvasTexture(sig)
    sigTex.colorSpace = THREE.SRGBColorSpace
    this.demonSigil = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 4.6), new THREE.MeshBasicMaterial({ map: sigTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }))
    this.demonSigil.rotation.x = -Math.PI / 2
    this.demonSigil.position.y = 0.05
    this.body.add(this.demonSigil)
    this.demonLight = new THREE.PointLight(0xff3a10, 4, 7, 2)
    this.demonLight.position.y = 1.6
    this.root.add(this.demonLight)
    this.gem.position.y = this.height + 0.4
    this.arrow.position.y = this.height + 1.0
  }

  // Weather response: `rain` 0..1 is how hard it is falling, `storm` is gale-force.
  // Villagers hunch against it; most raise an umbrella in rain, few dare in a gale.
  setWeather(rain: number, storm: number, dt: number): void {
    const k = Math.min(1, dt * 1.5)
    this.wet += (rain - this.wet) * k
    this.stormy += (storm - this.stormy) * k
    const demon = this.kind.startsWith('D')
    const carries = !demon && (storm > 0.5 ? this.seed % 4 === 0 : this.seed % 5 < 3)
    this.brolly += ((carries && rain > 0.3 ? 1 : 0) - this.brolly) * Math.min(1, dt * 2.5)
    this.umbrella.visible = this.brolly > 0.05
    if (this.umbrella.visible) {
      const sway = Math.sin(performance.now() / 1000 * 3 + this.seed) * 0.04 * (1 + this.stormy * 3)
      this.umbrella.position.set(0.12, this.height + 0.12 + 0.05 * (1 - this.brolly), 0.05)
      this.umbrella.scale.setScalar(Math.max(0.01, this.brolly))
      this.umbrella.rotation.set(sway + this.stormy * 0.25, 0, sway * 0.7)
    }
  }

  setEmotion(e: EmotionalState): void {
    this.gemMat.color.setHex(this.sickTint ? 0x8acb4a : (EMOTION_COLORS[e] ?? 0x999999))
  }

  setSelected(sel: boolean, t: number): void {
    this.ring.visible = sel
    this.arrow.visible = sel
    if (sel) {
      const p = 1 + Math.sin(t * 4) * 0.08
      this.ring.scale.setScalar(p * (this.kind.startsWith('D') ? 2.2 : 1))
      this.arrow.position.y = this.height + 0.7 + Math.sin(t * 3) * 0.08
    }
  }

  // Move to (x, z) smoothly; drive limb animation from actual speed.
  animate(tx: number, tz: number, dt: number, t: number, snap: boolean, maxSpeed = 0): void {
    if (!this.initialised || snap) {
      this.x = tx
      this.z = tz
      this.initialised = true
    } else {
      const k = 1 - Math.exp(-dt * 14)
      let sx = (tx - this.x) * k
      let sz = (tz - this.z) * k
      if (maxSpeed > 0) {
        // A steady walking pace (used at doorways) instead of the catch-up glide.
        const len = Math.hypot(sx, sz)
        const cap = maxSpeed * dt
        if (len > cap) {
          sx *= cap / len
          sz *= cap / len
        }
      }
      this.x += sx
      this.z += sz
    }
    const dx = this.x - this.lastX
    const dz = this.z - this.lastZ
    const speed = Math.hypot(dx, dz) / Math.max(dt, 0.001)
    this.lastX = this.x
    this.lastZ = this.z
    this.root.position.set(this.x, standHeight(this.x, this.z), this.z)
    const moving = speed > 0.25
    this.moveAmount += ((moving ? 1 : 0) - this.moveAmount) * Math.min(1, dt * 10)
    if (moving) {
      const targetYaw = Math.atan2(dx, dz)
      let d = targetYaw - this.yaw
      d = Math.atan2(Math.sin(d), Math.cos(d))
      this.yaw += d * Math.min(1, dt * 12)
      this.phase += Math.min(speed, 8) * dt * 4.2
      const idx = Math.floor(this.phase / Math.PI)
      if (idx !== this.stepIdx) {
        this.stepIdx = idx
        if (this.moveAmount > 0.5 && this.inside < 0.5) this.stepped = true
      }
    }
    this.root.rotation.y = this.yaw
    const m = this.moveAmount
    const swing = Math.sin(this.phase) * 0.8 * m
    const demon = this.kind.startsWith('D')
    this.legL.rotation.x = swing
    this.legR.rotation.x = -swing
    this.armL.rotation.x = -swing * 0.9
    this.armR.rotation.x = swing * 0.9
    const bob = demon ? Math.sin(t * 1.4 + this.seed) * 0.06 : Math.abs(Math.sin(this.phase)) * 0.05 * m + Math.sin(t * 2.2 + this.seed) * 0.012 * (1 - m)
    this.body.position.y = bob
    // Against the weather: lean into it, raise a hand to the umbrella handle.
    if (!demon) {
      this.body.rotation.x = Math.max(this.wet * (0.1 + this.stormy * 0.12) * (1 - this.brolly * 0.5), this.ill * 0.38, this.shiver * 0.12)
      this.body.rotation.z = Math.sin(t * 31 + this.seed) * 0.035 * this.shiver + Math.sin(t * 1.3 + this.seed) * 0.05 * this.ill
      this.armR.rotation.x += (-1.05 - this.armR.rotation.x) * this.brolly
      this.armR.rotation.z = -0.15 * this.brolly
    } else this.body.rotation.x = 0
    this.gem.position.y = this.height + 0.28 + Math.sin(t * 2.5 + this.seed) * 0.05
    this.gem.rotation.y = t * 1.8
    if (this.demonLight) this.demonLight.intensity = 3.5 + Math.sin(t * 9 + this.seed) * 0.8
    if (this.demonSigil) this.demonSigil.rotation.z = t * 0.35
  }

  // For a photograph: stand here, whole and in view, turned this way, without the floating mood marker.
  // The next ordinary update puts everything back (see showMarker for the one thing it does not).
  pose(x: number, z: number, yaw: number): void {
    this.root.visible = true
    this.root.scale.setScalar(1)
    this.root.position.set(x, standHeight(x, z), z)
    this.root.rotation.y = yaw
    this.showMarker(false)
  }

  showMarker(on: boolean): void {
    this.gem.visible = on
  }

  // Indoors: shrink away through the door instead of popping.
  setInside(target: number, dt: number): void {
    this.inside += (target - this.inside) * Math.min(1, dt * 8)
    const v = 1 - this.inside
    this.root.visible = v > 0.04
    this.root.scale.setScalar(Math.max(0.01, v))
  }

  dispose(): void {
    this.root.removeFromParent()
  }
}

export interface DoorState {
  x: number
  z: number
  pivot?: THREE.Object3D
  open: number
}

const DOOR_SPEED = 2.6 // tiles per second through a doorway

export interface WorldEventLook {
  kind: string
  level: number
}

export interface AgentAnchor {
  agent: AgentState
  view: AgentView
  buildingId?: string
  insideClosed: boolean
}

// A covering for the head that leaves the face showing: a cap over the crown, then down the sides and
// back as far as `down` (a share of the way from the top of the head to the chin).
function openFaced(r: number, down: number, material: THREE.Material): THREE.Group {
  const g = new THREE.Group()
  const brow = 0.34
  g.add(new THREE.Mesh(new THREE.SphereGeometry(r, 10, 4, 0, Math.PI * 2, 0, Math.PI * brow), material))
  // phi is measured so that the face, towards +z, is at a quarter turn
  g.add(new THREE.Mesh(new THREE.SphereGeometry(r, 8, 4, Math.PI * 0.82, Math.PI * 1.36, Math.PI * brow, Math.PI * (down - brow)), material))
  return g
}

export class AgentsLayer {
  readonly group = new THREE.Group()
  readonly views = new Map<string, AgentView>()
  private bodies = new Map<string, THREE.Group>()
  private bloodMat = new THREE.MeshBasicMaterial({ color: 0x4a1414, transparent: true, opacity: 0.75, depthWrite: false })
  private bloodGeo = new THREE.CircleGeometry(0.42, 10)

  private lights: THREE.PointLight[] = []
  private tmpV = new THREE.Vector3()

  constructor(private world: World, lowPower = false) {
    // A few real point lights are shared among the lanterns nearest the camera; the rest are
    // glow only.
    for (let i = 0; i < (lowPower ? 2 : 5); i++) {
      const l = new THREE.PointLight(0xffb050, 0, 6.5, 2)
      l.castShadow = false
      this.lights.push(l)
      this.group.add(l)
    }
  }

  // Fan out agents standing on the same spot so they read as a crowd.
  private separation(agents: AgentState[]): Map<string, { dx: number; dz: number }> {
    const buckets = new Map<string, AgentState[]>()
    for (const a of agents) {
      if (!a.alive) continue
      const key = `${Math.round(a.position.x / 0.4)},${Math.round(a.position.y / 0.4)}`
      const g = buckets.get(key)
      if (g) g.push(a)
      else buckets.set(key, [a])
    }
    const out = new Map<string, { dx: number; dz: number }>()
    for (const g of buckets.values()) {
      if (g.length <= 1) continue
      g.sort((a, b) => a.id.localeCompare(b.id))
      g.forEach((a, i) => {
        const ang = (2 * Math.PI * i) / g.length
        out.set(a.id, { dx: Math.cos(ang) * 0.3, dz: Math.sin(ang) * 0.3 })
      })
    }
    return out
  }

  /** how far (in tiles) a footstep or door carries; set by the renderer each frame */
  earRadius = 12

  update(agents: AgentState[], dt: number, t: number, selectedId: string | undefined, weather: WeatherCondition = 'clear', doors?: Map<string, DoorState>, event: WorldEventLook | null = null, night = 0, focus?: THREE.Vector3): { anchors: AgentAnchor[]; dead: AgentState[] } {
    const sep = this.separation(agents)
    const anchors: AgentAnchor[] = []
    const dead: AgentState[] = []
    const liveIds = new Set<string>()
    const buildings = [...this.world.buildings.values()]

    for (const agent of agents) {
      if (!agent.alive) {
        if (!agent.exiled) {
          dead.push(agent)
          this.showBody(agent)
        }
        continue
      }
      liveIds.add(agent.id)
      let view = this.views.get(agent.id)
      if (!view) {
        view = new AgentView(agent.id, hashString(agent.id) % 100)
        this.views.set(agent.id, view)
        this.group.add(view.root)
      }
      view.setLook(agent, agent.currentJob)
      view.setWeather(weather === 'rain' ? 0.7 : weather === 'storm' ? 1 : 0, weather === 'storm' ? 1 : 0, dt)
      // a world event shows on the villagers: the sick stoop and turn green, the hungry droop, the cold shiver
      const lvl = event?.level ?? 0
      let ill = 0
      let shiver = 0
      view.sickTint = false
      if (event && lvl > 0.01) {
        if (event.kind === 'plague') {
          ill = Math.min(1, (0.25 + (100 - agent.health) / 60)) * lvl
          view.sickTint = ill > 0.4
        } else if (event.kind === 'famine') ill = Math.max(0, (agent.needs.hunger - 55) / 45) * lvl
        else if (event.kind === 'harsh_winter') shiver = lvl
        else if (event.kind === 'omen') ill = 0.3 * lvl
      }
      if (agent.transformation) ill = Math.max(ill, 0.12 * agent.transformation.stage)
      view.ill += (ill - view.ill) * Math.min(1, dt * 1.5)
      view.shiver += (shiver - view.shiver) * Math.min(1, dt * 1.5)
      view.setEmotion(agent.emotionalState)
      const off = sep.get(agent.id)
      // on the motor road they keep to the side of it (see kerb.ts)
      let { x: px, z: pz } = kerbPosition(this.world, agent, off?.dx, off?.dz)
      // On a road they follow its bends (the road is drawn meandering; see roadWarp).
      const under = this.world.tiles[Math.round(agent.position.y)]?.[Math.round(agent.position.x)]?.type
      let wx = 0
      let wz = 0
      if (under === TileType.ROAD || under === TileType.PATH) {
        const w = roadWarp(px, pz)
        wx = w.dx
        wz = w.dz
      }
      view.warpBlend += ((wx || wz ? 1 : 0) - view.warpBlend) * Math.min(1, dt * 6)
      const wl = roadWarp(px, pz)
      px += wl.dx * view.warpBlend
      pz += wl.dz * view.warpBlend
      let buildingId: string | undefined
      let closed = false
      let hostDoor: DoorState | undefined
      let host: (typeof buildings)[number] | undefined
      for (const b of buildings) {
        if (px >= b.position.x && px <= b.position.x + b.size.x && pz >= b.position.y && pz <= b.position.y + b.size.y) {
          buildingId = b.id
          host = b
          closed = !isOpenAir(b.type)
          if (closed) hostDoor = doors?.get(b.id)
          break
        }
      }

      // Going in or out of a closed building they use its door: walk to the front,
      // the door swings open, and they step through (shrinking) instead of vanishing.
      if (closed && !view.wasClosed) view.exiting = 0
      if (!closed) view.doorStage = 0
      if (!closed && view.wasClosed) view.exiting = 1.2
      view.wasClosed = closed
      view.exiting = Math.max(0, view.exiting - dt)
      let door: DoorState | undefined = hostDoor
      if (!door && view.exiting > 0 && view.inside > 0.05) door = nearestDoor(doors, view.x, view.z)
      let tx = px
      let tz = pz
      let limit = 0
      let shrink = closed ? 1 : 0
      // Already within the walls (the village starts indoors, or a save was loaded there):
      // they are simply indoors, with no door to walk through.
      const alreadyIn = closed && !!host && view.initialised
        && view.x > host.position.x && view.x < host.position.x + host.size.x
        && view.z > host.position.y && view.z < host.position.y + host.size.y - 0.5
      if (alreadyIn) {
        door = undefined
        shrink = 1
      } else if (closed && !view.initialised) {
        door = undefined
        shrink = 1
        view.inside = 1
      }
      if (door && (closed || view.exiting > 0)) {
        const frontZ = door.z + 0.45
        if (closed && view.z >= frontZ - 0.15) view.doorStage = 1
        const atFront = view.doorStage === 1
        const nearDoor = Math.hypot(view.x - door.x, view.z - (door.z + 0.1))
        limit = DOOR_SPEED
        if (closed) {
          if (!atFront && nearDoor > 0.6) {
            // came round the side: go to the front of the house first
            tx = door.x + (view.x < door.x ? -1.1 : 1.1)
            tz = frontZ
          } else {
            tx = door.x
            tz = door.z + 0.1
          }
          shrink = nearDoor < 0.3 ? 1 : 0
        } else {
          // coming out: onto the doorstep first, then on to wherever they are headed
          if (view.z < frontZ - 0.1 || view.inside > 0.3) {
            tx = door.x
            tz = frontZ + 0.1
          }
          shrink = 0
        }
        // only while someone is actually passing through, not for those settled inside
        if (nearDoor < 1.1 && (view.exiting > 0 || view.inside < 0.9)) door.open = 1
      }
      // moved by something other than walking (the Gate): jump, do not glide
      const warped = (agent.warpCount ?? 0) !== view.warpSeen
      view.warpSeen = agent.warpCount ?? 0
      view.animate(tx, tz, dt, t, warped, limit)
      if (view.stepped) {
        view.stepped = false
        const g = earGain(view.x, view.z, focus, this.earRadius)
        if (g > 0 && !agent.demon) {
          const tile = this.world.tiles[Math.floor(view.z)]?.[Math.floor(view.x)]
          audio.footstep(g, tile && tile.type === TileType.ROAD ? 'hard' : 'soft')
        }
      }
      view.setInside(shrink, dt)
      view.setSelected(agent.id === selectedId && view.inside < 0.5, t)
      // after dark everyone out of doors carries a light
      view.setLantern(night > 0.4 && !agent.demon && shrink === 0 && view.inside < 0.5, dt, t)
      anchors.push({ agent, view, buildingId, insideClosed: closed && view.inside > 0.5 })
    }

    // hand the real lights to the lanterns closest to the camera
    const lit: { view: AgentView; d: number }[] = []
    for (const v of this.views.values()) {
      if (v.carryPosition(this.tmpV)) lit.push({ view: v, d: focus ? (v.x - focus.x) ** 2 + (v.z - focus.z) ** 2 : 0 })
    }
    lit.sort((a, b) => a.d - b.d)
    this.lights.forEach((l, i) => {
      const e = lit[i]
      if (!e) {
        l.intensity = 0
        return
      }
      e.view.carryPosition(this.tmpV)
      l.position.copy(this.tmpV)
      l.color.setHex(e.view.carryColor)
      l.intensity = 2.4 * e.view.lantern * (0.9 + Math.sin(t * 11 + i * 2.1) * 0.07)
    })
    if (doors) {
      for (const d of doors.values()) {
        // swing open while someone is at the threshold, ease shut after
        const amount = smoothOpen(d, d.open > 0 ? 1 : 0, dt)
        if (d.pivot) d.pivot.rotation.y = -1.55 * amount
        const latched = doorLatched.get(d) ?? false
        if (d.open > 0 && !latched && amount < 0.5) {
          doorLatched.set(d, true)
          audio.door(true, earGain(d.x, d.z, focus, this.earRadius))
        } else if (d.open <= 0 && latched && amount < 0.12) {
          doorLatched.set(d, false)
          audio.door(false, earGain(d.x, d.z, focus, this.earRadius))
        }
        d.open = 0
      }
    }
    for (const [id, v] of this.views) {
      if (!liveIds.has(id)) {
        v.dispose()
        this.views.delete(id)
      }
    }
    const deadIds = new Set(dead.map((d) => d.id))
    for (const [id, b] of this.bodies) {
      if (!deadIds.has(id)) {
        b.removeFromParent()
        this.bodies.delete(id)
      }
    }
    return { anchors, dead }
  }

  private showBody(agent: AgentState): void {
    let b = this.bodies.get(agent.id)
    if (!b) {
      b = new THREE.Group()
      const h = hashString(agent.name)
      const corpse = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.55, 3, 6), mat(tint(COAT_COLORS[h % COAT_COLORS.length], 0.6)))
      corpse.rotation.z = Math.PI / 2
      corpse.rotation.y = (h % 7) * 0.5
      corpse.position.y = 0.16
      corpse.castShadow = true
      const head = sphere(0.1, mat(skinFor(agent.ancestry, h)), 0.38, 0.14, 0, 1)
      head.rotation.y = corpse.rotation.y
      const blood = new THREE.Mesh(this.bloodGeo, this.bloodMat)
      blood.rotation.x = -Math.PI / 2
      blood.position.y = 0.045
      b.add(blood, corpse, head)
      b.position.set(agent.position.x + 0.5, groundHeight(agent.position.x + 0.5, agent.position.y + 0.5), agent.position.y + 0.5)
      this.group.add(b)
      this.bodies.set(agent.id, b)
    }
  }
}

const openAmount = new WeakMap<DoorState, number>()
const doorLatched = new WeakMap<DoorState, boolean>()
function smoothOpen(d: DoorState, target: number, dt: number): number {
  const cur = openAmount.get(d) ?? 0
  const next = cur + (target - cur) * Math.min(1, dt * (target ? 9 : 3))
  openAmount.set(d, next)
  return next
}

function nearestDoor(doors: Map<string, DoorState> | undefined, x: number, z: number): DoorState | undefined {
  let best: DoorState | undefined
  let bd = 2.5
  for (const d of doors?.values() ?? []) {
    const dist = Math.hypot(d.x - x, d.z - z)
    if (dist < bd) {
      bd = dist
      best = d
    }
  }
  return best
}

// Everyone without a trade dresses from their name alone.
// A woman's version of an outfit: men's caps and bowlers become cloches and kerchiefs.
export function adaptOutfit(o: Outfit, female: boolean, h: number): Outfit {
  if (!female) return o
  const swap: Partial<Record<Hat, Hat>> = { fedora: 'cloche', bowler: 'cloche', flatcap: 'kerchief', broad: 'cloche' }
  const hat = swap[o.hat]
  return hat ? { ...o, hat, hatColor: o.hat === 'flatcap' ? 0xa8564a : o.hatColor } : { ...o, hat: o.hat === 'none' && (h >>> 6) % 3 === 0 ? 'cloche' : o.hat }
}

export function civilianOutfit(h: number): Outfit {
  const hats: Hat[] = ['fedora', 'flatcap', 'cloche', 'bowler', 'kerchief', 'none']
  return { hat: hats[h % hats.length], hatColor: [0x3a352f, 0x4a4036, 0x2d3a4a, 0x5a3a3a, 0x3d4a3a][(h >>> 4) % 5], prop: 'none', longCoat: (h >>> 7) % 3 === 0 }
}
