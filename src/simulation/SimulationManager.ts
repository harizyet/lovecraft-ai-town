import { audio } from '@/audio/AudioManager'
import {
  SimulationConfig,
  DayNightCycle,
  SimulationEvent,
  ActionType,
  AgentState,
  SIMULATION_SPEEDS,
  WeatherCondition,
  WeatherState,
} from '@/types'
import { World } from '@/world/World'
import { Camera } from '@/rendering/Camera'
import { createRenderer, GameRenderer } from '@/rendering/Renderer'
import { AgentManager } from '@/agent/AgentManager'
import { LMStudioProvider, LMStudioConfig } from '@/ai/AIProvider'
import { DebugOverlay } from '@/rendering/DebugOverlay'
import { HUDPanel } from '@/rendering/HUDPanel'
import { ConversationPanel } from '@/rendering/ConversationPanel'
import { CourtPanel } from '@/rendering/CourtPanel'
import { PolicyPanel } from '@/rendering/PolicyPanel'
import { DeityChatPanel } from '@/rendering/DeityChatPanel'
import { StoryNarrationPanel } from '@/rendering/StoryNarrationPanel'
import { StoryLogPanel } from '@/rendering/StoryLogPanel'
import { GazettePanel } from '@/rendering/GazettePanel'
import { RelicInfoPanel } from '@/rendering/RelicInfoPanel'
import { LLMErrorPanel } from '@/rendering/LLMErrorPanel'
import { EventBus } from '@/interaction/EventBus'
import { backend, SaveEnvelope, SaveKind, stamp } from '@/persistence/BackendClient'
import { autoSaveSetting } from '@/persistence/autoSave'
import { getMode, isPlayable, setMode } from '@/modes/GameMode'
import { CasebookView } from '@/modes/CasebookView'
import { EntityHud } from '@/modes/EntityHud'
import { VillageHistory } from '@/monitor/history'
import { sanityLog } from '@/monitor/sanityLog'
import { MonitorPanel } from '@/monitor/MonitorPanel'
import { llmLog } from '@/monitor/llmLog'
import { chronicleImages } from '@/rendering/ChronicleImages'
import { placeStructures } from '@/world/Structures'
import { advanceDayNight, advanceWeather, weatherEvent } from './clock'

export interface VillageEnding { kind: string; title: string; day: number; outcome?: string }

// game minutes between whispers: to one villager, and to the whole town
const WHISPER_COOLDOWN = 6 * 60
const WHISPER_COOLDOWN_TOWN = 24 * 60

export class SimulationManager {
  static readonly STORAGE_KEY = 'ai-town:village-state:v1'
  private static readonly SAVE_INTERVAL_MS = 3000
  private whisperedAt = new Map<string, number>() // villager id (or 'all') -> game minute of the last whisper

  // The village kept in this browser, if there is one: enough for the start menu to offer Continue.
  static peekBrowserVillage(): { day: number; mode: ReturnType<typeof getMode>; ended: boolean } | null {
    try {
      const saved = JSON.parse(localStorage.getItem(SimulationManager.STORAGE_KEY) ?? 'null')
      if (!saved || saved.version !== 1) return null
      return { day: saved.dayNight?.day ?? 1, mode: isPlayable(saved.mode) ? saved.mode : 'simulator', ended: !!saved.ending }
    } catch { return null }
  }

  // Forget the browser's village and the notices it had already shown.
  static clearBrowserVillage(): void {
    localStorage.removeItem(SimulationManager.STORAGE_KEY)
    localStorage.removeItem(CourtPanel.ACK_STORAGE_KEY)
    localStorage.removeItem(PolicyPanel.ACK_STORAGE_KEY)
    localStorage.removeItem(StoryNarrationPanel.ACK_STORAGE_KEY)
  }
  // The most real time one tick may stand for. A hidden tab gets no animation frames, so without a cap the
  // whole absence would arrive as a single step: days of hunger and no chance for anyone to act in them.
  private static readonly MAX_TICK_MS = 250
  // Screen-space width/height of the fixed panels hugging each edge -- see
  // Camera.setHorizontalPanInset/setVerticalPanInset. Left: HUDPanel, 405px
  // including its own padding. Right: DebugOverlay's Agent States list, a
  // flat 400px. Top: the Deity-abilities/Simulation-Controls/Entity-summon
  // bar, ~90px tall plus its 12px top margin. Bottom: ConversationPanel,
  // ~220px max-height plus its 20px bottom margin.
  private static readonly LEFT_GUI_INSET_PX = 405
  private static readonly RIGHT_GUI_INSET_PX = 400
  private static readonly TOP_GUI_INSET_PX = 105
  private static readonly BOTTOM_GUI_INSET_PX = 245
  private world: World
  private camera: Camera
  private renderer: GameRenderer
  private agentManager: AgentManager | null
  private debugOverlay: DebugOverlay
  private entityHud?: EntityHud
  private casebook?: CasebookView
  private hudPanel: HUDPanel
  private conversationPanel: ConversationPanel
  private courtPanel: CourtPanel
  private policyPanel: PolicyPanel
  private deityChatPanel: DeityChatPanel
  private storyNarrationPanel: StoryNarrationPanel
  private storyLogPanel: StoryLogPanel
  private gazettePanel: GazettePanel
  private relicInfoPanel: RelicInfoPanel
  private deityChatAutoPaused: boolean
  private eventBus: EventBus
  private config: SimulationConfig
  private llmErrorPanel: LLMErrorPanel


  private agents: Map<string, AgentState>
  private events: SimulationEvent[]
  private eventCounter: number

  private running: boolean
  private paused: boolean
  private speedMultiplier: number
  // Eases the clock off while villagers queue for the model, so decisions are not
  // made about a world that has since moved on. 1 = no slowdown. Disable with ?autothrottle=0.
  private loadThrottle = 1
  private loadThrottleCheckedAt = 0
  private readonly autoThrottle = new URLSearchParams(window.location.search).get('autothrottle') !== '0'
  private lastTick: number
  private simTime: number
  private debugUpdateTimer: number
  private persistenceTimer: number
  private endingTimer = 0
  private ending: VillageEnding | null = null
  private preloaded: SaveEnvelope['state'] | null = null
  private lastAutoSaveAt = Date.now()
  private lastAutoSaveSimTime = -1
  private endingSaved = false
  private readonly history = new VillageHistory()
  private resettingState: boolean

  private dayNight: DayNightCycle
  private weather: WeatherState
  private nextWeatherChangeMinute: number
  private selectedAgentId: string | undefined
  private relicPlacementState: { text: string; deityName?: string } | null = null
  private hoverTile: { x: number; y: number } | null = null
  private keys: Map<string, boolean>

  constructor(config: SimulationConfig) {
    this.config = config
    this.world = new World(config.mapWidth, config.mapHeight)
    this.camera = new Camera()
    this.renderer = createRenderer(
      document.getElementById('game-root') as HTMLElement,
      this.world,
      this.camera,
      config
    )

    this.agentManager = null
    this.agents = new Map()
    this.events = []
    this.eventCounter = 0
    this.running = false
    this.paused = false
    this.speedMultiplier = 1
    this.lastTick = 0
    this.simTime = 0
    this.debugUpdateTimer = 0
    this.persistenceTimer = 0
    this.resettingState = false
    this.deityChatAutoPaused = false
    this.selectedAgentId = undefined
    this.keys = new Map()

    const startHour = Number(new URLSearchParams(window.location.search).get('hour'))
    this.dayNight = {
      hour: Number.isFinite(startHour) && startHour > 0 && startHour < 24 ? Math.floor(startHour) : 6,
      minute: 0,
      day: 1,
      isDaytime: true,
      brightness: 1,
    }
    this.weather = {
      condition: 'clear',
      temperatureC: 24,
      hazardousOutdoors: false,
      changedAtMinute: 360,
    }
    this.nextWeatherChangeMinute = 480

    this.eventBus = new EventBus()
    this.hudPanel = new HUDPanel(this.world)
    this.debugOverlay = new DebugOverlay(this.eventBus)
    if (getMode() === 'entity') this.entityHud = new EntityHud()
    // the Casebook is in both modes; an Entity's stays shut until an investigator's coming has been reported
    this.casebook = new CasebookView(() => this.agentManager?.getCasebook() ?? [], getMode() === 'entity')
    // in every mode: the Entity's player reaches it from Options > Troubleshooting, for debugging
    new MonitorPanel({ agents: () => this.getAgentsArray(), history: () => this.history, minute: () => this.gameMinute(), stories: () => this.agentManager?.getStoryMoments() ?? [] })
    llmLog.minute = () => this.gameMinute()
    sanityLog.minute = () => this.gameMinute()
    this.eventBus.on('*', (event) => this.history.timeline.note(event, this.gameMinute(), {
      nameOf: (id) => this.agentManager?.getAgentState(id)?.name,
      cultOf: (id) => this.agentManager?.getAgentState(id)?.cult?.id,
      relic: (id) => { const r = this.world.relics.get(id); return r && { title: r.title, authorId: r.authorAgentId, cultId: r.cultId } },
      rumour: (id) => this.agentManager?.getRumours().find((r) => r.id === id)?.text,
    }))
    this.conversationPanel = new ConversationPanel(this.eventBus)
    this.courtPanel = new CourtPanel()
    this.policyPanel = new PolicyPanel()
    this.deityChatPanel = new DeityChatPanel()
    this.storyNarrationPanel = new StoryNarrationPanel()
    this.storyLogPanel = new StoryLogPanel()
    this.gazettePanel = new GazettePanel()
    this.gazettePanel.onUnreadChange((n) => {
      const b = document.getElementById('debug-gazette')
      if (b) b.textContent = n > 0 ? `Gazette (${n})` : 'Gazette'
    })
    this.relicInfoPanel = new RelicInfoPanel()
    this.llmErrorPanel = new LLMErrorPanel(() => {
      window.dispatchEvent(new CustomEvent('debug-refresh-agents'))
    })

    window.addEventListener('llm-consecutive-failures', (event) => {
      const detail = (event as CustomEvent<{
        endpoint: string
        model: string
        consecutiveFailures: number
      }>).detail
      this.llmErrorPanel.show(detail.endpoint, detail.model, detail.consecutiveFailures)
    })

    this.camera.setHorizontalPanInset(SimulationManager.LEFT_GUI_INSET_PX, SimulationManager.RIGHT_GUI_INSET_PX)
    this.camera.setVerticalPanInset(SimulationManager.TOP_GUI_INSET_PX, SimulationManager.BOTTOM_GUI_INSET_PX)

    this.setupInput()
    this.setupDebugControls()
    this.updateMinZoom()
    window.addEventListener('resize', () => this.updateMinZoom())
    window.addEventListener('pagehide', () => {
      this.saveState()
    })
  }

  private updateMinZoom(): void {
    this.camera.setMinZoomToFitMap(
      window.innerWidth,
      window.innerHeight,
      this.config.mapWidth * this.config.tileSize,
      this.config.mapHeight * this.config.tileSize
    )
  }

  private setupInput(): void {
    window.addEventListener('keydown', (e) => {
      const target = e.target
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) return

      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
      this.keys.set(key, true)

      if (['w', 'a', 's', 'd', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) {
        e.preventDefault()
        if (this.selectedAgentId) this.selectAgent(undefined)
      }

      if (key === ' ') {
        e.preventDefault()
        this.togglePaused()
      }

      if (key === '=' || key === '+') {
        this.camera.zoomIn()
      }
      if (key === '-') {
        this.camera.zoomOut()
      }

      if (key >= '1' && key <= '9') {
        const idx = parseInt(key) - 1
        const agentList = this.agentManager?.getAgents() ?? []
        if (idx < agentList.length) {
          this.selectAgent(agentList[idx].state.id)
        }
      }

      if (key === '0') {
        this.selectAgent(undefined)
      }
    })

    window.addEventListener('keyup', (e) => {
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
      this.keys.set(key, false)
    })

    const canvas = this.renderer.canvas
    let dragging = false
    let dragDistance = 0
    let lastPointerX = 0
    let lastPointerY = 0
    let suppressNextClick = false
    let lastTouchTapAt = -Infinity

    canvas.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      dragging = true
      dragDistance = 0
      lastPointerX = event.clientX
      lastPointerY = event.clientY
      canvas.style.cursor = 'grabbing'
    })

    canvas.addEventListener('mousemove', (event) => {
      if (this.relicPlacementState) {
        const worldPos = this.camera.screenToWorld(
          event.clientX,
          event.clientY,
          this.canvasWidth(),
          this.canvasHeight()
        )
        const tileX = Math.floor(worldPos.x / this.config.tileSize)
        const tileY = Math.floor(worldPos.y / this.config.tileSize)
        if (tileX >= 0 && tileX < this.config.mapWidth && tileY >= 0 && tileY < this.config.mapHeight) {
          this.hoverTile = { x: tileX, y: tileY }
        } else {
          this.hoverTile = null
        }
        canvas.style.cursor = 'crosshair'
      }
    })

    window.addEventListener('mousemove', (event) => {
      if (!dragging) return
      const dx = event.clientX - lastPointerX
      const dy = event.clientY - lastPointerY
      lastPointerX = event.clientX
      lastPointerY = event.clientY
      dragDistance += Math.hypot(dx, dy)
      if (dragDistance < 3) return

      if (this.selectedAgentId) this.selectAgent(undefined)
      this.camera.pan(-dx / this.camera.zoom, -dy / this.camera.zoom)
      event.preventDefault()
    })

    window.addEventListener('mouseup', (event) => {
      if (!dragging || event.button !== 0) return
      dragging = false
      suppressNextClick = dragDistance >= 3
      canvas.style.cursor = this.relicPlacementState ? 'crosshair' : 'grab'
    })

    canvas.addEventListener('wheel', (event) => {
      event.preventDefault()
      if (event.deltaY < 0) this.camera.zoomIn()
      else if (event.deltaY > 0) this.camera.zoomOut()
    }, { passive: false })

    canvas.style.cursor = 'grab'
    canvas.addEventListener('click', (e) => {
      if (e.isTrusted && performance.now() - lastTouchTapAt < 700) return // the browser's own click after a tap we handled
      if (suppressNextClick) {
        suppressNextClick = false
        return
      }
      if (this.relicPlacementState) {
        const worldPos = this.camera.screenToWorld(
          e.clientX,
          e.clientY,
          this.canvasWidth(),
          this.canvasHeight()
        )
        const tileX = Math.floor(worldPos.x / this.config.tileSize)
        const tileY = Math.floor(worldPos.y / this.config.tileSize)
        this.placeForbiddenRelicAt(tileX, tileY)
        return
      }
      this.handleClick(e)
    })

    // Touch: one finger pans, two fingers pinch to zoom, and a short still tap
    // activates the map like a click. Phaser calls preventDefault on touch
    // events, which stops the browser making a click out of a tap, so the tap is
    // turned back into one here and goes through the same click handler as a
    // mouse. Any real click that does arrive straight after a tap is dropped so
    // a tap never acts twice.
    const TAP_MAX_MOVE = 10
    const TAP_MAX_MS = 600
    const touches = new Map<number, { x: number; y: number; startX: number; startY: number; at: number }>()
    let pinchDistance = 0
    let gestureWasMulti = false
    const spread = (): number => {
      const [a, b] = [...touches.values()]
      return Math.hypot(a.x - b.x, a.y - b.y)
    }
    canvas.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return
      touches.set(event.pointerId, {
        x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, at: performance.now(),
      })
      if (touches.size === 1) gestureWasMulti = false
      if (touches.size === 2) {
        gestureWasMulti = true
        pinchDistance = spread()
      }
    })
    canvas.addEventListener('pointermove', (event) => {
      if (event.pointerType !== 'touch') return
      const last = touches.get(event.pointerId)
      if (!last) return
      const dx = event.clientX - last.x
      const dy = event.clientY - last.y
      last.x = event.clientX
      last.y = event.clientY
      if (touches.size === 1) {
        if (Math.hypot(event.clientX - last.startX, event.clientY - last.startY) < TAP_MAX_MOVE) return
        if (this.selectedAgentId) this.selectAgent(undefined)
        this.camera.pan(-dx / this.camera.zoom, -dy / this.camera.zoom)
      } else if (touches.size === 2) {
        const now = spread()
        if (pinchDistance > 0 && now / pinchDistance > 1.12) {
          this.camera.zoomIn()
          pinchDistance = now
        } else if (pinchDistance > 0 && now / pinchDistance < 0.89) {
          this.camera.zoomOut()
          pinchDistance = now
        }
      }
    })
    const endTouch = (event: PointerEvent): void => {
      if (event.pointerType !== 'touch') return
      const start = touches.get(event.pointerId)
      touches.delete(event.pointerId)
      pinchDistance = 0
      const isTap =
        event.type === 'pointerup' &&
        start !== undefined &&
        !gestureWasMulti &&
        Math.hypot(event.clientX - start.startX, event.clientY - start.startY) < TAP_MAX_MOVE &&
        performance.now() - start.at < TAP_MAX_MS
      if (!isTap) return
      lastTouchTapAt = performance.now()
      canvas.dispatchEvent(
        new MouseEvent('click', { clientX: event.clientX, clientY: event.clientY, button: 0, bubbles: true })
      )
    }
    canvas.addEventListener('pointerup', endTouch)
    canvas.addEventListener('pointercancel', endTouch)
  }

  // The clock follows what the model can bear. Faster time means villagers finish tasks (and ask the model
  // what to do next) that many times sooner, but the model does not get any faster, so a high speed
  // swamps it. This is a closed loop on the number of villagers waiting for an answer:
  //   - over the request pool: cut the clock at once, in proportion to how far over (at most by half per check),
  //   - comfortably under it: win the clock back a little at a time,
  //   - in between: hold.
  // The old thresholds scaled with the pool (6) rather than the number of villagers (10), so with a full
  // queue they never got past a 25% slowdown and a high speed was never actually held back.
  private updateLoadThrottle(now: number): void {
    if (now - this.loadThrottleCheckedAt < 250) return
    this.loadThrottleCheckedAt = now
    const load = this.autoThrottle ? this.agentManager?.getLLMLoad() : null
    const waiting = load?.waiting ?? 0
    const capacity = Math.max(1, load?.capacity ?? 1)
    const current = this.loadThrottle
    let target = current
    if (!load) target = 1
    else if (waiting > capacity) target = Math.max(SimulationManager.MIN_THROTTLE, current * Math.max(0.5, capacity / waiting))
    else if (waiting <= capacity * 0.5) target = Math.min(1, current + 0.04)
    this.loadThrottle = target
  }

  private static readonly MIN_THROTTLE = 0.1

  private setupDebugControls(): void {
    window.addEventListener('debug-retry-illustration', (event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id
      if (id) this.agentManager?.retryIllustration(id)
    })

    window.addEventListener('debug-unstick', () => {
      const r = this.agentManager?.breakLLMStall('asked to by the player')
      if (r && r.released === 0) window.dispatchEvent(new CustomEvent('debug-refresh-agents-result', { detail: { success: true, message: 'Nobody was waiting on the model.' } }))
    })

    window.addEventListener('debug-pause', () => {
      this.togglePaused()
    })

    window.addEventListener('debug-speed', (event) => {
      const requestedSpeed = (event as CustomEvent<{ multiplier?: number }>).detail?.multiplier
      if (requestedSpeed && SIMULATION_SPEEDS.some((speed) => speed === requestedSpeed)) {
        // Speeding up must not be a step: keep the time the villagers actually live at for now and let the
        // load loop above win the extra speed back as the model keeps up, so the queue is never hit all at once.
        const livedSpeed = this.speedMultiplier * this.loadThrottle
        this.speedMultiplier = requestedSpeed
        if (this.autoThrottle) this.loadThrottle = Math.min(this.loadThrottle, Math.max(SimulationManager.MIN_THROTTLE, Math.min(1, livedSpeed / requestedSpeed)))
      }
    })

    window.addEventListener('debug-reset-village', () => {
      this.resettingState = true
      this.stop()
      SimulationManager.clearBrowserVillage()
      // the old session stays on the save service; the new village's first save starts another
      backend.forgetRun()
      window.location.reload()
    })

    // The saves dialog asks for these.
    window.addEventListener('village-save-now', (event) => {
      const { label = '', newSession } = (event as CustomEvent<{ label?: string; newSession?: string }>).detail ?? {}
      const session = newSession ? backend.startSession(newSession) : Promise.resolve(true)
      void session.then((ok) => ok ? this.saveToBackend('manual', label) : null).then((info) => {
        window.dispatchEvent(new CustomEvent('village-save-result', { detail: { ok: !!info, info } }))
      })
    })
    window.addEventListener('village-reload-from-save', () => {
      // the page is about to load a different save: do not let its closing write the current one over it
      this.resettingState = true
      this.stop()
    })

    window.addEventListener('debug-refresh-agents', () => {
      const result = this.agentManager
        ? this.agentManager.resetSchedulesLocationsAndQueries()
        : { success: false, message: 'Agent controls are unavailable.', relocated: 0 }
      window.dispatchEvent(new CustomEvent('debug-refresh-agents-result', { detail: result }))
      this.updateDebugOverlay()
      this.saveState()
    })

    window.addEventListener('debug-select-agent', (event) => {
      const agentId = (event as CustomEvent<{ agentId?: string }>).detail?.agentId
      if (!agentId) {
        this.selectAgent(undefined)
      } else if (this.agentManager?.getAgentState(agentId)) {
        this.selectAgent(agentId)
      }
    })

    window.addEventListener('debug-whisper', (event) => {
      const detail = (event as CustomEvent<{
        targetAgentId?: string
        text?: string
        credibilityPercent?: number
        sourceHint?: string
      }>).detail
      const credibilityPercent = Math.max(0, Math.min(100, detail?.credibilityPercent ?? 50))
      const town = !detail?.targetAgentId || detail.targetAgentId === 'all'
      const gate = town && this.agentManager ? this.agentManager.canWhisperTown() : { ok: true, message: '' }
      if (!gate.ok) {
        window.dispatchEvent(new CustomEvent('debug-whisper-result', { detail: { success: false, message: gate.message } }))
        return
      }
      // In the game a villager cannot be whispered to without end: it clogs the model, and a mind that is spoken to
      // all the time goes. (The simulator leaves it open, so the effect of constant whispering can be watched.)
      const clock = this.agentManager?.getAbsoluteMinute() ?? 0
      const key = town ? 'all' : detail?.targetAgentId ?? 'all'
      if (getMode() === 'entity' && detail?.text && this.agentManager) {
        const wait = (town ? WHISPER_COOLDOWN_TOWN : WHISPER_COOLDOWN) - (clock - (this.whisperedAt.get(key) ?? -1e9))
        if (wait > 0) {
          const hours = Math.ceil(wait / 60)
          window.dispatchEvent(new CustomEvent('debug-whisper-result', {
            detail: { success: false, message: `${town ? 'The village' : 'They'} cannot take another whisper yet. Wait about ${hours} more hour${hours === 1 ? '' : 's'}.` },
          }))
          return
        }
      }
      const rumourId = detail?.text && this.agentManager
        ? this.agentManager.whisperRumour(
            detail.text,
            detail.targetAgentId === 'all' ? 'all' : detail.targetAgentId ?? 'all',
            credibilityPercent / 100,
            detail.sourceHint ?? ''
          )
        : null
      if (rumourId) this.whisperedAt.set(key, clock)
      window.dispatchEvent(new CustomEvent('debug-whisper-result', {
        detail: {
          success: rumourId !== null,
          message: rumourId
            ? `Whisper planted (${rumourId}) at ${credibilityPercent.toFixed(0)}% credibility.`
            : 'Could not deliver that whisper.',
        },
      }))
    })

    // Leaning on a cult leader to speak to their followers about one thing. In the game it counts as a whisper for the
    // cooldown (a mind that is pressed all the time goes), in the simulator it is left open.
    window.addEventListener('debug-sermon', (event) => {
      const detail = (event as CustomEvent<{ agentId?: string; kind?: string }>).detail
      const reply = (success: boolean, message: string) => window.dispatchEvent(new CustomEvent('debug-whisper-result', { detail: { success, message } }))
      if (!this.agentManager || !detail?.agentId || !['recruit', 'secret', 'scheme'].includes(detail.kind ?? '')) return reply(false, 'Pick a cult leader and a sermon.')
      const clock = this.agentManager.getAbsoluteMinute()
      if (getMode() === 'entity') {
        const wait = WHISPER_COOLDOWN - (clock - (this.whisperedAt.get(detail.agentId) ?? -1e9))
        if (wait > 0) return reply(false, `They cannot be pressed again yet. Wait about ${Math.ceil(wait / 60)} more hour${Math.ceil(wait / 60) === 1 ? '' : 's'}.`)
      }
      const result = this.agentManager.directSermon(detail.agentId, detail.kind as 'recruit' | 'secret' | 'scheme')
      if (result.ok) this.whisperedAt.set(detail.agentId, clock)
      reply(result.ok, result.message)
    })

    window.addEventListener('debug-bestow', (event) => {
      const detail = (event as CustomEvent<{ agentId?: string; gift?: string }>).detail
      const reply = (success: boolean, message: string) => window.dispatchEvent(new CustomEvent('debug-whisper-result', { detail: { success, message } }))
      if (!this.agentManager || !detail?.agentId || !detail.gift) return reply(false, 'Pick a cult leader and a gift.')
      const result = this.agentManager.bestowLeaderGift(detail.agentId, detail.gift)
      reply(result.ok, result.message)
    })

    window.addEventListener('debug-rumour-truth', (event) => {
      const detail = (event as CustomEvent<{ rumourId?: string; groundTruth?: boolean }>).detail
      if (!detail?.rumourId || !this.agentManager) return
      this.agentManager.setWhisperGroundTruth(detail.rumourId, detail.groundTruth === true)
    })

    window.addEventListener('debug-god-ability', (event) => {
      const detail = (event as any).detail

      if (detail?.ability === 'create_relic') {
        if (!detail.relicText) {
          window.dispatchEvent(new CustomEvent('debug-god-ability-result', {
            detail: { success: false, message: 'Relic statement text is required.' }
          }))
          return
        }
        if (this.agentManager && !this.agentManager.getGodInterventionState().tree.unlocked.includes('create_relic') && getMode() === 'entity') {
          window.dispatchEvent(new CustomEvent('debug-god-ability-result', {
            detail: { success: false, message: 'Forbidden Relic is locked. Spend Influence on it in the Upgrade tree.' }
          }))
          return
        }
        if (this.agentManager && this.agentManager.getGodInterventionCredits() <= 0) {
          window.dispatchEvent(new CustomEvent('debug-god-ability-result', {
            detail: { success: false, message: 'No worship or cult rite has invoked a deity.' }
          }))
          return
        }
        this.relicPlacementState = { text: detail.relicText, deityName: detail.deityName }
        const canvas = this.renderer.canvas
        canvas.style.cursor = 'crosshair'
        window.dispatchEvent(new CustomEvent('debug-god-ability-result', {
          detail: { success: true, message: 'Relic ready. Click on the map to place it.' }
        }))
        this.updateDebugOverlay()
        return
      }

      if (detail?.ability === 'bless_relic') {
        const blessed = this.agentManager?.blessRelic(detail.relicId, detail.relicText ?? '', detail.deityName) ?? { success: false, message: 'Deity ability could not be performed.' }
        window.dispatchEvent(new CustomEvent('debug-god-ability-result', { detail: blessed }))
        this.updateDebugOverlay()
        return
      }

      const result = detail?.ability && detail.ability !== 'create_relic' && this.agentManager
        ? this.agentManager.performGodAbility(detail.ability as 'bless' | 'heal' | 'smite' | 'resurrect' | 'manifest' | 'weather', detail.targetAgentId, detail.weatherCondition, detail.deityName)
        : { success: false, message: 'Deity ability could not be performed.' }
      window.dispatchEvent(new CustomEvent('debug-god-ability-result', { detail: result }))
      this.updateDebugOverlay()
    })

    window.addEventListener('entity-unlock', (event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id ?? ''
      const result = this.agentManager?.unlockUpgrade(id) ?? { success: false, message: 'The upgrade could not be bought.' }
      window.dispatchEvent(new CustomEvent('entity-unlock-result', { detail: { ...result, id } }))
      this.updateDebugOverlay()
    })

    window.addEventListener('debug-plant-dream', (event) => {
      const detail = (event as CustomEvent<{
        targetAgentId?: string
        biasText?: string
        deityName?: string
      }>).detail
      const result = detail?.targetAgentId && detail.biasText && this.agentManager
        ? this.agentManager.plantDream(detail.targetAgentId, detail.biasText, detail.deityName)
        : { success: false, message: 'A dream needs both a sleeping target and some content.' }
      window.dispatchEvent(new CustomEvent('debug-god-ability-result', { detail: result }))
      this.updateDebugOverlay()
    })

    window.addEventListener('debug-deity-chat-open', (event) => {
      const detail = (event as CustomEvent<{ targetAgentId?: string; deityName?: string }>).detail
      const result = detail?.targetAgentId && this.agentManager
        ? this.agentManager.beginDeityConversation(detail.targetAgentId, detail.deityName)
        : { success: false, message: 'Select a valid villager.' }
      window.dispatchEvent(new CustomEvent('debug-deity-chat-open-result', {
        detail: { ...result, targetAgentId: detail?.targetAgentId },
      }))
      if (result.success) {
        if (!this.paused) {
          this.deityChatAutoPaused = true
          this.togglePaused()
        }
      }
      this.updateDebugOverlay()
    })

    window.addEventListener('debug-deity-chat-send', (event) => {
      const detail = (event as CustomEvent<{ targetAgentId?: string; message?: string }>).detail
      if (!detail?.targetAgentId || !this.agentManager) {
        window.dispatchEvent(new CustomEvent('debug-deity-chat-send-result', {
          detail: { success: false, message: 'No open deity conversation with this villager.' },
        }))
        return
      }
      this.agentManager.sendDeityMessage(detail.targetAgentId, detail.message ?? '').then((result) => {
        window.dispatchEvent(new CustomEvent('debug-deity-chat-send-result', { detail: result }))
      })
    })

    window.addEventListener('debug-deity-chat-end', (event) => {
      const detail = (event as CustomEvent<{ targetAgentId?: string }>).detail
      const result = detail?.targetAgentId && this.agentManager
        ? this.agentManager.endDeityConversation(detail.targetAgentId)
        : { success: false, message: 'No open deity conversation with this villager.' }
      window.dispatchEvent(new CustomEvent('debug-deity-chat-end-result', { detail: result }))
      if (this.deityChatAutoPaused) {
        this.deityChatAutoPaused = false
        this.togglePaused()
      }
      this.updateDebugOverlay()
    })

    window.addEventListener('debug-deity-chat-open-result', (event) => {
      const detail = (event as CustomEvent<{
        success: boolean
        message: string
        deityName?: string
        agentName?: string
        targetAgentId?: string
      }>).detail
      if (detail?.success && detail.targetAgentId && detail.deityName && detail.agentName) {
        this.deityChatPanel.open(detail.targetAgentId, detail.agentName, detail.deityName)
      }
    })
    window.addEventListener('debug-deity-chat-send-result', (event) => {
      const detail = (event as CustomEvent<{ success: boolean; message: string; agentReply?: string }>).detail
      this.deityChatPanel.handleSendResult(detail.success, detail.message, detail.agentReply)
    })
    window.addEventListener('debug-deity-chat-end-result', (event) => {
      const detail = (event as CustomEvent<{
        success: boolean
        message: string
        becameInsane?: boolean
        believerStrengthened?: boolean
      }>).detail
      this.deityChatPanel.handleEndResult(detail.success, detail.message, detail.becameInsane, detail.believerStrengthened)
    })

    window.addEventListener('debug-demon-action', (event) => {
      const detail = (event as CustomEvent<{
        action?: 'create' | 'command'
        demonId?: string
        prompt?: string
      }>).detail
      const result = !this.agentManager
        ? { success: false, message: 'Entity controls are unavailable.' }
        : detail?.action === 'create'
          ? this.agentManager.createDemon(detail.prompt ?? '')
          : detail?.action === 'command'
            ? this.agentManager.commandDemon(detail.demonId, detail.prompt ?? '')
            : { success: false, message: 'Choose an Entity action.' }
      window.dispatchEvent(new CustomEvent('debug-demon-action-result', { detail: result }))
      this.updateDebugOverlay()
    })
  }

  private togglePaused(): void {
    // there is no one left to simulate (until someone is brought back)
    if (this.paused && this.agentManager?.isDeserted()) {
      this.announceEnding()
      return
    }
    this.paused = !this.paused
    window.dispatchEvent(new CustomEvent('simulation-pause-changed', {
      detail: { paused: this.paused },
    }))
  }

  private placeForbiddenRelicAt(tileX: number, tileY: number): void {
    if (!this.relicPlacementState || !this.agentManager) return
    const { text, deityName } = this.relicPlacementState
    const result = this.agentManager.placeDeityForbiddenRelic(tileX, tileY, text, deityName)
    this.relicPlacementState = null
    this.hoverTile = null
    this.renderer.canvas.style.cursor = 'grab'
    window.dispatchEvent(new CustomEvent('debug-god-ability-result', { detail: result }))
    this.updateDebugOverlay()
  }

  private handleClick(e: MouseEvent): void {
    if (!this.agentManager) return

    const tileSize = this.config.tileSize
    const worldPos = this.camera.screenToWorld(
      e.clientX,
      e.clientY,
      this.canvasWidth(),
      this.canvasHeight()
    )

    const tileX = Math.floor(worldPos.x / tileSize)
    const tileY = Math.floor(worldPos.y / tileSize)

    for (const relic of this.world.relics.values()) {
      const relicTileX = Math.round(relic.position.x)
      const relicTileY = Math.round(relic.position.y)
      if (tileX === relicTileX && tileY === relicTileY) {
        this.relicInfoPanel.open(relic)
        return
      }
    }

    const picked = this.renderer.pickAgentId?.(e.clientX, e.clientY)
    if (picked) {
      this.selectAgent(picked)
      return
    }

    for (const agent of this.agentManager.getAgents()) {
      const agentTileX = Math.round(agent.state.position.x)
      const agentTileY = Math.round(agent.state.position.y)
      if (
        Math.abs(tileX - agentTileX) <= 1 &&
        Math.abs(tileY - agentTileY) <= 1
      ) {
        this.selectAgent(agent.state.id)
        return
      }
    }
  }

  private canvasWidth(): number {
    return this.renderer.canvas.clientWidth
  }

  private canvasHeight(): number {
    return this.renderer.canvas.clientHeight
  }

  public selectAgent(agentId: string | undefined): void {
    this.selectedAgentId = agentId
    this.renderer.setSelectedAgent(agentId)
    this.debugOverlay.setSelectedAgent(agentId)
    window.dispatchEvent(new CustomEvent('agent-selected', { detail: agentId }))

    if (agentId && this.agentManager) {
      const agent = this.agentManager.getAgentState(agentId)
      if (agent) {
        this.camera.setTarget(agentId)
        this.camera.followPosition(agent.position, this.config.tileSize)
      }
    } else {
      this.camera.setTarget(undefined)
    }
  }

  public initializeAgents(count: number): void {
    const lmStudioConfig: LMStudioConfig = {
      endpoint: this.config.llmEndpoint,
      model: this.config.llmModel,
      decisionTemperature: 0.3,
      dialogueTemperature: 0.8,
      timeout: 1800000,
    }

    const aiProvider = new LMStudioProvider(lmStudioConfig)

    this.agentManager = new AgentManager(
      this.world,
      this,
      aiProvider,
      this.eventBus
    )
    // chronicle pictures are taken by the 3D renderer; the 2D view has no camera to direct
    this.agentManager.setIllustrator(this.renderer.captureShot ? (shot) => this.renderer.captureShot!(shot) : null)
    this.agentManager.initialize(count)
  }

  /**
   * `saved` is the village the save service handed back (null: use browser storage, or start afresh).
   */
  start(saved?: SaveEnvelope['state'] | null): void {
    this.preloaded = saved ?? null
    if (!this.restoreState()) {
      this.world.generate(this.config.agentCount + 4)
      this.initializeAgents(this.config.agentCount)
    }

    const selectedAgent = this.selectedAgentId
      ? this.agentManager?.getAgentState(this.selectedAgentId)
      : undefined
    const firstAgent = this.agentManager?.getAgents()?.[0]
    if (selectedAgent) this.selectAgent(selectedAgent.id)
    else if (firstAgent) this.selectAgent(firstAgent.state.id)

    this.running = true
    this.lastTick = performance.now()
    this.gameLoop()
    if (this.ending) this.announceEnding()
    // pictures the run took in earlier sessions
    if (backend.available && backend.currentRunId && this.preloaded) {
      void backend.downloadImages((id, url) => { chronicleImages.put(id, url); chronicleImages.announce(id) })
    }
  }

  stop(): void {
    this.running = false
  }

  // A new Cosmic Entity village: give it something to react to straight away.
  beginEntityOpening(): void {
    this.agentManager?.beginEntityOpening()
  }

  private gameLoop = (): void => {
    if (!this.running) return

    const now = performance.now()
    const delta = Math.min(now - this.lastTick, SimulationManager.MAX_TICK_MS)

    if (delta >= this.config.tickRate) {
      this.lastTick = now

      if (!this.paused) {
        this.updateLoadThrottle(now)
        const adjustedDelta = delta * this.speedMultiplier * this.loadThrottle
        this.simTime += adjustedDelta

        this.updateDayNight(adjustedDelta)
        this.updateWeather()

        if (this.agentManager) {
          this.agentManager.update(adjustedDelta, this.simTime)
        }
      }

      this.updateCameraMovement(delta)

      this.persistenceTimer += delta
      if (this.persistenceTimer >= SimulationManager.SAVE_INTERVAL_MS) {
        this.persistenceTimer = 0
        this.saveState()
      }
      this.endingTimer += delta
      if (this.endingTimer >= 1000) {
        this.endingTimer = 0
        this.history.record(this.getAgentsArray(), this.gameMinute())
        this.history.rumours.record(this.agentManager?.getRumours() ?? [], this.gameMinute(), this.simTime)
        this.checkEnding()
        this.autoSave()
      }

      this.updateSelectedAgentFollow()
      this.camera.update()
      const agentsArray = this.getAgentsArray()
      const llmQueries = this.agentManager?.getLLMQueryStats() ?? { made: 0, successful: 0 }
      this.renderer.render(agentsArray, this.dayNight, this.weather, {
        paused: this.paused,
        speedMultiplier: this.speedMultiplier,
        eventCount: this.events.length,
        rumourCount: this.agentManager?.getRumours().length ?? 0,
        rumourImpactCounts: this.agentManager?.getRumourImpactCounts() ?? {},
        recentDialogue: this.agentManager?.getRecentDialogue() ?? {},
        llmQueries,
        conversationChanceMultiplier: this.config.conversationChanceMultiplier,
        rumourPropagationMultiplier: this.config.rumourPropagationMultiplier,
        inventedRumourProbability: this.config.inventedRumourProbability,
        rumourExtremeBeliefProbability: this.config.rumourExtremeBeliefProbability,
        relicPlacementPreview: this.relicPlacementState ? (this.hoverTile ?? undefined) : undefined,
        worldEvent: this.agentManager?.getWorldEventVisual() ?? null,
      })
      this.feedAudio(agentsArray)
      this.hudPanel.update(agentsArray, this.dayNight, this.weather, {
        paused: this.paused,
        speedMultiplier: this.speedMultiplier,
        eventCount: this.events.length,
        rumourCount: this.agentManager?.getRumours().length ?? 0,
        llmQueries,
        llmLoad: this.agentManager?.getLLMLoad() ?? null,
        loadThrottle: this.loadThrottle,
        crisis: this.agentManager?.getNarrativeStatus() ?? '',
      })

      this.debugUpdateTimer += delta
      if (this.debugUpdateTimer >= 500) {
        this.debugUpdateTimer = 0
        this.updateDebugOverlay()
      }
    }

    requestAnimationFrame(this.gameLoop)
  }

  private audioCorruption = 0
  private audioCorruptionAt = 0

  private feedAudio(agents: AgentState[]): void {
    const now = performance.now()
    if (now - this.audioCorruptionAt > 2500) {
      this.audioCorruptionAt = now
      let max = 0
      for (const row of this.world.tiles) for (const tile of row) if (tile.corruption && tile.corruption > max) max = tile.corruption
      this.audioCorruption = max
    }
    let alive = 0
    let mad = 0
    let demon = false
    let churchConverted = false
    for (const a of agents) {
      if (!a.alive) continue
      alive++
      // the Church of Christ's cult object is refounded under a hidden name when its priest is corrupted
      if (a.cult?.id.startsWith('cult_christian_') && a.cult.name !== 'The Church of Christ') churchConverted = true
      if (a.madness) mad++
      if (a.demon) demon = true
    }
    const moments = this.agentManager?.getStoryMoments() ?? []
    audio.update({
      hour: this.dayNight.hour,
      day: this.dayNight.day,
      paused: this.paused,
      weather: this.weather.condition,
      corruption: this.audioCorruption,
      crisis: !!this.agentManager?.getNarrativeStatus(),
      demon,
      alive,
      madCount: mad,
      storyReady: moments.filter((m) => m.status === 'ready' && (m.format ?? 'chronicle') === 'chronicle').length,
      churchConverted,
      policyCount: this.agentManager?.getPolicySessions().length ?? 0,
      endTimes: this.agentManager?.isNearingEnd() ?? false,
      ended: this.ending !== null,
    })
  }

  private updateDebugOverlay(): void {
    if (!this.agentManager) return

    if (this.debugOverlay.isVisible()) {
      this.debugOverlay.updateAgentStates(
        this.getAgentsArray(),
        this.agentManager.getLLMRequestStatuses(),
        this.agentManager.getAgentActivityStatuses(),
        this.agentManager.getAgentDebugDetails(),
        (this.dayNight.day - 1) * 1440 + this.dayNight.hour * 60 + this.dayNight.minute
      )
      this.debugOverlay.updateRumours(
        this.agentManager.getRumours(),
        this.getAgentsArray()
      )
    }

    this.debugOverlay.updateRumourTracker(
      this.agentManager.getRumours(),
      this.getAgentsArray()
    )
    this.debugOverlay.updateCultsAndGroups(
      this.getAgentsArray(),
      this.agentManager.getAgentDebugDetails(),
      this.agentManager.getAgentActivityStatuses(),
      (this.dayNight.day - 1) * 1440 + this.dayNight.hour * 60 + this.dayNight.minute
    )
    const godState = this.agentManager.getGodInterventionState()
    this.debugOverlay.updateGodControls(this.getAgentsArray(), godState, this.agentManager.getUnblessedRelics())
    this.entityHud?.update(this.getAgentsArray(), godState, this.agentManager.getInvestigatorStatus())
    if (this.casebook) {
      if (getMode() === 'entity') {
        // open once the chronicle or the Gazette has covered an investigator's arrival
        const moments = this.agentManager.getStoryMoments()
        const investigators = new Set(this.getAgentsArray().filter((a) => a.outsider?.kind === 'investigator').map((a) => a.id))
        this.casebook.setUnlocked(moments.some((m) => m.status !== 'pending' && (
          m.kind === 'investigator_called' || m.kind === 'investigator_successor' || m.kind === 'investigator_party' ||
          (m.kind === 'news_arrival' && m.agentId !== undefined && investigators.has(m.agentId))
        )))
      }
      this.casebook.update()
    }

    this.conversationPanel.update(this.agentManager.getAgents())
    this.courtPanel.update(this.agentManager.getRumours(), this.getAgentsArray())
    this.policyPanel.update(this.agentManager.getPolicySessions(), this.getAgentsArray())
    this.storyNarrationPanel.update(this.agentManager.getStoryMoments())
    this.storyLogPanel.update(this.agentManager.getStoryMoments())
    this.gazettePanel.update(this.agentManager.getStoryMoments())
  }

  private updateSelectedAgentFollow(): void {
    if (this.selectedAgentId && this.agentManager) {
      const agent = this.agentManager.getAgentState(this.selectedAgentId)
      if (agent) {
        this.camera.followPosition(agent.position, this.config.tileSize)
      }
    }
  }

  private updateCameraMovement(deltaMs: number): void {
    if (this.selectedAgentId) return

    const speed = 0.15 * (deltaMs / 16) * this.config.tileSize
    let dx = 0
    let dy = 0

    if (this.keys.get('w') || this.keys.get('ArrowUp')) dy -= speed
    if (this.keys.get('s') || this.keys.get('ArrowDown')) dy += speed
    if (this.keys.get('a') || this.keys.get('ArrowLeft')) dx -= speed
    if (this.keys.get('d') || this.keys.get('ArrowRight')) dx += speed

    if (dx !== 0 || dy !== 0) {
      this.camera.pan(dx, dy)
    }
  }

  private updateDayNight(deltaMs: number): void {
    advanceDayNight(this.dayNight, deltaMs)
  }

  private updateWeather(): void {
    const change = advanceWeather(this.weather, this.dayNight, this.nextWeatherChangeMinute)
    if (!change) return
    this.nextWeatherChangeMinute = change.nextChangeMinute
    if (!change.weather) return
    const previous = this.weather.condition
    this.weather = change.weather
    this.logEvent(weatherEvent(previous, change.weather, this.getActiveAgents().map((agent) => agent.id)))
  }

  public setWeatherByDivineIntervention(condition: WeatherCondition): WeatherCondition {
    const previous = this.weather.condition
    const absoluteMinute =
      (this.dayNight.day - 1) * 1440 + this.dayNight.hour * 60 + this.dayNight.minute
    const temperatureRanges: Record<WeatherCondition, [number, number]> = {
      clear: [23, 31],
      cloudy: [20, 27],
      rain: [18, 24],
      storm: [17, 22],
    }
    const [minimum, maximum] = temperatureRanges[condition]
    this.weather = {
      condition,
      temperatureC: Math.round(minimum + Math.random() * (maximum - minimum)),
      hazardousOutdoors: condition === 'rain' || condition === 'storm',
      changedAtMinute: absoluteMinute,
    }
    this.nextWeatherChangeMinute = absoluteMinute + 180
    return previous
  }

  getWorld(): World {
    return this.world
  }

  getCamera(): Camera {
    return this.camera
  }

  getAgentsArray(): AgentState[] {
    return Array.from(this.agents.values())
  }

  getAgent(id: string): AgentState | undefined {
    return this.agents.get(id)
  }

  addAgent(agent: AgentState): void {
    this.agents.set(agent.id, agent)
  }

  removeAgent(id: string): void {
    this.agents.delete(id)
    if (this.selectedAgentId === id) this.selectAgent(undefined)
  }

  hasAgent(id: string): boolean {
    return this.agents.has(id)
  }

  getActiveAgents(): AgentState[] {
    return Array.from(this.agents.values()).filter((a) => a.alive)
  }

  logEvent(event: Omit<SimulationEvent, 'id' | 'timestamp'>): string {
    const eventId = `event_${this.eventCounter++}`
    const fullEvent: SimulationEvent = {
      ...event,
      id: eventId,
      timestamp: this.simTime,
    }
    this.events.push(fullEvent)
    this.eventBus.emit({
      type: event.type,
      agentId: event.agentId,
      actionType: event.actionType,
      targetId: event.targetId,
      outcome: event.outcome,
      description: event.description,
      causationIds: event.causationIds,
      worldStateDelta: event.worldStateDelta,
      observers: event.observers,
    })
    return eventId
  }

  getEvents(): SimulationEvent[] {
    return this.events
  }

  getEventsByAgent(agentId: string): SimulationEvent[] {
    return this.events.filter((e) => e.agentId === agentId)
  }

  getEventsByType(actionType: ActionType): SimulationEvent[] {
    return this.events.filter((e) => e.actionType === actionType)
  }

  private gameMinute(): number {
    return this.dayNight.day * 1440 + this.dayNight.hour * 60 + this.dayNight.minute
  }

  getSimTime(): number {
    return this.simTime
  }

  getDayNight(): DayNightCycle {
    return this.dayNight
  }

  getWeather(): WeatherState {
    return this.weather
  }

  getConfig(): SimulationConfig {
    return this.config
  }

  isPaused(): boolean {
    return this.paused
  }

  getSelectedAgentId(): string | undefined {
    return this.selectedAgentId
  }

  getDebugOverlay(): DebugOverlay {
    return this.debugOverlay
  }

  getEventBus(): EventBus {
    return this.eventBus
  }

  // The whole village as one JSON-able object: the world, every villager and system, the event log and the
  // story so far (chronicle, village paper, world events).
  private buildState(): Record<string, unknown> {
    return {
        version: 1,
        mode: getMode(),
        mapWidth: this.config.mapWidth,
        mapHeight: this.config.mapHeight,
        world: {
          tiles: this.world.tiles,
          buildings: Array.from(this.world.buildings.entries()),
          objects: Array.from(this.world.objects.entries()),
          relics: Array.from(this.world.relics.entries()),
          structures: Array.from(this.world.structures.entries()),
          ruins: Array.from(this.world.ruins.entries()),
        },
        agents: this.agentManager?.createSnapshot() ?? {},
        events: this.events,
        eventBusEvents: this.eventBus.toJSON(),
        eventCounter: this.eventCounter,
        simTime: this.simTime,
        dayNight: this.dayNight,
        weather: this.weather,
        nextWeatherChangeMinute: this.nextWeatherChangeMinute,
        paused: this.paused,
        speedMultiplier: this.speedMultiplier,
        selectedAgentId: this.selectedAgentId,
        ending: this.ending,
        history: this.history.export(),
    }
  }

  private buildEnvelope(): SaveEnvelope | null {
    if (!this.agentManager) return null
    const { living, dead } = this.agentManager.getPopulation()
    return {
      meta: {
        day: this.dayNight.day,
        simMinutes: this.dayNight.day * 1440 + this.dayNight.hour * 60 + this.dayNight.minute,
        living,
        dead,
        ...(this.ending ? { ending: this.ending } : {}),
      },
      state: this.buildState(),
    }
  }

  // Browser storage keeps the village between page loads (as it always has). Named saves on the save
  // service are separate and written only when asked (Options → Save).
  private saveState(): void {
    if (!this.agentManager || this.resettingState) return
    try {
      localStorage.setItem(SimulationManager.STORAGE_KEY, JSON.stringify(this.buildState()))
    } catch (error) {
      console.warn('[Simulation] Could not persist village state:', error)
    }
  }

  private async saveToBackend(kind: SaveKind, label: string): Promise<unknown> {
    if (!backend.available || this.resettingState) return null
    const envelope = this.buildEnvelope()
    if (!envelope) return null
    const info = await backend.save(envelope, kind, label, chronicleImages.entries())
    if (!info) console.warn('[Simulation] The save service did not take the village.')
    return info
  }

  // With autosave on, the village is written to its session every few minutes of real time (only if it
  // has moved since), and once more when it ends and the last of its story has been written.
  private autoSave(): void {
    const setting = autoSaveSetting()
    if (!setting.enabled || !backend.available || backend.busy || this.resettingState || !this.agentManager) return
    if (this.ending && !this.endingSaved && !this.agentManager.hasPendingStory()) {
      this.endingSaved = true
      void this.saveToBackend('ending', `The end: ${this.ending.title}`).then((info) => { if (!info) this.endingSaved = false })
      return
    }
    if (Date.now() - this.lastAutoSaveAt < setting.minutes * 60_000 || this.simTime === this.lastAutoSaveSimTime) return
    this.lastAutoSaveAt = Date.now()
    this.lastAutoSaveSimTime = this.simTime
    void this.saveToBackend('auto', `Autosave ${stamp()}`)
  }

  // The village's end (see AgentManager.getEnding): stop where it stands and say so. A village that had
  // already ended with survivors stops again once the last of them is gone.
  private checkEnding(): void {
    if (!this.agentManager) return
    // the last villager's death is first written up in the paper, then the village ends
    if (this.agentManager.hasPendingDeaths()) return
    const deserted = this.agentManager.isDeserted()
    // someone was brought back to an empty village: it has not ended after all
    const emptyKind = ['village_empty', 'entity_killed_all', 'entity_remains'].includes(this.ending?.kind ?? '')
    if (!deserted && emptyKind) { this.ending = null; this.endingSaved = false }
    if (this.ending && (!deserted || emptyKind)) return
    const ending = this.agentManager.getEnding()
    if (!ending) return
    this.ending = { ...ending, day: this.dayNight.day }
    this.endingSaved = false
    this.paused = true
    window.dispatchEvent(new CustomEvent('simulation-pause-changed', { detail: { paused: true } }))
    console.log(`[Simulation] The village has reached its end: ${ending.title} (day ${this.dayNight.day})`)
    this.agentManager.recordEnding(ending)
    this.announceEnding()
  }

  private announceEnding(): void {
    if (this.ending) window.dispatchEvent(new CustomEvent('village-ending', { detail: this.ending }))
  }

  private restoreState(): boolean {
    try {
      let saved = this.preloaded as any
      if (!saved) {
        const raw = localStorage.getItem(SimulationManager.STORAGE_KEY)
        if (!raw) return false
        saved = JSON.parse(raw)
      }
      if (
        saved.version !== 1 ||
        saved.mapWidth !== this.config.mapWidth ||
        saved.mapHeight !== this.config.mapHeight
      ) return false

      this.world.tiles = saved.world.tiles
      this.world.buildings = new Map(saved.world.buildings ?? [])
      // the doctor's building is a clinic, whatever an older village called it
      for (const b of this.world.buildings.values()) {
        if (b.type === 'apothecary' as typeof b.type) {
          if (['Herbalist’s Apothecary', 'House of Physic', 'Doctor’s Surgery', 'Whitcomb’s Drug Store'].includes(b.name)) b.name = 'Village Clinic'
          b.description = 'The doctor’s clinic: a waiting room, a consulting room and a small dispensary of glass bottles and a brass scale.'
        }
      }
      // an older village had a smithy where the fisherman's pier now stands
      for (const b of this.world.buildings.values()) {
        if ((b.type as string) === 'smithy') {
          b.type = 'pier' as typeof b.type
          b.name = b.name === 'The Village Smithy' || b.name === 'Ironfire Forge' ? 'Hallett’s Pier' : b.name
          b.description = 'A weathered boathouse and wooden pier where the fisherman keeps his boat, mends nets and cleans the catch.'
        }
      }
      this.world.objects = new Map(saved.world.objects ?? [])
      this.world.relics = new Map(saved.world.relics ?? [])
      this.world.structures = new Map(saved.world.structures ?? [])
      this.world.ruins = new Map(saved.world.ruins ?? [])
      const repairedBuildings = this.world.repairBuildingOverlaps()
      if (repairedBuildings > 0) {
        console.log(`[Simulation] Repositioned ${repairedBuildings} overlapping saved building${repairedBuildings === 1 ? '' : 's'}`)
      }
      this.events = saved.events ?? []
      this.eventCounter = saved.eventCounter ?? this.events.length
      this.simTime = saved.simTime ?? 0
      this.dayNight = saved.dayNight ?? this.dayNight
      this.weather = saved.weather ?? this.weather
      this.nextWeatherChangeMinute = saved.nextWeatherChangeMinute ?? 480
      this.paused = saved.paused ?? false
      this.speedMultiplier = saved.speedMultiplier ?? 1
      this.eventBus.restore(saved.eventBusEvents ?? [])
      this.initializeAgents(0)
      this.agentManager!.restoreSnapshot(saved.agents)
      // a village from before there were monuments gets them now, clear of wherever anyone is or is headed
      if (!saved.world.structures) {
        const inUse = this.getAgentsArray().flatMap((a) => [a.position, ...a.path])
        placeStructures(this.world, [...inUse, ...Array.from(this.world.relics.values(), (r) => r.position)])
      }
      this.selectedAgentId = saved.selectedAgentId
      this.ending = saved.ending ?? null
      this.history.restore(saved.history)
      this.endingSaved = !!this.ending
      console.log(`[Simulation] Restored village state from ${this.preloaded ? 'the save service' : 'browser storage'}`)
      return true
    } catch (error) {
      console.warn('[Simulation] Saved village state was invalid; starting fresh:', error)
      return false
    }
  }

  getConversationPanel(): ConversationPanel {
    return this.conversationPanel
  }
}
