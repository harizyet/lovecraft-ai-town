import * as THREE from 'three'
import { AgentState, TileType } from '@/types'
import { World } from '@/world/World'
import { box, cyl, sphere, mat, roadWarp, standHeight, earGain } from './util'
import { kerbPosition } from './kerb'
import { audio } from '@/audio/AudioManager'

// Traffic on the village roads, of the period (the 1920s): a Model T touring car, a Ford TT flatbed
// lorry, a doctor's black coupé and a horse and cart, the last of which still outnumbers the motor on a
// country road. Drawn only: they follow the road tiles (and their bends), keep to the right, slow down
// and stop for villagers standing in the road and for whatever is in front, and leave by the edge of
// the map. Nothing in the simulation knows they exist.

type Kind = 'tourer' | 'lorry' | 'coupe' | 'cart'

interface Vehicle {
  kind: Kind
  group: THREE.Group
  wheels: THREE.Object3D[]
  wheelR: number
  legs: THREE.Object3D[]
  tx: number
  ty: number
  dx: number
  dy: number
  s: number // 0..1 along the tile it is leaving
  speed: number
  cruise: number
  yaw: number
  blockedFor: number
  honked: boolean
  hoofIdx: number
  phase: number
  px: number
  pz: number
  fx: number // unit heading
  fz: number
  lane: number
}

const BODY_COLORS = [0x15181a, 0x1d3a2e, 0x4a1a1a, 0x232c45, 0x3a3228]
const DIRS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]

const tyre = mat(0x151515, { rough: 0.95 })
const wood = mat(0x7a5a38, { rough: 0.9 })
const darkWood = mat(0x4b3724, { rough: 0.9 })
const brass = mat(0xb08a3a, { rough: 0.4, metal: 0.6 })
const canvas = mat(0x1c1b1a, { rough: 0.95 })
const glass = mat(0x9fb4b8, { rough: 0.2 })
const lamp = mat(0xfff0b8, { rough: 0.3, emissive: 0xffe9a0, emissiveIntensity: 0.6 })
const skin = mat(0xc99a7a, { rough: 0.8 })
const coat = mat(0x3b3a38, { rough: 0.9 })
const hat = mat(0x242220, { rough: 0.9 })
const hay = mat(0xc4a24a, { rough: 1 })
const crate = mat(0x8a6a3e, { rough: 0.9 })
const horseCoat = [mat(0x5a3b25, { rough: 0.9 }), mat(0x2a2522, { rough: 0.9 }), mat(0x8a6c48, { rough: 0.9 })]

function driver(x: number, y: number, z: number): THREE.Group {
  const g = new THREE.Group()
  g.add(box(0.13, 0.2, 0.16, coat, 0, 0.1, 0), sphere(0.065, skin, 0, 0.27, 0, 1), cyl(0.07, 0.085, 0.04, hat, 0, 0.34, 0, 8))
  g.position.set(x, y, z)
  return g
}

function wheel(r: number, spoked: boolean, x: number, y: number, z: number, wide = 0.05): THREE.Group {
  const pivot = new THREE.Group()
  const rim = cyl(r, r, wide, tyre, 0, 0, 0, 12)
  rim.rotation.x = Math.PI / 2
  pivot.add(rim)
  if (spoked) {
    const hub = cyl(r * 0.78, r * 0.78, wide * 1.15, wood, 0, 0, 0, 10)
    hub.rotation.x = Math.PI / 2
    pivot.add(hub)
    // a spoke across the face so the turning reads
    pivot.add(box(r * 1.5, r * 0.18, wide * 1.25, darkWood), box(r * 0.18, r * 1.5, wide * 1.25, darkWood))
  }
  pivot.position.set(x, y, z)
  return pivot
}

export class Vehicles {
  readonly group = new THREE.Group()
  private vehicles: Vehicle[] = []
  private roads = new Set<number>()
  private edges: { tx: number; ty: number; dx: number; dy: number }[] = []
  private builtFor: unknown = null
  private spawnIn = 1

  constructor(private world: World, private lowPower: boolean) {}

  // Every vehicle builds its own geometry; give it back when it is gone.
  private discard(v: Vehicle): void {
    this.group.remove(v.group)
    v.group.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose() })
  }

  private rnd(): number {
    return Math.random()
  }

  private isRoad(x: number, y: number): boolean {
    const t = this.world.tiles[y]?.[x]
    return t?.type === TileType.ROAD && !t.cobble // cars keep to the tarmac; cobbled lanes are for feet and the odd cart-track
  }

  private inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.world.width && y < this.world.height
  }

  private rebuildNetwork(): void {
    for (const v of this.vehicles) this.discard(v)
    this.vehicles = []
    this.roads.clear()
    this.edges = []
    const W = this.world.width
    const H = this.world.height
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!this.isRoad(x, y)) continue
        this.roads.add(y * W + x)
        // a road that meets the map edge is a way in or out
        if (x === 0) this.edges.push({ tx: -1, ty: y, dx: 1, dy: 0 })
        if (x === W - 1) this.edges.push({ tx: W, ty: y, dx: -1, dy: 0 })
        if (y === 0) this.edges.push({ tx: x, ty: -1, dx: 0, dy: 1 })
        if (y === H - 1) this.edges.push({ tx: x, ty: H, dx: 0, dy: -1 })
      }
    }
    this.builtFor = this.world.tiles
  }

  // Where is the middle of this lane tile, with the road's bends applied.
  private centre(tx: number, ty: number): { x: number; z: number } {
    const cx = tx + 0.5
    const cz = ty + 0.5
    if (!this.inside(tx, ty)) return { x: cx, z: cz }
    const w = roadWarp(cx, cz)
    return { x: cx + w.dx, z: cz + w.dz }
  }

  private build(kind: Kind): Vehicle {
    const g = new THREE.Group()
    const wheels: THREE.Object3D[] = []
    const legs: THREE.Object3D[] = []
    const body = mat(BODY_COLORS[Math.floor(this.rnd() * BODY_COLORS.length)], { rough: 0.5, metal: 0.25 })
    const shadowCasters: THREE.Object3D[] = []
    let wheelR = 0.14
    let cruise = 2.3

    if (kind === 'tourer' || kind === 'coupe') {
      // Model T: tall and narrow, an open body with a canvas top on thin posts, brass lamps and radiator
      wheelR = 0.15
      const chassis = box(1.0, 0.07, 0.4, mat(0x101010, { rough: 0.9 }), 0, 0.21, 0)
      const hood = box(0.38, 0.2, 0.3, body, 0.4, 0.37, 0)
      const rad = box(0.05, 0.19, 0.28, brass, 0.6, 0.36, 0)
      const cab = box(0.5, 0.2, 0.42, body, -0.12, 0.36, 0)
      g.add(chassis, hood, rad, cab)
      for (const z of [-0.2, 0.2]) {
        g.add(box(0.28, 0.03, 0.05, body, 0.38, 0.5, z * 0.7)) // fender line
        g.add(sphere(0.045, lamp, 0.63, 0.45, z * 0.6, 1))
      }
      for (const [x, z] of [[0.38, 0.26], [0.38, -0.26], [-0.38, 0.26], [-0.38, -0.26]]) g.add(box(0.34, 0.025, 0.1, mat(0x101010, { rough: 0.8 }), x, 0.31, z)) // running boards and mudguards
      g.add(box(0.03, 0.2, 0.36, glass, 0.15, 0.58, 0)) // windscreen
      if (kind === 'coupe') {
        g.add(box(0.5, 0.22, 0.4, body, -0.14, 0.57, 0)) // closed cab
        g.add(box(0.03, 0.12, 0.3, glass, 0.12, 0.58, 0))
      } else {
        g.add(box(0.5, 0.025, 0.4, canvas, -0.15, 0.78, 0)) // folded-up canvas roof
        for (const [x, z] of [[0.08, 0.17], [0.08, -0.17], [-0.38, 0.17], [-0.38, -0.17]]) g.add(box(0.02, 0.22, 0.02, brass, x, 0.67, z))
        g.add(box(0.12, 0.14, 0.36, mat(0x3a2a20, { rough: 0.9 }), -0.34, 0.5, 0)) // seat back
      }
      g.add(driver(-0.08, 0.5, 0.09))
      for (const [x, z] of [[0.38, 0.22], [0.38, -0.22], [-0.34, 0.22], [-0.34, -0.22]]) {
        const w = wheel(wheelR, true, x, wheelR, z, 0.05)
        wheels.push(w)
        g.add(w)
      }
      shadowCasters.push(cab, hood)
      cruise = kind === 'coupe' ? 2.6 : 2.3
    } else if (kind === 'lorry') {
      // Ford TT: a cab and a flatbed with slatted sides, solid tyres
      wheelR = 0.17
      cruise = 1.8
      const frame = box(1.2, 0.07, 0.42, mat(0x101010, { rough: 0.9 }), 0, 0.26, 0)
      const hood = box(0.3, 0.2, 0.3, body, 0.5, 0.42, 0)
      const cab = box(0.34, 0.34, 0.42, body, 0.2, 0.52, 0)
      const roof = box(0.4, 0.03, 0.46, body, 0.18, 0.71, 0)
      const bed = box(0.6, 0.05, 0.46, wood, -0.35, 0.33, 0)
      g.add(frame, hood, cab, roof, bed, box(0.04, 0.18, 0.28, brass, 0.66, 0.42, 0))
      for (const z of [-0.23, 0.23]) {
        g.add(box(0.6, 0.12, 0.025, darkWood, -0.35, 0.42, z))
        g.add(sphere(0.045, lamp, 0.66, 0.5, z * 0.6, 1))
      }
      g.add(box(0.025, 0.12, 0.46, darkWood, -0.65, 0.42, 0))
      g.add(box(0.28, 0.2, 0.28, crate, -0.4, 0.46, 0.04), box(0.2, 0.14, 0.2, crate, -0.18, 0.43, -0.08))
      g.add(driver(0.16, 0.5, 0.08))
      for (const [x, z] of [[0.46, 0.24], [0.46, -0.24], [-0.4, 0.24], [-0.4, -0.24]]) {
        const w = wheel(wheelR, true, x, wheelR, z, 0.07)
        wheels.push(w)
        g.add(w)
      }
      shadowCasters.push(cab, bed)
    } else {
      // a horse and cart: still the commonest thing on a country road
      cruise = 1.1
      wheelR = 0.17
      const bed = box(0.62, 0.05, 0.42, wood, -0.2, 0.34, 0)
      g.add(bed)
      for (const z of [-0.21, 0.21]) g.add(box(0.62, 0.14, 0.025, darkWood, -0.2, 0.43, z))
      g.add(box(0.025, 0.14, 0.42, darkWood, -0.51, 0.43, 0))
      g.add(box(0.45, 0.14, 0.34, this.rnd() < 0.5 ? hay : crate, -0.28, 0.47, 0))
      g.add(box(0.12, 0.12, 0.36, darkWood, 0.1, 0.4, 0)) // seat
      g.add(box(0.5, 0.025, 0.03, darkWood, 0.36, 0.33, 0.1), box(0.5, 0.025, 0.03, darkWood, 0.36, 0.33, -0.1)) // shafts
      g.add(driver(0.09, 0.42, 0))
      for (const z of [0.25, -0.25]) {
        const w = wheel(wheelR, true, -0.15, wheelR, z, 0.04)
        wheels.push(w)
        g.add(w)
      }
      // the horse
      const hc = horseCoat[Math.floor(this.rnd() * horseCoat.length)]
      const horse = new THREE.Group()
      horse.add(box(0.5, 0.2, 0.2, hc, 0, 0.45, 0), box(0.2, 0.22, 0.12, hc, 0.3, 0.55, 0), box(0.16, 0.1, 0.09, hc, 0.43, 0.66, 0))
      horse.add(box(0.18, 0.025, 0.04, darkWood, -0.28, 0.5, 0))
      horse.add(box(0.06, 0.14, 0.04, mat(0x1a1612, { rough: 1 }), -0.3, 0.42, 0)) // tail
      for (const [x, z] of [[0.18, 0.07], [0.18, -0.07], [-0.18, 0.07], [-0.18, -0.07]]) {
        const leg = new THREE.Group()
        leg.add(box(0.05, 0.34, 0.05, hc, 0, -0.17, 0))
        leg.position.set(x, 0.38, z)
        horse.add(leg)
        legs.push(leg)
      }
      horse.position.x = 0.7
      g.add(horse)
      shadowCasters.push(bed, horse)
    }
    if (!this.lowPower) for (const m of shadowCasters) m.traverse((o) => { o.castShadow = true })
    const lane = 0.36 // well inside the carriageway, leaving its sides to people on foot
    const v: Vehicle = { kind, group: g, wheels, wheelR, legs, tx: 0, ty: 0, dx: 1, dy: 0, s: 0, speed: 0, cruise, yaw: 0, blockedFor: 0, honked: false, hoofIdx: 0, phase: this.rnd() * 6, px: 0, pz: 0, fx: 1, fz: 0, lane }
    g.scale.setScalar(kind === 'cart' ? 1.4 : kind === 'lorry' ? 1.55 : 1.45) // a motor car is longer than a villager is tall, twice over
    return v
  }

  private spawn(): void {
    if (!this.edges.length) return
    const e = this.edges[Math.floor(this.rnd() * this.edges.length)]
    const r = this.rnd()
    // motor traffic is the point of the 1920s: always at least one on the road, a cart now and then
    const motorOnRoad = this.vehicles.some((x) => x.kind !== 'cart')
    const kind: Kind = !motorOnRoad ? (r < 0.5 ? 'tourer' : r < 0.75 ? 'lorry' : 'coupe') : r < 0.2 ? 'cart' : r < 0.58 ? 'tourer' : r < 0.8 ? 'lorry' : 'coupe'
    const v = this.build(kind)
    v.tx = e.tx
    v.ty = e.ty
    v.dx = e.dx
    v.dy = e.dy
    v.s = 0
    v.speed = v.cruise * 0.6
    v.yaw = -Math.atan2(v.dy, v.dx)
    v.group.rotation.y = v.yaw
    this.place(v, 0)
    this.group.add(v.group)
    this.vehicles.push(v)
  }

  private pickNext(v: Vehicle): [number, number] | null {
    const options = DIRS.filter(([dx, dy]) => !(dx === -v.dx && dy === -v.dy) && this.isRoad(v.tx + dx, v.ty + dy))
    // a road that runs off the map carries on over the edge
    const ahead: [number, number] = [v.dx, v.dy]
    if (!this.inside(v.tx + v.dx, v.ty + v.dy)) return ahead
    if (options.length === 0) return this.isRoad(v.tx - v.dx, v.ty - v.dy) ? [-v.dx, -v.dy] : null
    const straight = options.find(([dx, dy]) => dx === v.dx && dy === v.dy)
    if (straight && (options.length === 1 || this.rnd() < 0.72)) return straight
    return options[Math.floor(this.rnd() * options.length)]
  }

  private place(v: Vehicle, dt: number): void {
    const a = this.centre(v.tx, v.ty)
    const b = this.centre(v.tx + v.dx, v.ty + v.dy)
    let hx = b.x - a.x
    let hz = b.z - a.z
    const len = Math.hypot(hx, hz) || 1
    hx /= len
    hz /= len
    v.fx = hx
    v.fz = hz
    // keep to the right of the road: the right of heading (hx, hz) with z pointing down the screen
    const x = a.x + (b.x - a.x) * v.s - hz * v.lane
    const z = a.z + (b.z - a.z) * v.s + hx * v.lane
    v.px = x
    v.pz = z
    const target = -Math.atan2(hz, hx)
    let d = target - v.yaw
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    v.yaw += d * Math.min(1, dt * 7 + (dt === 0 ? 1 : 0))
    const ix = Math.max(0.1, Math.min(this.world.width - 0.1, x))
    const iz = Math.max(0.1, Math.min(this.world.height - 0.1, z))
    // sit on all four wheels: average the ground under the two axles
    const front = standHeight(ix + hx * 0.7, iz + hz * 0.7)
    const rear = standHeight(ix - hx * 0.7, iz - hz * 0.7)
    const y = (front + rear) / 2
    v.group.position.set(x, y + 0.01, z)
    v.group.rotation.set(0, v.yaw, 0)
    v.group.rotateZ(Math.atan2(front - rear, 1.4))
  }

  /** where the camera is and how far a sound carries; set by the renderer each frame */
  focus: { x: number; z: number } | undefined
  earRadius = 14

  update(dt: number, t: number, agents: AgentState[], darkness: number, weather: string, visible: boolean): void {
    let loudest = 0
    let loudSpeed = 0
    let loudHeavy = false
    if (this.world.tiles.length === 0) return
    if (this.builtFor !== this.world.tiles) this.rebuildNetwork()
    this.group.visible = visible
    if (!visible) {
      audio.engineIdle()
      return
    }

    // traffic thins at night and stops in a storm
    const calm = weather !== 'storm' && darkness < 0.72
    this.spawnIn -= dt
    const cap = this.lowPower ? 2 : 4
    if (this.spawnIn <= 0) {
      this.spawnIn = 5 + this.rnd() * 12
      if (calm && this.vehicles.length < cap) this.spawn()
    }

    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i]
      // is something in the way? a villager in the road, or a vehicle going the same way ahead
      let blocked = false
      const stopDist = 1.6 + v.speed * 0.3
      for (const a of agents) {
        if (!a.alive) continue
        // where they are drawn, so that a walker at the roadside holds nobody up. Measured on the straight
        // grid, before the road's bends: they shift the lane and its edge by slightly different amounts
        const seen = kerbPosition(this.world, a)
        const rx = seen.x - (v.tx + 0.5 + v.dx * v.s - v.dy * v.lane)
        const rz = seen.z - (v.ty + 0.5 + v.dy * v.s + v.dx * v.lane)
        const along = rx * v.dx + rz * v.dy
        const side = Math.abs(-rx * v.dy + rz * v.dx)
        if (along > 0.2 && along < stopDist + 0.5 && side < 0.44) { blocked = true; break }
      }
      if (!blocked) {
        for (const o of this.vehicles) {
          if (o === v) continue
          const rx = o.px - v.px
          const rz = o.pz - v.pz
          const along = rx * v.fx + rz * v.fz
          const side = Math.abs(-rx * v.fz + rz * v.fx)
          if (along > 0.2 && along < stopDist + 1.2 && side < 0.55) { blocked = true; break }
        }
      }
      // a villager who simply stands in the road does not hold the village up for ever
      v.blockedFor = blocked ? v.blockedFor + dt : 0
      if (!blocked) v.honked = false
      if (v.blockedFor > 14) blocked = false
      const target = blocked ? 0 : v.cruise * (weather === 'rain' || weather === 'storm' ? 0.7 : 1)
      v.speed += (target - v.speed) * Math.min(1, dt * (blocked ? 4 : 1.6))
      if (v.speed < 0.02 && target === 0) v.speed = 0

      v.s += (v.speed * dt) / 1
      while (v.s >= 1) {
        v.s -= 1
        v.tx += v.dx
        v.ty += v.dy
        if (!this.inside(v.tx, v.ty) && (v.tx < -1 || v.ty < -1 || v.tx > this.world.width || v.ty > this.world.height)) {
          v.s = 2 // drove off the map
          break
        }
        const next = this.inside(v.tx, v.ty) ? this.pickNext(v) : null
        if (!next) {
          v.s = 2
          break
        }
        v.dx = next[0]
        v.dy = next[1]
      }
      if (v.s >= 2 || (!this.inside(v.tx, v.ty) && v.s > 0.01 && this.outwards(v))) {
        this.discard(v)
        this.vehicles.splice(i, 1)
        continue
      }
      this.place(v, dt)
      // wheels turn with the distance covered, the horse's legs swing with its walk
      const spin = (v.speed * dt) / v.wheelR
      for (const w of v.wheels) w.rotation.z -= spin
      v.phase += v.speed * dt * 7
      v.legs.forEach((leg, k) => { leg.rotation.z = Math.sin(v.phase + (k % 2) * Math.PI) * 0.5 * Math.min(1, v.speed) })
      const ear = earGain(v.group.position.x, v.group.position.z, this.focus, this.earRadius)
      if (v.kind !== 'cart') {
        if (ear > loudest) { loudest = ear; loudSpeed = Math.min(1, v.speed / 2.2); loudHeavy = v.kind === 'lorry' }
        // a driver held up by a villager in the road leans on the horn
        if (v.blockedFor > 1.6 && !v.honked) {
          v.honked = true
          audio.honk(ear)
        }
      } else if (v.speed > 0.2) {
        const idx = Math.floor(v.phase / Math.PI)
        if (idx !== v.hoofIdx) {
          v.hoofIdx = idx
          audio.hoof(ear)
        }
      }
      if (v.kind !== 'cart') v.group.position.y += Math.sin(t * 28 + v.phase) * 0.004 * Math.min(1, v.speed) // the engine shakes it
      else v.group.position.y += Math.abs(Math.sin(v.phase)) * 0.012 * Math.min(1, v.speed)
    }
    if (loudest > 0.02) audio.engineNote(loudest, loudSpeed, loudHeavy)
    else audio.engineIdle()
  }

  // Off the map and still heading away.
  private outwards(v: Vehicle): boolean {
    return !this.inside(v.tx + v.dx, v.ty + v.dy) && !this.inside(v.tx, v.ty) && (v.tx < 0 ? v.dx < 0 : v.tx >= this.world.width ? v.dx > 0 : v.ty < 0 ? v.dy < 0 : v.dy > 0)
  }
}
