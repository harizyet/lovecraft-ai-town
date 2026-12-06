import * as THREE from 'three'
import { AgentState, DayNightCycle, SimulationConfig, Vector2, WeatherState } from '@/types'
import { World } from '@/world/World'
import { Camera } from '@/rendering/Camera'
import type { GameRenderer, TownSceneSimulationState } from '@/rendering/Renderer'
import { Terrain } from './Terrain'
import { Atmosphere } from './Atmosphere'
import { buildBuilding, BuildingView } from './Buildings'
import { AgentsLayer, DoorState } from './Agents'
import { groundHeight } from './util'
import { EventVisuals, WorldEventKind } from './EventVisuals'
import { Wetness } from './Wetness'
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
  private focusY = 0 // eased ground height under the camera target
  private seatedVersion = -1
  private tmp = new THREE.Vector3()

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
    this.scene.add(this.buildingGroup, this.agentsLayer.group)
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
      this.atmosphere.update(dt, t, this.focus, visibleTiles * 0.62, snap.dayNight, snap.weather.condition, 0, this.eventVis.look)
      const { anchors, dead } = this.agentsLayer.update(snap.agents, dt, t, this.selectedId, snap.weather.condition, this.doorStates(), this.eventVis.look.kind ? { kind: this.eventVis.look.kind, level: this.eventVis.look.level } : null, this.atmosphere.darkness, this.focus)
      for (const a of anchors) a.view.root.userData.agentId = a.agent.id
      for (const b of this.buildings.values()) b.tick?.(t, this.atmosphere.darkness)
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

  // The map is generated after the renderer exists, and again on a village reset.
  private syncWorld(): void {
    if (this.world.tiles.length === 0 || this.builtFor === this.world.tiles) return
    if (this.terrain) {
      this.scene.remove(this.terrain.group)
      for (const v of this.buildings.values()) this.buildingGroup.remove(v.group)
      this.buildings.clear()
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
    for (const v of this.buildings.values()) v.group.position.y = groundHeight(v.group.position.x, v.group.position.z)
    this.atmosphere.placeLamps()
  }

  private syncBuildings(): void {
    if (!this.terrain) return
    for (const b of this.world.buildings.values()) {
      if (!this.buildings.has(b.id)) {
        const view = buildBuilding(b, this.atmosphere.ctx) // seated on the ground inside
        this.buildingGroup.add(view.group)
        this.buildings.set(b.id, { ...view, id: b.id })
      }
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
