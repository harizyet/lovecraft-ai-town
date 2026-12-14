import * as THREE from 'three'
import { glowTexture } from './util'

// The powers the village prays to, as they show on a photographic plate. They are never in the living
// town: only a chronicle picture catches one, rising behind whatever was being photographed. There are
// five bodies, one for each of the village's own names, and one for Cthulhu; a name some cult has made up
// takes the body its words suggest, and keeps it, with its own small differences.

export type ElderForm = 'watcher' | 'lantern' | 'drowned' | 'voice' | 'sky' | 'cthulhu'

export const ELDER_HEIGHT = 6 // as built; the photographer scales it to the frame

const FORMS: ElderForm[] = ['watcher', 'lantern', 'drowned', 'voice', 'sky', 'cthulhu']
const WORDS: [RegExp, ElderForm][] = [
  [/cthulhu|r.?lyeh|great old one/i, 'cthulhu'],
  [/drown|deep|river|sea|tide|water|marsh|fathom|brine/i, 'drowned'],
  [/lantern|light|flame|fire|lamp|star|candle|ember/i, 'lantern'],
  [/voice|whisper|quiet|silen|dream|sleep|veil|hollow|nameless/i, 'voice'],
  [/sky|cloud|storm|wind|moon|heaven|wheel|above/i, 'sky'],
  [/watch|eye|see|gaze|vigil/i, 'watcher'],
]

function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

export function elderForm(name: string): ElderForm {
  return WORDS.find(([re]) => re.test(name))?.[1] ?? FORMS[hash(name.toLowerCase()) % FORMS.length]
}

type Rand = () => number

interface Palette { hide: THREE.Material; pale: THREE.Material; eye: THREE.Material; glow: number }

// Hides keep a little light of their own, or a night plate would show nothing; fog is off for the same reason.
function palette(hide: number, pale: number, eye: number, glow: number): Palette {
  const skin = (color: number): THREE.Material => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.22, roughness: 0.75, flatShading: true, fog: false, side: THREE.DoubleSide })
  return { hide: skin(hide), pale: skin(pale), eye: new THREE.MeshBasicMaterial({ color: eye, fog: false }), glow }
}

const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z)

// A limb: a tube along a curve that thins from `thick` to almost nothing (or to `tip`).
function limb(points: THREE.Vector3[], thick: number, mat: THREE.Material, tip = 0.08): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points)
  const rings = 24
  const sides = 7
  const geo = new THREE.TubeGeometry(curve, rings, thick, sides, false)
  const pos = geo.attributes.position as THREE.BufferAttribute
  const p = new THREE.Vector3()
  for (let i = 0; i <= rings; i++) {
    const centre = curve.getPointAt(i / rings)
    const k = 1 - (1 - tip) * (i / rings)
    for (let j = 0; j <= sides; j++) {
      const n = i * (sides + 1) + j
      p.fromBufferAttribute(pos, n).sub(centre).multiplyScalar(k).add(centre)
      pos.setXYZ(n, p.x, p.y, p.z)
    }
  }
  geo.computeVertexNormals()
  return new THREE.Mesh(geo, mat)
}

function lump(r: number, mat: THREE.Material, at: THREE.Vector3, sx = 1, sy = 1, sz = 1): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 2), mat)
  m.position.copy(at)
  m.scale.set(sx, sy, sz)
  return m
}

// An eye, looking forward (+z), with a slit pupil and a heavy upper lid.
function eye(r: number, p: Palette, at: THREE.Vector3): THREE.Group {
  const g = new THREE.Group()
  g.position.copy(at)
  g.add(lump(r, p.eye, v(0, 0, 0), 1, 0.7, 0.45))
  g.add(lump(r, new THREE.MeshBasicMaterial({ color: 0x050302, fog: false }), v(0, 0, r * 0.4), 0.16, 0.6, 0.2))
  const lid = new THREE.Mesh(new THREE.TorusGeometry(r * 1.02, r * 0.2, 5, 12, Math.PI), p.hide)
  lid.scale.y = 0.75
  lid.position.z = r * 0.25
  g.add(lid)
  return g
}

function aura(p: Palette, at: THREE.Vector3, size: number, opacity: number): THREE.Sprite {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: p.glow, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }))
  s.position.copy(at)
  s.scale.set(size, size, 1)
  return s
}

// Stilts, a thin neck of a body, and too many eyes.
function watcher(rand: Rand): THREE.Group {
  const g = new THREE.Group()
  const p = palette(0x1c2420, 0x55605a, 0xe8d27a, 0x7fae8a)
  g.add(aura(p, v(0, 4.4, -0.8), 5.5, 0.45))
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + rand()
    const c = Math.cos(a)
    const s = Math.sin(a)
    g.add(limb([v(0, 3.2, 0), v(c * 1.2, 3.6 + rand(), s * 0.8), v(c * 1.7, 1.8, s * 1.2), v(c * 2.1, 0, s * 1.5)], 0.17, p.hide, 0.2))
  }
  g.add(limb([v(0, 2.8, 0), v(0.25, 3.8, 0), v(-0.1, 4.7, 0.1), v(0, 5.2, 0.15)], 0.5, p.hide, 0.7))
  g.add(lump(0.85, p.hide, v(0, 5.1, 0), 1.05, 1.15, 0.8))
  g.add(eye(0.42, p, v(0, 5.25, 0.68)))
  const n = 5 + Math.floor(rand() * 4)
  for (let i = 0; i < n; i++) {
    const y = 3.4 + rand() * 2.4
    g.add(eye(0.09 + rand() * 0.09, p, v((rand() - 0.5) * 1.3, y, y > 4.4 ? 0.7 : 0.45)))
  }
  return g
}

// A drifting bell with a cold lamp in it, and lines trailing to the ground.
function lantern(rand: Rand): THREE.Group {
  const g = new THREE.Group()
  const p = palette(0x3a2a20, 0x8a7256, 0xffe2a0, 0xffb457)
  const glass = new THREE.MeshStandardMaterial({ color: 0x9c7a52, emissive: 0x6a4520, emissiveIntensity: 0.7, transparent: true, opacity: 0.55, roughness: 0.4, fog: false, side: THREE.DoubleSide, depthWrite: false })
  g.add(aura(p, v(0, 4.5, 0), 7, 0.8))
  g.add(lump(0.55, p.eye, v(0, 4.45, 0), 1, 1.3, 1))
  const bell = new THREE.Mesh(new THREE.SphereGeometry(1.6, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.62), glass)
  bell.position.y = 4.55
  g.add(bell)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    const c = Math.cos(a)
    const s = Math.sin(a)
    g.add(limb([v(0, 6.15, 0), v(c * 1.15, 5.75, s * 1.15), v(c * 1.62, 4.55, s * 1.62), v(c * 1.3, 3.8, s * 1.3)], 0.09, p.hide, 0.5))
  }
  const n = 9 + Math.floor(rand() * 5)
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2
    const r = 0.3 + rand() * 1.1
    const x = Math.cos(a) * r
    const z = Math.sin(a) * r
    g.add(limb([v(x, 4.1, z), v(x * 1.3 + rand() - 0.5, 2.8, z), v(x * 0.8 + rand() - 0.5, 1.5, z * 1.2), v(x + rand() * 1.6 - 0.8, rand() * 0.9, z)], 0.08, i % 3 ? p.hide : p.pale))
  }
  g.add(limb([v(0, 6.2, 0), v(0.1, 6.7, 0.5), v(0, 6.5, 1.4), v(0, 5.7, 1.8)], 0.11, p.hide, 0.3))
  g.add(lump(0.17, p.eye, v(0, 5.7, 1.8)))
  return g
}

// What comes up out of the water: a sunken brow, gill frills, and a beard of arms.
function drowned(rand: Rand): THREE.Group {
  const g = new THREE.Group()
  const p = palette(0x1f3330, 0x4f6b60, 0xbfe8c0, 0x3f8f86)
  g.add(aura(p, v(0, 4, -1.2), 7.5, 0.4))
  g.add(lump(1.7, p.hide, v(0, 1.3, -0.4), 1.25, 1.2, 0.9))
  g.add(lump(1.25, p.hide, v(0, 3.7, 0), 1.05, 1.25, 0.95))
  g.add(lump(0.9, p.pale, v(0, 4.55, 0.35), 1.45, 0.45, 0.9))
  for (const sx of [-1, 1]) {
    g.add(eye(0.24, p, v(sx * 0.55, 4.05, 1.1)))
    // gill frills
    for (let i = 0; i < 4; i++) {
      const y = 4.4 - i * 0.55
      g.add(limb([v(sx * 0.95, y, 0), v(sx * 1.8, y + 0.5, -0.2), v(sx * 2.3, y + 0.2 + rand() * 0.5, -0.5)], 0.16 - i * 0.02, p.pale))
    }
    // long webbed arms reaching forward
    g.add(limb([v(sx * 1.5, 2.6, -0.2), v(sx * 2.9, 3.0, 0.3), v(sx * 2.8, 1.5, 1.2), v(sx * 2.4, 0.1, 1.9)], 0.42, p.hide, 0.4))
    for (let i = 0; i < 3; i++) g.add(limb([v(sx * 2.4, 0.25, 1.8), v(sx * (2.3 + i * 0.35), 0.05, 2.5 + (1 - Math.abs(i - 1)) * 0.3)], 0.12, p.pale))
  }
  const n = 9 + Math.floor(rand() * 5)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1) - 0.5) * 1.7
    g.add(limb([v(x, 3.5, 0.85), v(x * 1.2, 2.7 - rand() * 0.4, 1.5), v(x * 1.5 + rand() - 0.5, 1.7, 1.4 + rand() * 0.5), v(x * 1.7 + rand() - 0.5, 0.6 + rand(), 2)], 0.2, i % 2 ? p.hide : p.pale))
  }
  for (let i = 0; i < 7; i++) g.add(limb([v(0, 4.9, -0.1 - i * 0.1), v((i - 3) * 0.28, 5.6 + rand() * 0.6 - Math.abs(i - 3) * 0.12, -0.35)], 0.13, p.hide))
  return g
}

// A very tall shrouded figure with nothing under the hood but a seam, and small pale hands.
function voice(rand: Rand): THREE.Group {
  const g = new THREE.Group()
  const p = palette(0x1d1a26, 0x8d8896, 0xd9d0f0, 0x8476b8)
  g.add(aura(p, v(0, 4.6, -1), 6.5, 0.45))
  const profile = [[1.5, 0], [1.05, 1.2], [0.7, 2.8], [0.85, 4.1], [0.55, 4.6], [0.65, 5.2], [0.55, 5.75], [0, 6.1]]
  const robe = new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), 18)
  const pos = robe.attributes.position as THREE.BufferAttribute
  // hanging folds
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = pos.getZ(i)
    const k = 1 + Math.sin(Math.atan2(x, z) * 9) * 0.12 * Math.max(0, 1 - pos.getY(i) / 5)
    pos.setXYZ(i, x * k, pos.getY(i), z * k)
  }
  robe.computeVertexNormals()
  g.add(new THREE.Mesh(robe, p.hide))
  g.add(lump(0.42, new THREE.MeshBasicMaterial({ color: 0x030205, fog: false }), v(0, 5.15, 0.42), 0.8, 1.2, 0.6))
  g.add(lump(0.3, p.eye, v(0, 5.1, 0.68), 0.09, 1.1, 0.15))
  const hands = 4 + Math.floor(rand() * 3)
  for (let i = 0; i < hands; i++) {
    const sx = i % 2 ? 1 : -1
    const y = 4.2 - Math.floor(i / 2) * 0.85
    const reach = 1.5 + rand() * 0.8
    const hand = v(sx * reach, y + rand() * 0.9 - 0.3, 0.9)
    g.add(limb([v(sx * 0.55, y, 0.2), v(sx * reach, y - 0.5, 0.4), hand], 0.14, p.hide, 0.45))
    for (let f = -2; f <= 2; f++) g.add(limb([hand, hand.clone().add(v(sx * 0.12 + f * 0.09, 0.3 - Math.abs(f) * 0.05, 0.12))], 0.035, p.pale, 0.3))
  }
  // a veil of thread lifting from the crown
  for (let i = 0; i < 10; i++) {
    const x = (rand() - 0.5) * 0.7
    g.add(limb([v(x * 0.4, 5.9, -0.2), v(x * 3, 6.4 + rand() * 0.3, -0.7), v(x * 5, 5.4 + rand(), -1.3)], 0.04, p.pale))
  }
  return g
}

// A wheel hung in the air, fringed with what might be wings, about a dark that looks back.
function sky(rand: Rand): THREE.Group {
  const g = new THREE.Group()
  const p = palette(0x2a2d3c, 0x767d99, 0xf2ead0, 0x93a6d8)
  const hub = v(0, 4.2, 0)
  g.add(aura(p, v(0, 4.2, -0.6), 7.5, 0.55))
  for (const [r, thick, tilt] of [[1.7, 0.2, 0], [1.15, 0.11, 0.5]]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, thick, 7, 40), p.hide)
    ring.position.copy(hub)
    ring.rotation.x = tilt
    g.add(ring)
  }
  g.add(lump(0.6, new THREE.MeshBasicMaterial({ color: 0x04040a, fog: false }), hub.clone()))
  g.add(eye(0.3, p, hub.clone().add(v(0, 0, 0.6))))
  const vanes = 11 + Math.floor(rand() * 5)
  for (let i = 0; i < vanes; i++) {
    const a = (i / vanes) * Math.PI * 2
    const at = (r: number, turn: number, z: number): THREE.Vector3 => v(Math.cos(a + turn) * r, hub.y + Math.sin(a + turn) * r, z)
    g.add(limb([at(1.75, 0, 0), at(2.4, 0.18, -0.15), at(2.7 + rand() * 0.6, 0.5, -0.4)], 0.2, i % 2 ? p.hide : p.pale))
    g.add(eye(0.09, p, at(1.7, Math.PI / vanes, 0.22)))
  }
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 0.4
    g.add(limb([v(x, 2.6, 0), v(x * 1.3 + rand() - 0.5, 1.7, 0.2), v(x * 1.2, 0.9, 0.3), v(x * 1.8 + rand() - 0.5, rand() * 0.6, 0.5)], 0.09, p.hide))
  }
  return g
}

// Squatting, as Lovecraft has him: a pulpy head all feelers, a scaly swollen body, claws before and
// behind, and long narrow wings.
function cthulhu(rand: Rand): THREE.Group {
  const g = new THREE.Group()
  const p = palette(0x24402c, 0x5c7a52, 0xff9a3c, 0x6fae62)
  g.add(aura(p, v(0, 3.8, -1.4), 8, 0.4))
  g.add(lump(1.35, p.hide, v(0, 1.75, -0.2), 1.05, 1.3, 0.85)) // belly
  g.add(lump(1.2, p.hide, v(0, 3.05, -0.1), 1.3, 0.85, 0.8)) // shoulders
  g.add(lump(0.95, p.hide, v(0, 4.3, 0.25), 1, 1.15, 0.95)) // head
  g.add(lump(0.6, p.hide, v(0, 5.0, -0.05), 1.15, 0.9, 1)) // the swelling crown
  for (const sx of [-1, 1]) {
    g.add(eye(0.17, p, v(sx * 0.42, 4.4, 1.1)))
    // haunches, shins and clawed feet
    g.add(limb([v(sx * 0.9, 1.5, -0.2), v(sx * 2.1, 2.2, 0.6), v(sx * 1.7, 0.9, 0.7), v(sx * 1.6, 0.15, 1.1)], 0.6, p.hide, 0.45))
    for (let i = -1; i <= 1; i++) g.add(limb([v(sx * 1.6, 0.2, 1.1), v(sx * 1.6 + i * 0.35, 0.3, 1.75), v(sx * 1.6 + i * 0.5, 0, 2.15)], 0.15, p.pale))
    // arms resting on the knees
    g.add(limb([v(sx * 1.35, 3.2, 0), v(sx * 2.1, 2.7, 0.6), v(sx * 1.85, 2.2, 1.1)], 0.34, p.hide, 0.6))
    for (let i = -1; i <= 1; i++) g.add(limb([v(sx * 1.85, 2.2, 1.1), v(sx * 1.85 + i * 0.25, 1.95, 1.55), v(sx * 1.85 + i * 0.3, 1.4, 1.6)], 0.11, p.pale))
    // wings: a jointed spar, its fingers, and the skin between them
    const root = v(sx * 0.8, 3.4, -0.7)
    const wrist = v(sx * 2.4, 5.5, -1.1)
    const tips = [v(sx * 4.1, 6.0, -1.2), v(sx * 3.9, 4.5, -1.2), v(sx * 3.1, 3.2, -1.1), v(sx * 1.8, 2.3, -0.9)]
    g.add(limb([root, v(sx * 1.4, 4.7, -0.9), wrist], 0.2, p.hide, 0.7))
    for (const tip of tips.slice(0, 3)) g.add(limb([wrist, wrist.clone().lerp(tip, 0.5).add(v(0, 0.15, 0)), tip], 0.1, p.hide, 0.3))
    const corners: THREE.Vector3[] = []
    for (let i = 0; i < tips.length - 1; i++) {
      const hem = tips[i].clone().lerp(tips[i + 1], 0.5).lerp(wrist, 0.22) // scalloped edge
      corners.push(wrist, tips[i], hem, wrist, hem, tips[i + 1])
    }
    corners.push(wrist, tips[3], root)
    const skin = new THREE.BufferGeometry().setFromPoints(corners)
    skin.computeVertexNormals()
    g.add(new THREE.Mesh(skin, p.hide))
  }
  const n = 11 + Math.floor(rand() * 4)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1) - 0.5) * 1.3
    const long = 1 - Math.abs(x) * 0.6
    g.add(limb([v(x * 0.8, 4.05, 0.95), v(x * 1.1, 3.3, 1.45), v(x * 1.5 + rand() * 0.6 - 0.3, 3.3 - 1.3 * long, 1.35 + rand() * 0.4), v(x * 1.8 + rand() * 0.8 - 0.4, 3.4 - 2.1 * long + rand() * 0.4, 1.8)], 0.17, i % 2 ? p.hide : p.pale))
  }
  return g
}

const BUILDERS: Record<ElderForm, (rand: Rand) => THREE.Group> = { watcher, lantern, drowned, voice, sky, cthulhu }

// Stands on y = 0, faces +z, about ELDER_HEIGHT tall.
export function buildElder(name: string): THREE.Group {
  let seed = hash(name.toLowerCase()) || 1
  const rand = (): number => (seed = (Math.imul(seed, 48271) >>> 0) % 2147483647 || 1) / 2147483647
  return BUILDERS[elderForm(name)](rand)
}

export function disposeElder(group: THREE.Group): void {
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) o.geometry.dispose()
    if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) (o.material as THREE.Material).dispose()
  })
}
