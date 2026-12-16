import { audio } from '@/audio/AudioManager'
import * as THREE from 'three'
import { applyToonShading } from './toonShading'
import { AgentState, DayNightCycle, IllustrationShot, SimulationConfig, Vector2, WeatherState } from '@/types'
import { World } from '@/world/World'
import { Camera } from '@/rendering/Camera'
import type { GameRenderer, TownSceneSimulationState } from '@/rendering/Renderer'
import { Terrain } from './Terrain'
import { Atmosphere } from './Atmosphere'
import { buildBuilding, BuildingView } from './Buildings'
import { buildRuin, RuinView } from './Ruins'
import { buildStructure, StructureView } from './Structures'
import { buildElder, disposeElder, ELDER_HEIGHT } from './ElderBeings'
import { doorOf } from '@/utils/AStarPathfinder'
import { placeShotCamera } from './shotCamera'
import { AgentsLayer, DoorState } from './Agents'
import { groundHeight } from './util'
import { EventVisuals, WorldEventKind } from './EventVisuals'
import { developPlate } from '@/rendering/ChronicleImages'
import { Wetness } from './Wetness'
import { Vehicles } from './Vehicles'
import { showRendererNotice } from '@/rendering/RendererNotice'
import { Labels } from './Labels'
import { glowTexture } from './util'

// The 3D town: a tilted-camera diorama built from procedural low-poly geometry. It
// answers the same render() call as the 2D renderer and, through Camera's projector
// hook, the same screen<->map questions, so input and the simulation are unchanged.

const FOV = 28
const PITCH = (54 * Math.PI) / 180

interface RelicView { group: THREE.Group; glow: THREE.Sprite; book: THREE.Mesh }

export class Renderer3D implements GameRenderer {
  readonly canvas: HTMLCanvasElement
  private gl: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private cam = new THREE.PerspectiveCamera(FOV, 1, 0.5, 2000)
  terrain: Terrain | null = null
  private builtFor: unknown = null
  private atmosphere: Atmosphere
  private agentsLayer: AgentsLayer
  private labels: Labels
  private buildings = new Map<string, BuildingView & { id: string }>()
  private structures = new Map<string, StructureView>()
  private ruins = new Map<string, RuinView>()
  private buildingGroup = new THREE.Group()
  private relics = new Map<string, RelicView>()
  private preview: THREE.Group
  private snapshot: { agents: AgentState[]; dayNight: DayNightCycle; weather: WeatherState; simulation: TownSceneSimulationState } | null = null
  private selectedId: string | undefined
  private tile: number
  private width = 1
  private height = 1
  private last = performance.now()
  private raf = 0
  private raycaster = new THREE.Raycaster()
  private lowPower: boolean
  private focus = new THREE.Vector3()
  private eventVis!: EventVisuals
  private wetness!: Wetness
  private vehicles!: Vehicles
  private focusY = 0 // eased ground height under the camera target
  private seatedVersion = -1
  private tmp = new THREE.Vector3()
  private captureQueue: { shot: IllustrationShot; resolve: (url: string | null) => void }[] = []

  constructor(container: HTMLElement, private world: World, private camera: Camera, config: SimulationConfig) {
    this.tile = config.tileSize
    // `plain` is the retry after the full renderer failed to start: the simplest settings there are.
    const plain = !!(window as unknown as { __r3dPlain?: boolean }).__r3dPlain
    this.lowPower = plain || window.matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).get('lowpower') === '1'
    // Shadows cost the most graphics memory and time; phones draw without them unless asked (?shadows=1).
    const shadowParam = new URLSearchParams(location.search).get('shadows')
    const shadows = !plain && (shadowParam === '1' || (shadowParam !== '0' && !this.lowPower))

    this.gl = new THREE.WebGLRenderer({ antialias: !this.lowPower, powerPreference: plain ? 'default' : 'high-performance', preserveDrawingBuffer: new URLSearchParams(location.search).get('capture') === '1' })
    // A shader that fails to compile draws nothing, silently. Tell the player and remember it, so
    // the next visit goes straight to the 2D map instead of a black screen.
    this.gl.debug.onShaderError = (gl, program, vertexShader, fragmentShader) => {
      const log = (gl.getShaderInfoLog(fragmentShader) || gl.getShaderInfoLog(vertexShader) || gl.getProgramInfoLog(program) || '').split('\n')[0]
      try {
        sessionStorage.setItem('r3dFailed', '1')
      } catch {
        // ignore
      }
      showRendererNotice(`The 3D view hit a graphics error on this device (${log.slice(0, 140)}). Reload to use the 2D map.`)
    }
    this.canvas = this.gl.domElement
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      showRendererNotice('The graphics context was lost (the device ran out of graphics memory). Reload the page to continue.')
    })
    this.gl.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.lowPower ? 1.25 : 2))
    applyToonShading()
    this.gl.shadowMap.enabled = shadows
    this.gl.shadowMap.type = THREE.PCFSoftShadowMap
    this.gl.toneMapping = THREE.ACESFilmicToneMapping
    this.gl.toneMappingExposure = 1.02
    this.gl.outputColorSpace = THREE.SRGBColorSpace
    this.canvas.id = 'gameCanvas'
    container.appendChild(this.canvas)

    this.atmosphere = new Atmosphere(this.scene, world, this.lowPower, this.gl)
    this.atmosphere.sun.castShadow = shadows
    this.agentsLayer = new AgentsLayer(world, this.lowPower)
    this.eventVis = new EventVisuals(this.scene, this.lowPower)
    this.wetness = new Wetness(this.scene, this.lowPower)
    this.vehicles = new Vehicles(world, this.lowPower)
    this.scene.add(this.buildingGroup, this.agentsLayer.group, this.vehicles.group)
    this.labels = new Labels(container)

    // relic placement preview (a red ghost tile)
    this.preview = new THREE.Group()
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xff2a2a, transparent: true, opacity: 0.4, depthWrite: false }))
    quad.rotation.x = -Math.PI / 2
    quad.position.y = 0.08
    this.preview.add(quad)
    this.preview.visible = false
    this.scene.add(this.preview)

    camera.setProjector({
      worldToScreen: (x, y, w, h) => this.worldToScreen(x, y, w, h),
      screenToWorld: (x, y, w, h) => this.screenToWorld(x, y, w, h),
      panScaleY: 1 / Math.sin(PITCH),
    })

    if (new URLSearchParams(location.search).get('capture') === '1') Object.assign(window, { __r3d: this, __cam: camera, __world: world })

    this.resize()
    window.addEventListener('resize', () => this.resize())
    this.frame = this.frame.bind(this)
    this.raf = requestAnimationFrame(this.frame)
  }

  private resize(): void {
    this.width = window.innerWidth
    this.height = window.innerHeight
    this.gl.setSize(this.width, this.height)
    this.cam.aspect = this.width / this.height
    this.cam.updateProjectionMatrix()
  }

  setSelectedAgent(id: string | undefined): void {
    this.selectedId = id
  }

  render(agents: AgentState[], dayNight: DayNightCycle, weather: WeatherState, simulation: TownSceneSimulationState): void {
    this.snapshot = { agents, dayNight, weather, simulation }
  }

  // ---- camera rig ----
  private syncCamera(): void {
    const c = this.camera
    const tx = c.position.x / this.tile
    const tz = c.position.y / this.tile
    const visibleTilesY = this.height / (c.zoom * this.tile)
    const d = visibleTilesY / (2 * Math.tan((FOV * Math.PI) / 360))
    const gy = this.focusY
    this.cam.position.set(tx, gy + Math.sin(PITCH) * d, tz + Math.cos(PITCH) * d)
    this.cam.lookAt(tx, gy, tz)
    this.cam.updateMatrixWorld()
    this.cam.updateProjectionMatrix()
    this.focus.set(tx, gy, tz)
  }

  private worldToScreen(wx: number, wy: number, cw: number, ch: number): Vector2 {
    this.syncCamera()
    const gx = wx / this.tile
    const gz = wy / this.tile
    this.tmp.set(gx, groundHeight(gx, gz), gz).project(this.cam)
    return { x: ((this.tmp.x + 1) / 2) * cw, y: ((1 - this.tmp.y) / 2) * ch }
  }

  private screenToWorld(sx: number, sy: number, cw: number, ch: number): Vector2 {
    this.syncCamera()
    const ndc = new THREE.Vector3((sx / cw) * 2 - 1, -(sy / ch) * 2 + 1, 0.5).unproject(this.cam)
    const dir = ndc.sub(this.cam.position).normalize()
    // Intersect the ray with the ground: start from the focus height and refine, since the
    // ground is no longer a flat plane.
    let level = this.focusY
    let hit = new THREE.Vector3()
    for (let i = 0; i < 4; i++) {
      const t = dir.y === 0 ? 0 : (level - this.cam.position.y) / dir.y
      hit = this.cam.position.clone().addScaledVector(dir, t)
      level = groundHeight(hit.x, hit.z)
    }
    return { x: hit.x * this.tile, y: hit.z * this.tile }
  }

  pickAgentId(clientX: number, clientY: number): string | undefined {
    this.syncCamera()
    const ndc = new THREE.Vector2((clientX / this.width) * 2 - 1, -(clientY / this.height) * 2 + 1)
    this.raycaster.setFromCamera(ndc, this.cam)
    const hits = this.raycaster.intersectObjects(this.agentsLayer.group.children, true)
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object
      while (o) {
        const id = o.userData.agentId as string | undefined
        if (id) {
          const v = this.agentsLayer.views.get(id)
          if (v && v.inside < 0.5) return id
          break
        }
        o = o.parent
      }
    }
    return undefined
  }

  // ---- frame ----
  private frame(now: number): void {
    this.raf = requestAnimationFrame(this.frame)
    const dt = Math.min(0.1, (now - this.last) / 1000)
    this.last = now
    const t = now / 1000
    if (this.captureQueue.length) this.runCapture(this.captureQueue.shift()!, t)
    this.syncCamera()
    this.syncWorld()
    this.syncBuildings()
    this.seatOnGround()

    const snap = this.snapshot
    if (snap) {
      const visibleTiles = Math.max(this.width, this.height) / (this.camera.zoom * this.tile)
      this.terrain?.update(t, this.atmosphere.darkness, snap.weather.condition === 'storm' ? 1 : 0)
      let corrupt = 0
      let count = 0
      for (const row of this.world.tiles) for (const tile of row) if (tile.corruption) { corrupt += tile.corruption; count++ }
      this.atmosphere.setCorruption(Math.min(1, corrupt / 250))
      // Collapse is about how much of the whole world has fallen, not a hot spot: it needs
      // the average tile to be well over a third corrupted before it begins.
      const meanCorruption = corrupt / Math.max(1, this.world.width * this.world.height)
      const collapse = Math.max(0, Math.min(1, (meanCorruption - 0.3) / 0.6))
      this.atmosphere.setCollapse(collapse * collapse * (3 - 2 * collapse))
      this.terrain?.setCollapse(this.atmosphere.collapse)
      this.applyCollapseLook(this.atmosphere.collapse)
      void count
      const ev = snap.simulation.worldEvent ?? null
      this.eventVis.setEvent((ev?.kind as WorldEventKind | undefined) ?? null, ev?.level ?? 0, ev?.site)
      this.eventVis.update(dt, t, this.focus, visibleTiles * 0.62)
      this.terrain?.setEvent(this.eventVis.look.kind, this.eventVis.look.level)
      this.terrain?.setDetail(visibleTiles)
      this.wetness.update(dt, t, snap.weather.condition, this.focus, visibleTiles * 0.62)
      this.terrain?.setWet(this.wetness.wet, this.wetness.puddle)
      // only bolts seen on screen are heard: photographs run the weather too
      this.atmosphere.struck = null
      this.atmosphere.update(dt, t, this.focus, visibleTiles * 0.62, snap.dayNight, snap.weather.condition, 0, this.eventVis.look)
      if (this.atmosphere.struck !== null) audio.thunder(this.atmosphere.struck)
      // at the end of the world the night is still dim, but exposure is lifted so it is never lost
      this.gl.toneMappingExposure = 1.02 * (1 + this.atmosphere.collapse * 0.9 * this.atmosphere.darkness)
      const ear = Math.min(18, Math.max(7, visibleTiles * 0.45))
      this.vehicles.focus = this.focus
      this.vehicles.earRadius = ear
      this.agentsLayer.earRadius = ear
      const { anchors, dead } = this.agentsLayer.update(snap.agents, dt, t, this.selectedId, snap.weather.condition, this.doorStates(), this.eventVis.look.kind ? { kind: this.eventVis.look.kind, level: this.eventVis.look.level } : null, this.atmosphere.darkness, this.focus)
      for (const a of anchors) a.view.root.userData.agentId = a.agent.id
      for (const b of this.buildings.values()) b.tick?.(t, this.atmosphere.darkness)
      const minuteOfDay = snap.dayNight.hour * 60 + snap.dayNight.minute
      for (const s of this.structures.values()) s.tick?.(t, minuteOfDay)
      for (const r of this.ruins.values()) r.tick(t, this.atmosphere.darkness, (snap.dayNight.day - 1) * 1440 + minuteOfDay)
      this.vehicles.update(dt, t, snap.agents, this.atmosphere.darkness, snap.weather.condition, true)
      this.syncRelics(t)

      const p = snap.simulation.relicPlacementPreview
      this.preview.visible = !!p
      if (p) this.preview.position.set(p.x + 0.5, groundHeight(p.x + 0.5, p.y + 0.5), p.y + 0.5)

      this.labels.update({
        width: this.width,
        height: this.height,
        zoom: this.camera.zoom,
        insets: this.camera.getInsets(),
        project: (v, out) => {
          out.copy(v).project(this.cam)
          out.x = ((out.x + 1) / 2) * this.width
          out.y = ((1 - out.y) / 2) * this.height
          return out.z < 1
        },
        anchors,
        dead,
        buildings: [...this.buildings.values()].map((b) => ({ building: this.world.buildings.get(b.id)!, top: b.top })).filter((b) => b.building),
        rumourCounts: snap.simulation.rumourImpactCounts,
        dialogue: snap.simulation.recentDialogue,
        selectedId: this.selectedId,
      })
    }
    this.gl.render(this.scene, this.cam)
  }

  // ---- chronicle pictures ----
  // Take a picture from a directed angle. The shot is taken at the start of the next frame, before the
  // normal view is set up, so the player's view is untouched (the normal frame re-applies everything).
  captureShot(shot: IllustrationShot): Promise<string | null> {
    return new Promise((resolve) => {
      const entry = { shot, resolve: (url: string | null) => { clearTimeout(timer); clearTimeout(nudge); resolve(url) } }
      const timer = window.setTimeout(() => {
        this.captureQueue = this.captureQueue.filter((q) => q !== entry)
        resolve(null)
      }, 20000)
      // The shot is normally taken at the start of the next frame. A browser that is not running frames (a
      // background tab, a minimised window) would otherwise never take it, so if it is still waiting after a
      // moment it is taken straight away: WebGL renders fine without a frame being requested.
      const nudge = window.setTimeout(() => {
        if (!this.captureQueue.includes(entry)) return
        this.captureQueue = this.captureQueue.filter((q) => q !== entry)
        this.runCapture(entry, performance.now() / 1000)
      }, 1500)
      this.captureQueue.push(entry)
    })
  }

  private runCapture(job: { shot: IllustrationShot; resolve: (url: string | null) => void }, t: number): void {
    let raw: string | null = null
    try {
      raw = this.renderShot(job.shot, t)
    } catch (err) {
      console.warn('[Renderer3D] Chronicle picture failed.', err)
    }
    if (!raw) {
      job.resolve(null)
      return
    }
    developPlate(raw).then(job.resolve, () => job.resolve(null))
  }

  private renderShot(shot: IllustrationShot, t: number): string | null {
    const snap = this.snapshot
    if (!snap || !this.terrain) return null
    const W = 880
    const H = 560

    // a portrait's subject is posed where they are, or on their own doorstep if they are inside
    const sitter = shot.portraitId ? this.agentsLayer.views.get(shot.portraitId) : undefined
    const indoorsAt = sitter && sitter.inside >= 0.5
      ? this.world.getBuildings().find((b) => sitter.x >= b.position.x && sitter.x <= b.position.x + b.size.x && sitter.z >= b.position.y && sitter.z <= b.position.y + b.size.y)
      : undefined
    const door = indoorsAt ? doorOf(indoorsAt) : undefined
    const spot = sitter ? (door ? { x: door.ax + 0.5, z: door.ay + 0.4 } : { x: sitter.x, z: sitter.z }) : undefined

    // where the camera looks: the subject, widened to take in anyone who should be in the picture
    const points: { x: number; z: number }[] = [spot ?? { x: shot.x + 0.5, z: shot.z + 0.5 }]
    for (const id of shot.agentIds) {
      if (spot && id === shot.portraitId) continue
      const v = this.agentsLayer.views.get(id)
      if (v && v.inside < 0.5) points.push({ x: v.x, z: v.z })
    }
    if (!spot && shot.buildingId === undefined && points.length > 1) points.shift() // a person is the subject: use where they are now
    const cx = points.reduce((a, p) => a + p.x, 0) / points.length
    const cz = points.reduce((a, p) => a + p.z, 0) / points.length
    const spread = Math.max(0, ...points.map((p) => Math.hypot(p.x - cx, p.z - cz)))
    const base = (spot ? { 'close-up': 2.6, medium: 4, wide: 6 } : { 'close-up': 3.2, medium: 6.5, wide: 14 })[shot.framing]
    const reach = { 'close-up': 1.3, medium: 1.5, wide: 2.4 }[shot.framing]
    // a building is framed whole: far enough off that its walls and roof are in the picture, not the lens in them
    const subject = shot.buildingId ? this.buildings.get(shot.buildingId) ?? this.structures.get(shot.buildingId) : undefined
    const bounds = subject ? new THREE.Box3().setFromObject(subject.group).getSize(new THREE.Vector3()) : undefined
    const whole = bounds ? Math.max(Math.hypot(bounds.x, bounds.z) / 2, bounds.y / 2) * { 'close-up': 2.2, medium: 2.8, wide: 3.8 }[shot.framing] : 0
    // something behind them: stand back and look from low down, so there is sky for it to fill
    const room = shot.elder ? { 'close-up': 7, medium: 8.5, wide: 12 }[shot.framing] : 0
    const dist = Math.max(base, (shot.size + spread) * reach, whole, room)
    const pitch = THREE.MathUtils.degToRad(shot.elder ? 3 : { low: 10, eye: 19, high: 46 }[shot.angle])
    // someone at their door is taken from the front: the house is behind them
    const az = THREE.MathUtils.degToRad({ front: 22, left: -68, right: 68, back: 158 }[door ? 'front' : shot.side])
    const gy = groundHeight(cx, cz)
    const lookY = gy + (shot.buildingId ? Math.min(1.6, 0.5 + shot.size * 0.35) : 0.55)

    // the hour and the weather the picture asks for
    const hours = { dawn: 6.2, day: 12, dusk: 18.4, night: 23 }
    const brightness = { dawn: 0.62, day: 1, dusk: 0.55, night: 0.2 }
    const dn: DayNightCycle = shot.time === 'now'
      ? snap.dayNight
      : { hour: Math.floor(hours[shot.time]), minute: Math.round((hours[shot.time] % 1) * 60), day: snap.dayNight.day, isDaytime: shot.time !== 'night', brightness: brightness[shot.time] }
    const weather = shot.weather === 'now' ? snap.weather.condition : shot.weather
    const focusVec = new THREE.Vector3(cx, gy, cz)
    const extent = Math.max(14, dist * 1.4)
    const eventLook = this.eventVis.look.kind ? { kind: this.eventVis.look.kind, level: this.eventVis.look.level } : null

    // keep the player's camera and canvas to restore afterwards
    const prevSize = this.gl.getSize(new THREE.Vector2())
    const prevRatio = this.gl.getPixelRatio()
    const saved = { fov: this.cam.fov, aspect: this.cam.aspect }
    const savedPos = this.cam.position.clone()
    const savedQuat = this.cam.quaternion.clone()
    let url: string | null = null
    let elder: THREE.Group | undefined
    try {
      this.terrain.setDetail(12) // full detail, however far out the player is zoomed
      this.atmosphere.update(0.3, t, focusVec, extent, dn, weather, 0, this.eventVis.look)
      // a camera close to its subject needs far less haze than the game's wide view
      if (this.scene.fog instanceof THREE.FogExp2) this.scene.fog.density *= 0.45
      this.agentsLayer.update(snap.agents, 0.001, t, undefined, weather, this.doorStates(), eventLook, this.atmosphere.darkness, focusVec)
      this.gl.setPixelRatio(1)
      this.gl.setSize(W, H, false)
      this.cam.fov = 34
      this.cam.aspect = W / H
      const obstacles = [...this.buildings.values(), ...this.structures.values()].map((v) => new THREE.Box3().setFromObject(v.group))
      // a lens in the branches is as bad as one in a roof
      const slim: THREE.Box3[] = []
      for (const tree of this.terrain.trees) {
        if (Math.hypot(tree.x - cx, tree.z - cz) > dist * 2.1 + 3) continue
        const y = groundHeight(tree.x, tree.z)
        const half = 0.5 * tree.s
        slim.push(new THREE.Box3(new THREE.Vector3(tree.x - half, y, tree.z - half), new THREE.Vector3(tree.x + half, y + 2.3 * tree.s, tree.z + half)))
      }
      for (const post of this.atmosphere.posts) {
        const y = groundHeight(post.x, post.z)
        slim.push(new THREE.Box3(new THREE.Vector3(post.x - 0.15, y, post.z - 0.15), new THREE.Vector3(post.x + 0.15, y + 1.8, post.z + 0.15)))
      }
      // their own house (its box takes in the step and lamp) is cut off behind them, so it still hides them from the back
      if (door && indoorsAt && spot) {
        const home = this.buildings.get(indoorsAt.id)
        if (home) {
          const box = new THREE.Box3().setFromObject(home.group)
          obstacles[[...this.buildings.keys()].indexOf(indoorsAt.id)].max.z = Math.min(box.max.z, spot.z - 0.25)
        }
      }
      this.cam.position.copy(placeShotCamera(new THREE.Vector3(cx, lookY, cz), { azimuth: az, pitch, distance: dist }, obstacles, groundHeight, slim, shot.elder ? 4 : 1))
      this.cam.lookAt(cx, lookY, cz)
      if (shot.elder) {
        // tilt up for as much sky as will still leave the subject's feet in the picture
        const flat = Math.hypot(cx - this.cam.position.x, cz - this.cam.position.z)
        const toFeet = Math.atan2(this.cam.position.y - gy, flat)
        const down = toFeet - THREE.MathUtils.degToRad(this.cam.fov / 2 - 2.5)
        this.cam.lookAt(cx, this.cam.position.y - Math.tan(down) * flat, cz)
      }
      this.cam.updateMatrixWorld()
      this.cam.updateProjectionMatrix()
      // turned towards the lens
      if (sitter && spot) sitter.pose(spot.x, spot.z, Math.atan2(this.cam.position.x - spot.x, this.cam.position.z - spot.z))
      if (shot.elder) {
        elder = this.raiseElder(shot.elder, cx, cz)
        this.scene.add(elder)
      }
      this.gl.render(this.scene, this.cam)
      url = this.canvas.toDataURL('image/jpeg', 0.92)
    } finally {
      if (elder) {
        this.scene.remove(elder)
        disposeElder(elder)
      }
      sitter?.showMarker(true)
      this.gl.setPixelRatio(prevRatio)
      this.gl.setSize(prevSize.x, prevSize.y, false)
      this.cam.fov = saved.fov
      this.cam.aspect = saved.aspect
      this.cam.position.copy(savedPos)
      this.cam.quaternion.copy(savedQuat)
      this.cam.updateProjectionMatrix()
      // put the lights and the lanterns back where the player's view wants them
      this.atmosphere.update(0.3, t, this.focus, Math.max(this.width, this.height) / (this.camera.zoom * this.tile) * 0.62, snap.dayNight, snap.weather.condition, 0, this.eventVis.look)
      this.agentsLayer.update(snap.agents, 0.001, t, this.selectedId, snap.weather.condition, this.doorStates(), eventLook, this.atmosphere.darkness, this.focus)
    }
    return url
  }

  // Stands the being behind the subject, a little to one side, as tall as the frame will hold.
  private raiseElder(name: string, cx: number, cz: number): THREE.Group {
    const away = new THREE.Vector2(cx - this.cam.position.x, cz - this.cam.position.z)
    const near = away.length()
    away.normalize()
    const back = 7
    const aside = (name.length % 2 ? 1 : -1) * 2.1
    const x = cx + away.x * back - away.y * aside
    const z = cz + away.y * back + away.x * aside
    const base = groundHeight(x, z)
    // how high the top edge of the picture reaches, that far off
    const look = this.cam.getWorldDirection(new THREE.Vector3())
    const top = this.cam.position.y + (near + back) * Math.tan(Math.asin(look.y) + THREE.MathUtils.degToRad(this.cam.fov / 2))
    const height = THREE.MathUtils.clamp((top - base) * 0.9, 3.2, 8)
    const being = buildElder(name)
    being.scale.setScalar(height / ELDER_HEIGHT)
    being.position.set(x, base, z)
    being.rotation.y = Math.atan2(this.cam.position.x - x, this.cam.position.z - z)
    return being
  }

  // The map is generated after the renderer exists, and again on a village reset.
  private syncWorld(): void {
    if (this.world.tiles.length === 0 || this.builtFor === this.world.tiles) return
    if (this.terrain) {
      this.scene.remove(this.terrain.group)
      for (const v of this.buildings.values()) this.buildingGroup.remove(v.group)
      this.buildings.clear()
      for (const v of this.structures.values()) this.buildingGroup.remove(v.group)
      this.structures.clear()
      for (const v of this.ruins.values()) this.buildingGroup.remove(v.group)
      this.ruins.clear()
    }
    this.terrain = new Terrain(this.world)
    this.scene.add(this.terrain.group)
    this.atmosphere.placeLamps()
    this.builtFor = this.world.tiles
  }

  // Buildings can be raised (cult shrines) or torn down during play.
  private lastLook = -1
  // The screen itself degrades: colour drains, the edges close in, blood-violet at the rim.
  private applyCollapseLook(cl: number): void {
    if (Math.abs(cl - this.lastLook) < 0.005) return
    this.lastLook = cl
    this.canvas.style.filter = cl > 0.01 ? `saturate(${(1 - cl * 0.45).toFixed(2)}) contrast(${(1 + cl * 0.12).toFixed(2)})` : ''
    this.labels.root.style.setProperty('--collapse', cl.toFixed(3))
  }

  private doorStates(): Map<string, DoorState> {
    const out = new Map<string, DoorState>()
    for (const [id, b] of this.buildings) out.set(id, b.door)
    return out
  }

  // The ground can be rebuilt (a shrine is raised, tiles blight): keep everything seated on it.
  private seatOnGround(): void {
    if (!this.terrain) return
    const target = groundHeight(this.camera.position.x / this.tile, this.camera.position.y / this.tile)
    this.focusY += (target - this.focusY) * 0.12
    if (this.terrain.version === this.seatedVersion) return
    this.seatedVersion = this.terrain.version
    for (const v of [...this.buildings.values(), ...this.structures.values()]) v.group.position.y = groundHeight(v.group.position.x, v.group.position.z)
    this.atmosphere.placeLamps()
  }

  private syncBuildings(): void {
    if (!this.terrain) return
    for (const s of this.world.structures.values()) {
      if (this.structures.has(s.id)) continue
      const view = buildStructure(s, this.atmosphere.ctx)
      this.buildingGroup.add(view.group)
      this.structures.set(s.id, view)
    }
    for (const b of this.world.buildings.values()) {
      if (!this.buildings.has(b.id)) {
        const view = buildBuilding(b, this.atmosphere.ctx) // seated on the ground inside
        this.buildingGroup.add(view.group)
        this.buildings.set(b.id, { ...view, id: b.id })
      }
    }
    for (const r of this.world.ruins.values()) {
      if (this.ruins.has(r.id)) continue
      const view = buildRuin(r)
      this.buildingGroup.add(view.group)
      this.ruins.set(r.id, view)
    }
    for (const [id, v] of this.ruins) {
      if (!this.world.ruins.has(id)) { this.buildingGroup.remove(v.group); this.ruins.delete(id) }
    }
    for (const [id, v] of this.buildings) {
      if (!this.world.buildings.has(id)) {
        this.buildingGroup.remove(v.group)
        this.buildings.delete(id)
      }
    }
  }

  // Forbidden relics: a floating tome that glows red when its findings are forbidden.
  private syncRelics(t: number): void {
    for (const [id, r] of this.world.relics) {
      let v = this.relics.get(id)
      if (!v) {
        const forbidden = r.containsForbiddenKnowledge
        const group = new THREE.Group()
        const cover = new THREE.MeshStandardMaterial({ color: forbidden ? 0x3a0d0d : 0x241a3a, emissive: forbidden ? 0xb41414 : 0x6a4fc0, emissiveIntensity: 0.9, roughness: 0.6 })
        const book = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.08, 0.32), cover)
        book.castShadow = true
        const pages = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.07, 0.28), new THREE.MeshStandardMaterial({ color: 0xcbbf9a }))
        pages.position.y = 0.0
        pages.scale.set(1, 0.9, 1.02)
        book.add(pages)
        const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: forbidden ? 0xff2a2a : 0x9a7aff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.8 }))
        glow.scale.set(1.8, 1.8, 1)
        glow.position.y = 0.2
        group.add(book, glow)
        group.position.set(Math.round(r.position.x) + 0.5, groundHeight(Math.round(r.position.x) + 0.5, Math.round(r.position.y) + 0.5), Math.round(r.position.y) + 0.5)
        this.scene.add(group)
        v = { group, glow, book }
        this.relics.set(id, v)
      }
      v.book.position.y = 0.65 + Math.sin(t * 1.8 + id.length) * 0.08
      v.book.rotation.y = t * 0.8
      v.glow.position.y = v.book.position.y
      ;(v.glow.material as THREE.SpriteMaterial).opacity = 0.55 + Math.sin(t * 2.4) * 0.2
    }
    for (const [id, v] of this.relics) {
      if (!this.world.relics.has(id)) {
        this.scene.remove(v.group)
        this.relics.delete(id)
      }
    }
  }
}
