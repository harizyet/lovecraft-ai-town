import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { BuildingType, DayNightCycle, TileType, WeatherCondition } from '@/types'
import { World } from '@/world/World'
import { BuildCtx, createWallTextures } from './Buildings'
import { glowTexture, mat, tileType, roadWarp, groundHeight } from './util'
import type { EventLook } from './EventVisuals'

// Light, sky, fog, weather and the gas lamps. Everything the day/night cycle and the
// weather do to the town happens here, driven from the snapshot each frame.

const NIGHT_SKY = new THREE.Color(0x070a16)
const DAY_SKY = new THREE.Color(0x7c8c92) // pale overcast New England sky
const DUSK_SKY = new THREE.Color(0x6a5560)
const STORM_SKY = new THREE.Color(0x2c3238)
const SUN_COLD = new THREE.Color(0xf0e6d0)
const SUN_WARM = new THREE.Color(0xffa05a)
const MOON = new THREE.Color(0x7d90d8)
const CORRUPT_TINT = new THREE.Color(0x5a8a6a)
// The end state: a sunless, bruise-coloured world lit from below by its own wounds.
const VOID_SKY = new THREE.Color(0x2c1028)
const VOID_HEMI = new THREE.Color(0xa05c9c)
const VOID_GROUND = new THREE.Color(0x4e2640)
const VOID_SUN = new THREE.Color(0xd8607c)

const WEATHER: Record<WeatherCondition, { sun: number; fog: number; clouds: number; gray: number }> = {
  clear: { sun: 1, fog: 0.0075, clouds: 3, gray: 0 },
  cloudy: { sun: 0.7, fog: 0.012, clouds: 9, gray: 0.35 },
  rain: { sun: 0.48, fog: 0.017, clouds: 12, gray: 0.6 },
  storm: { sun: 0.34, fog: 0.022, clouds: 14, gray: 0.85 },
}

const smooth = (t: number): number => t * t * (3 - 2 * t)

export class Atmosphere {
  readonly ctx: BuildCtx
  readonly scene: THREE.Scene
  readonly sun: THREE.DirectionalLight
  readonly hemi: THREE.HemisphereLight
  darkness = 0
  private fog: THREE.FogExp2
  private clouds = new THREE.Group()
  private cloudCount = 0
  private cloudWeather: WeatherCondition | null = null
  private rain!: THREE.LineSegments
  private rainPos!: Float32Array
  private rainActive = false
  private rainN: number
  private bolt: THREE.Line | null = null
  private boltLife = 0
  private nextBolt = 6
  private flash = 0
  /** How far off the last bolt fell (0 overhead, 1 distant), until the renderer takes it to sound the thunder. */
  struck: number | null = null
  private lamps: { x: number; z: number; y: number; glow: THREE.Mesh; lamp: THREE.Mesh }[] = []
  private lampLights: THREE.PointLight[] = []
  private lampGroup = new THREE.Group()
  private lampTimer = 0
  private shadowSize: number
  private lastExtent = 0
  private corruption = 0
  private collapseTarget = 0
  collapse = 0 // eased 0..1: how far the world has fallen
  private embers!: THREE.Points
  private emberPos!: Float32Array
  private emberVel!: Float32Array
  private beams = new THREE.Group()
  private lampMat: THREE.MeshBasicMaterial
  readonly stars: THREE.Points

  constructor(scene: THREE.Scene, private world: World, lowPower: boolean, gl: THREE.WebGLRenderer) {
    this.scene = scene
    const pm = new THREE.PMREMGenerator(gl)
    scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environmentIntensity = 0.3
    pm.dispose()
    this.rainN = lowPower ? 1400 : 3200
    this.shadowSize = lowPower ? 512 : 2048

    this.fog = new THREE.FogExp2(0x8d9ba3, 0.01)
    scene.fog = this.fog
    scene.background = new THREE.Color(0x8d9ba3)

    this.hemi = new THREE.HemisphereLight(0xb8c8d8, 0x4a4638, 0.8)
    scene.add(this.hemi)
    this.sun = new THREE.DirectionalLight(0xffffff, 1.5)
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(this.shadowSize, this.shadowSize)
    this.sun.shadow.bias = -0.0004
    this.sun.shadow.normalBias = 0.04
    this.sun.shadow.radius = 3
    ;(this.sun.shadow as THREE.LightShadow & { intensity: number }).intensity = 0.62
    this.sun.shadow.camera.near = 1
    this.sun.shadow.camera.far = 160
    scene.add(this.sun, this.sun.target)

    const windowMat = new THREE.MeshStandardMaterial({ color: 0x2a3138, emissive: 0xffbb55, emissiveIntensity: 0.05, roughness: 0.3 })
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x23304a, emissive: 0x4f7fff, emissiveIntensity: 0.1, roughness: 0.3 })
    const greenMat = new THREE.MeshStandardMaterial({ color: 0x1f3a2a, emissive: 0x6dff8f, emissiveIntensity: 0.25, roughness: 0.3 })
    const fireMat = new THREE.MeshStandardMaterial({ color: 0x401000, emissive: 0xff6a1a, emissiveIntensity: 1.5, roughness: 0.6 })
    const sigilMat = new THREE.MeshBasicMaterial({ color: 0x9dffb5 })
    const poolMat = new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0xffb855, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 })
    this.lampMat = new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0xffd48a, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 })
    this.ctx = { windowMat, glassMat, greenMat, fireMat, sigilMat, poolMat, walls: createWallTextures() }

    // stars (only seen when the camera is tipped far back, but they make the night)
    const sp = new Float32Array(500 * 3)
    for (let i = 0; i < 500; i++) {
      const a = Math.random() * Math.PI * 2
      const e = 0.15 + Math.random() * 1.3
      sp[i * 3] = Math.cos(a) * Math.cos(e) * 380
      sp[i * 3 + 1] = Math.sin(e) * 380
      sp[i * 3 + 2] = Math.sin(a) * Math.cos(e) * 380
    }
    const sg = new THREE.BufferGeometry()
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3))
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xcfd8ff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }))
    scene.add(this.stars)

    scene.add(this.clouds)

    // rain
    this.rainPos = new Float32Array(this.rainN * 6)
    const rg = new THREE.BufferGeometry()
    rg.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3))
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xaec3dd, transparent: true, opacity: 0.45, fog: false }))
    this.rain.frustumCulled = false
    this.rain.visible = false
    scene.add(this.rain)

    // Embers and ash: drift up from the wounded ground once the world is failing.
    const EN = lowPower ? 350 : 900
    this.emberPos = new Float32Array(EN * 3)
    this.emberVel = new Float32Array(EN * 3)
    const eg = new THREE.BufferGeometry()
    eg.setAttribute('position', new THREE.BufferAttribute(this.emberPos, 3))
    const ec = new Float32Array(EN * 3)
    for (let i = 0; i < EN; i++) {
      const hot = Math.random() < 0.55
      ec[i * 3] = hot ? 1 : 0.72
      ec[i * 3 + 1] = hot ? 0.42 : 0.22
      ec[i * 3 + 2] = hot ? 0.18 : 1
    }
    eg.setAttribute('color', new THREE.BufferAttribute(ec, 3))
    this.embers = new THREE.Points(eg, new THREE.PointsMaterial({ size: 0.16, sizeAttenuation: true, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, map: glowTexture() }))
    this.embers.frustumCulled = false
    this.embers.visible = false
    scene.add(this.embers)

    // Columns of violet light standing in the ruptures.
    const beamMat = new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0xb060ff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false })
    for (let i = 0; i < 7; i++) {
      const h = 16 + Math.random() * 10
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.18 + Math.random() * 0.2, 0.55 + Math.random() * 0.4, h, 10, 1, true), beamMat.clone())
      col.position.set(4 + Math.random() * (world.width - 8), h / 2 - 0.5, 4 + Math.random() * (world.height - 8))
      col.userData.phase = Math.random() * 6
      this.beams.add(col)
    }
    this.beams.visible = false
    scene.add(this.beams)

    this.lampLightCount = lowPower ? 2 : 6
    scene.add(this.lampGroup)
  }

  private lampLightCount: number

  posts: { x: number; z: number }[] = [] // where the street lamps stand, for the photographer

  // Called once the map exists (and again if it is regenerated).
  placeLamps(): void {
    for (const l of this.lampLights) this.lampGroup.remove(l)
    this.lampLights = []
    this.lampGroup.clear()
    this.lamps = []
    this.posts = []
    this.buildLamps(this.lampLightCount)
  }

  private buildLamps(lightCount: number): void {
    const spacing = 9
    const placed: { x: number; z: number }[] = []
    const iron = mat(0x1d201f, { metal: 0.6, rough: 0.5 })
    for (let y = 0; y < this.world.height; y++) {
      for (let x = 0; x < this.world.width; x++) {
        if (tileType(this.world, x, y) !== TileType.ROAD) continue
        const cx = x + 0.5
        const cz = y + 0.5
        if (placed.some((p) => (p.x - cx) ** 2 + (p.z - cz) ** 2 < spacing * spacing)) continue
        // stand on the verge, not in the carriageway
        let ox = 0
        let oz = 0
        // beside the motor road the posts stand back, behind the walkers
        const verge = this.world.tiles[y][x].cobble ? 0.45 : 1.2
        if (tileType(this.world, x + 1, y) !== TileType.ROAD) ox = verge
        else if (tileType(this.world, x - 1, y) !== TileType.ROAD) ox = -verge
        else if (tileType(this.world, x, y + 1) !== TileType.ROAD) oz = verge
        else if (tileType(this.world, x, y - 1) !== TileType.ROAD) oz = -verge
        const rw = roadWarp(cx + ox, cz + oz)
        const lx = cx + ox + rw.dx
        const lz = cz + oz + rw.dz
      this.posts.push({ x: lx, z: lz })
        placed.push({ x: cx, z: cz })
        const p = new THREE.Group()
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 1.1, 6), iron)
        post.position.y = 0.55
        post.castShadow = true
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.18, 6), iron)
        base.position.y = 0.09
        const lampBody = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.2, 0.15), this.ctx.windowMat)
        lampBody.position.y = 1.2
        const cap = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.12, 4), iron)
        cap.position.y = 1.36
        cap.rotation.y = Math.PI / 4
        p.add(post, base, lampBody, cap)
        const gy = groundHeight(lx, lz)
        p.position.set(lx, gy, lz)
        this.lampGroup.add(p)
        const glow = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 4.2), this.lampMat)
        glow.rotation.x = -Math.PI / 2
        glow.position.set(lx, gy + 0.06, lz)
        glow.renderOrder = 2
        this.lampGroup.add(glow)
        this.lamps.push({ x: lx, z: lz, y: gy, glow, lamp: lampBody })
      }
    }
    // The posts in the town square (modelled with the square, see Buildings) join the street lamps:
    // the same ground glow, and the same pool of real lights for whichever are nearest the camera.
    for (const b of this.world.buildings.values()) {
      if (b.type !== BuildingType.TOWN_SQUARE) continue
      const W = b.size.x
      const D = b.size.y
      const cx = b.position.x + W / 2
      const cz = b.position.y + D / 2
      const baseY = groundHeight(cx, cz)
      for (const [dx, dz] of [[-W / 2 + 0.5, -D / 2 + 0.5], [W / 2 - 0.5, -D / 2 + 0.5], [-W / 2 + 0.5, D / 2 - 0.5], [W / 2 - 0.5, D / 2 - 0.5]]) {
        const glow = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 4.2), this.lampMat)
        glow.rotation.x = -Math.PI / 2
        glow.position.set(cx + dx, baseY + 0.1, cz + dz)
        glow.renderOrder = 2
        this.lampGroup.add(glow)
        this.lamps.push({ x: cx + dx, z: cz + dz, y: baseY - 0.1, glow, lamp: glow })
      }
    }
    for (let i = 0; i < lightCount; i++) {
      const l = new THREE.PointLight(0xffc873, 0, 7, 1.6)
      l.position.set(0, 1.3, 0)
      this.lampLights.push(l)
      this.lampGroup.add(l)
    }
  }

  setCorruption(level: number): void {
    this.corruption = level
  }

  setCollapse(level: number): void {
    this.collapseTarget = level
  }

  private ensureClouds(weather: WeatherCondition, mapW: number, mapH: number): void {
    if (this.cloudWeather === weather) return
    this.cloudWeather = weather
    this.clouds.clear()
    const n = WEATHER[weather].clouds
    this.cloudCount = n
    // Invisible casters: they only throw moving shadows across the town.
    const m = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })
    for (let i = 0; i < n; i++) {
      const c = new THREE.Group()
      const puffs = 4 + Math.floor(Math.random() * 3)
      for (let p = 0; p < puffs; p++) {
        const s = new THREE.Mesh(new THREE.IcosahedronGeometry(1.6 + Math.random() * 2.2, 1), m)
        s.position.set((p - puffs / 2) * 3.2 + Math.random() * 2, Math.random() * 1.5, (Math.random() - 0.5) * 4)
        s.scale.y = 0.45
        s.castShadow = true
        c.add(s)
      }
      const span = mapW + 80
      c.position.set(-40 + (span / n) * i + Math.random() * 10, 17 + Math.random() * 3, Math.random() * (mapH + 20) - 10)
      c.userData.speed = 0.5 + Math.random() * 0.8
      this.clouds.add(c)
    }
  }

  update(dt: number, t: number, focus: THREE.Vector3, extentTiles: number, dayNight: DayNightCycle, weather: WeatherCondition, cameraYaw = 0, look?: EventLook): void {
    void cameraYaw
    const W = WEATHER[weather]
    const b = Math.max(0, Math.min(1, (dayNight.brightness - 0.2) / 0.8)) // game range is 0.2 (night) .. 1 (day)
    this.darkness = 1 - b
    const hour = dayNight.hour + dayNight.minute / 60
    const dayT = Math.max(0, Math.min(1, (hour - 5.5) / 13))
    const angle = dayT * Math.PI
    const elevation = Math.sin(angle)
    const dusk = 1 - smooth(Math.min(1, elevation * 3.2)) // 1 near the horizon

    // ---- sky, fog, light colours ----
    const sky = DAY_SKY.clone().lerp(DUSK_SKY, dusk * 0.8 * (b > 0.15 ? 1 : 0)).lerp(NIGHT_SKY, smooth(1 - b))
    sky.lerp(STORM_SKY, W.gray * 0.8 * b)
    const stormGray = new THREE.Color(0x5b646a).lerp(NIGHT_SKY, 1 - b)
    sky.lerp(stormGray, W.gray * 0.25)
    sky.lerp(CORRUPT_TINT.clone().multiplyScalar(0.55 * (0.4 + b * 0.6)), this.corruption * 0.35)
    ;(this.scene.background as THREE.Color).copy(sky)
    this.fog.color.copy(sky)
    this.fog.density = W.fog * (1 + this.darkness * 0.35) * (1 + this.corruption * 0.35)

    this.flash = Math.max(0, this.flash - dt * 4)
    const f = this.flash

    const dayLight = smooth(b)
    this.hemi.color.set(0xbdcbd6).lerp(new THREE.Color(0x2e3d72), 1 - dayLight)
    this.hemi.groundColor.set(0x4d4a3e).lerp(new THREE.Color(0x0e1224), 1 - dayLight)
    this.hemi.intensity = (0.5 + dayLight * 0.55) * (1 - W.gray * 0.15) + f * 1.6
    this.scene.environmentIntensity = 0.12 + dayLight * 0.4 + f * 0.8

    // ---- a world event in force: fog, light and sky take its colour ----
    if (look && look.level > 0.002) {
      const k = look.level
      sky.lerp(look.fogColor, k * 0.55 * (0.35 + b * 0.65))
      ;(this.scene.background as THREE.Color).copy(sky)
      this.fog.color.copy(sky)
      this.fog.density *= look.fogMul
      this.hemi.color.lerp(look.hemiTint, k * 0.4)
    }

    // ---- collapse: the world's end state ----
    this.collapse += (this.collapseTarget - this.collapse) * Math.min(1, dt * 0.7)
    const cl = this.collapse
    if (cl > 0.002) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 0.9) * Math.sin(t * 0.37 + 1)
      const hemiBlend = cl * (0.85 + 0.15 * pulse)
      this.hemi.color.lerp(VOID_HEMI, hemiBlend)
      this.hemi.groundColor.lerp(VOID_GROUND, hemiBlend)
      // The end of the world is dim and strange, never black: whatever the hour or the weather, the
      // wounds in the land give off enough light to see the village by.
      this.hemi.intensity = this.hemi.intensity * (1 - cl * 0.05) + cl * (0.6 + this.darkness * 1.5)
      this.scene.environmentIntensity = this.scene.environmentIntensity * (1 - cl * 0.5) + cl * 0.35
      sky.lerp(VOID_SKY, Math.min(1, cl * 1.05))
      ;(this.scene.background as THREE.Color).copy(sky)
      this.fog.color.copy(sky)
      // Corruption and collapse each thicken the fog, and on top of a storm that buries everything
      // past a few tiles: at the end it is capped, so the village stays readable.
      this.fog.density = Math.min(this.fog.density, 0.0075 + (1 - cl) * 0.02)
    }

    const sunPos = new THREE.Vector3(Math.cos(angle) * 36, Math.max(0.15, elevation) * 24 + 3, 26)
    const moonPos = new THREE.Vector3(-22, 36, 16)
    const useSun = b > 0.28
    const lightDir = (useSun ? sunPos : moonPos).clone().normalize()
    if (useSun) {
      this.sun.color.copy(SUN_COLD).lerp(SUN_WARM, dusk * 0.9)
      this.sun.intensity = (0.6 + elevation * 2.3) * W.sun * Math.min(1, (b - 0.28) * 4) + f * 2
    } else {
      this.sun.color.copy(MOON)
      this.sun.intensity = (0.4 + (0.28 - b) * 0.9) * (1 - W.gray * 0.5) + f * 2
    }
    if (look && look.level > 0.002) {
      this.sun.color.lerp(look.sunTint, look.level * 0.55)
      this.sun.intensity *= look.sunMul
    }
    // a black sun: what light is left is thin and the colour of a wound
    this.sun.color.lerp(VOID_SUN, cl * 0.9)
    this.sun.intensity = this.sun.intensity * (1 - cl * 0.35) + cl * 1.3 * this.darkness

    // ---- shadow rig follows the camera focus, snapped to shadow-map texels ----
    const E = Math.max(10, Math.min(40, extentTiles))
    if (Math.abs(E - this.lastExtent) > 0.5) {
      const c = this.sun.shadow.camera
      c.left = -E
      c.right = E
      c.top = E
      c.bottom = -E
      c.updateProjectionMatrix()
      this.lastExtent = E
    }
    const up = Math.abs(lightDir.y) > 0.99 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0)
    const right = new THREE.Vector3().crossVectors(up, lightDir).normalize()
    const lup = new THREE.Vector3().crossVectors(lightDir, right)
    const texel = (2 * E) / this.shadowSize
    const a = focus.dot(right)
    const bb = focus.dot(lup)
    const snapped = focus.clone().addScaledVector(right, Math.round(a / texel) * texel - a).addScaledVector(lup, Math.round(bb / texel) * texel - bb)
    snapped.y = 0
    this.sun.target.position.copy(snapped)
    this.sun.position.copy(snapped).addScaledVector(lightDir, 70)
    this.sun.target.updateMatrixWorld()

    // ---- windows, lamps, fires ----
    const flicker = 0.92 + Math.sin(t * 11) * 0.05 + Math.sin(t * 23.7) * 0.03
    const lit = Math.max(0, this.darkness * 1.15 - 0.05 + W.gray * 0.25 * b)
    this.ctx.windowMat.emissiveIntensity = 0.04 + lit * 2.2
    this.ctx.glassMat.emissiveIntensity = 0.12 + lit * 1.6
    this.ctx.greenMat.emissiveIntensity = 0.3 + lit * 1.4
    this.ctx.fireMat.emissiveIntensity = (1.4 + lit * 1.2) * flicker
    this.ctx.poolMat.opacity = Math.min(0.8, lit * 0.8)
    this.lampMat.opacity = Math.min(0.75, lit * 0.8)
    ;(this.stars.material as THREE.PointsMaterial).opacity = Math.max(0, (this.darkness - 0.45) * 1.6) * (1 - W.gray)

    // closest lamps get real lights
    this.lampTimer -= dt
    if (this.lampTimer <= 0) {
      this.lampTimer = 0.25
      const sorted = [...this.lamps].sort((p, q) => (p.x - focus.x) ** 2 + (p.z - focus.z) ** 2 - ((q.x - focus.x) ** 2 + (q.z - focus.z) ** 2))
      this.lampLights.forEach((l, i) => {
        const lamp = sorted[i]
        if (lamp) l.position.set(lamp.x, lamp.y + 1.3, lamp.z)
      })
    }
    const lampI = Math.max(Math.min(1, lit), cl * 0.8) * 5.5 * flicker
    for (const l of this.lampLights) {
      l.intensity = lampI
      l.color.setHex(0xffc873).lerp(VOID_HEMI.clone().multiplyScalar(1.6), cl)
    }

    // ---- embers and light columns ----
    this.embers.visible = cl > 0.12
    this.beams.visible = cl > 0.3
    if (this.embers.visible) {
      const Eh2 = Math.max(14, extentTiles * 0.85)
      const pos = this.emberPos
      const vel = this.emberVel
      const n = pos.length / 3
      if (!vel[1]) {
        for (let i = 0; i < n; i++) {
          vel[i * 3] = (Math.random() - 0.5) * 0.4
          vel[i * 3 + 1] = 0.35 + Math.random() * 0.9
          vel[i * 3 + 2] = (Math.random() - 0.5) * 0.4
          pos[i * 3] = focus.x + (Math.random() * 2 - 1) * Eh2
          pos[i * 3 + 1] = Math.random() * 14
          pos[i * 3 + 2] = focus.z + (Math.random() * 2 - 1) * Eh2
        }
      }
      for (let i = 0; i < n; i++) {
        const o = i * 3
        pos[o] += (vel[o] + Math.sin(t * 0.7 + i) * 0.25) * dt
        pos[o + 1] += vel[o + 1] * dt
        pos[o + 2] += (vel[o + 2] + Math.cos(t * 0.6 + i * 1.3) * 0.25) * dt
        if (pos[o + 1] > 15) pos[o + 1] = groundHeight(pos[o], pos[o + 2])
        if (pos[o] > focus.x + Eh2) pos[o] -= 2 * Eh2
        else if (pos[o] < focus.x - Eh2) pos[o] += 2 * Eh2
        if (pos[o + 2] > focus.z + Eh2) pos[o + 2] -= 2 * Eh2
        else if (pos[o + 2] < focus.z - Eh2) pos[o + 2] += 2 * Eh2
      }
      this.embers.geometry.getAttribute('position').needsUpdate = true
      ;(this.embers.material as THREE.PointsMaterial).opacity = Math.min(0.9, cl * 1.1)
    }
    if (this.beams.visible) {
      for (const b of this.beams.children) {
        const m = b as THREE.Mesh
        const k = 0.55 + 0.45 * Math.sin(t * 1.3 + (m.userData.phase as number))
        ;(m.material as THREE.MeshBasicMaterial).opacity = Math.min(0.5, (cl - 0.3) * 0.9) * k
      }
    }

    // ---- cloud shadows ----
    this.ensureClouds(weather, this.world.width, this.world.height)
    for (const c of this.clouds.children) {
      c.position.x += (c.userData.speed as number) * dt
      if (c.position.x > this.world.width + 40) c.position.x = -40
    }

    // ---- rain ----
    const raining = weather === 'rain' || weather === 'storm'
    this.rain.visible = raining
    if (raining) {
      const Eh = Math.max(14, extentTiles * 0.8)
      const speed = weather === 'storm' ? 34 : 26
      const wind = weather === 'storm' ? 9 : 4
      const len = 0.9
      const p = this.rainPos
      if (!this.rainActive) {
        for (let i = 0; i < this.rainN; i++) {
          const o = i * 6
          p[o] = focus.x + (Math.random() * 2 - 1) * Eh
          p[o + 1] = Math.random() * 24
          p[o + 2] = focus.z + (Math.random() * 2 - 1) * Eh
        }
        this.rainActive = true
      }
      const count = weather === 'storm' ? this.rainN : Math.floor(this.rainN * 0.65)
      for (let i = 0; i < this.rainN; i++) {
        const o = i * 6
        if (i >= count) {
          p[o + 1] = p[o + 4] = -50
          continue
        }
        p[o] += wind * dt
        p[o + 1] -= speed * dt
        if (p[o + 1] < 0) {
          p[o + 1] = 22 + Math.random() * 3
          p[o] = focus.x + (Math.random() * 2 - 1) * Eh
          p[o + 2] = focus.z + (Math.random() * 2 - 1) * Eh
        }
        if (p[o] > focus.x + Eh) p[o] -= 2 * Eh
        else if (p[o] < focus.x - Eh) p[o] += 2 * Eh
        if (p[o + 2] > focus.z + Eh) p[o + 2] -= 2 * Eh
        else if (p[o + 2] < focus.z - Eh) p[o + 2] += 2 * Eh
        p[o + 3] = p[o] - (wind / speed) * len
        p[o + 4] = p[o + 1] + len
        p[o + 5] = p[o + 2]
      }
      this.rain.geometry.getAttribute('position').needsUpdate = true
      ;(this.rain.material as THREE.LineBasicMaterial).opacity = 0.3 + this.darkness * 0.1
    } else this.rainActive = false

    // ---- lightning ----
    if (weather === 'storm' || cl > 0.6) {
      this.nextBolt -= dt * (cl > 0.6 ? 2.2 : 1)
      if (this.nextBolt <= 0) {
        this.nextBolt = 5 + Math.random() * 11
        this.flash = 1
        this.strike(focus, Eh(extentTiles))
        setTimeout(() => (this.flash = Math.max(this.flash, 0.8)), 120)
      }
    }
    if (this.bolt) {
      this.boltLife -= dt
      if (this.boltLife <= 0) {
        this.scene.remove(this.bolt)
        this.bolt.geometry.dispose()
        this.bolt = null
      } else (this.bolt.material as THREE.LineBasicMaterial).opacity = Math.min(1, this.boltLife * 8)
    }
  }

  private strike(focus: THREE.Vector3, E: number): void {
    const x = focus.x + (Math.random() * 2 - 1) * E * 0.6
    const z = focus.z + (Math.random() * 2 - 1) * E * 0.6
    this.struck = Math.min(1, Math.hypot(x - focus.x, z - focus.z) / (E * 0.85))
    const pts: THREE.Vector3[] = []
    let px = x
    let pz = z
    for (let y = 26; y >= 0; y -= 2.2) {
      px += (Math.random() - 0.5) * 1.6
      pz += (Math.random() - 0.5) * 1.6
      pts.push(new THREE.Vector3(px, y, pz))
    }
    const g = new THREE.BufferGeometry().setFromPoints(pts)
    this.bolt = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xe8f0ff, transparent: true, fog: false }))
    this.boltLife = 0.22
    if (this.collapse > 0.6) (this.bolt.material as THREE.LineBasicMaterial).color.setHex(0xd488ff)
    this.scene.add(this.bolt)
  }
}

function Eh(extent: number): number {
  return Math.max(14, extent)
}
