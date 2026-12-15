import { isPotent } from '@/utils/Obsession'
import { LLMPerformanceStats } from '@/ai/AIProvider'
import { AgentState, DayNightCycle, WeatherState } from '@/types'
import { World } from '@/world/World'

interface HUDSimulationState {
  paused: boolean
  speedMultiplier: number
  eventCount: number
  rumourCount: number
  llmQueries: { made: number; successful: number }
  llmLoad?: { waiting: number; capacity: number; autopilot?: number; performance: LLMPerformanceStats } | null
  loadThrottle?: number
  crisis?: string
}

// World-state readout, pinned to the top-left of the viewport. Lives in the
// DOM rather than as canvas/Phaser draw calls -- it's fixed-position text
// with no need to pan/zoom with the map, same reasoning as the other panels
// in this directory (DebugOverlay, ConversationPanel, etc).
export class HUDPanel {
  private world: World
  private lineElements: {
    time: HTMLElement
    brightness: HTMLElement
    weather: HTMLElement
    crisis: HTMLElement
    alive: HTMLElement
    dead: HTMLElement
    buildings: HTMLElement
    rumours: HTMLElement
    events: HTMLElement
    simulation: HTMLElement
    llm: HTMLElement
    llmLoad: HTMLElement
    corruption: HTMLElement
    relics: HTMLElement
  }

  constructor(world: World) {
    this.world = world

    const container = document.createElement('div')
    container.id = 'world-hud'
    // Styled by theme.css: a ledger card. Each stat is a label/value row.
    container.innerHTML = `
      <div class="hud-masthead">
        <div class="hud-title">The Village Gazette</div>
        <div class="hud-sub" data-line="time"></div>
      </div>
      <div class="hud-weather" data-line="weather"></div>
      <div class="hud-crisis" data-line="crisis" hidden></div>
      <div class="hud-grid">
        <div><span>Living</span><b data-line="alive"></b></div>
        <div><span>Departed</span><b data-line="dead"></b></div>
        <div><span>Buildings</span><b data-line="buildings"></b></div>
        <div><span>Rumours</span><b data-line="rumours"></b></div>
        <div><span>Events</span><b data-line="events"></b></div>
        <div><span>Light</span><b data-line="brightness"></b></div>
      </div>
      <div class="hud-rule"></div>
      <div class="hud-row" data-line="simulation"></div>
      <div class="hud-row hud-dim" data-line="llmLoad"></div>
      <div class="hud-rule"></div>
      <div class="hud-row" data-line="corruption"></div>
      <div class="hud-row" data-line="relics"></div>
    `
    document.body.appendChild(container)

    const q = (k: string): HTMLElement => container.querySelector(`[data-line="${k}"]`)!
    this.lineElements = {
      time: q('time'),
      brightness: q('brightness'),
      weather: q('weather'),
      crisis: q('crisis'),
      alive: q('alive'),
      dead: q('dead'),
      buildings: q('buildings'),
      rumours: q('rumours'),
      events: q('events'),
      simulation: q('simulation'),
      llm: document.createElement('span'), // folded into the queue line's tooltip
      llmLoad: q('llmLoad'),
      corruption: q('corruption'),
      relics: q('relics'),
    }
  }

  update(agents: AgentState[], dayNight: DayNightCycle, weather: WeatherState, simulation: HUDSimulationState): void {
    const timeStr = `${dayNight.hour.toString().padStart(2, '0')}:${Math.floor(dayNight.minute).toString().padStart(2, '0')}`
    const alive = agents.filter((a) => a.alive).length
    const dead = agents.filter((a) => !a.alive).length

    this.lineElements.time.textContent = `Day ${dayNight.day} · ${timeStr} · ${dayNight.isDaytime ? '☀ day' : '☾ night'}`
    this.lineElements.brightness.textContent = `${Math.round(dayNight.brightness * 100)}%`
    const icon = { clear: dayNight.isDaytime ? '☀' : '☾', cloudy: '☁', rain: '☂', storm: '⛈' }[weather.condition] ?? ''
    this.lineElements.weather.textContent = `${icon} ${weather.condition[0].toUpperCase()}${weather.condition.slice(1)} · ${weather.temperatureC}°C${weather.hazardousOutdoors ? ' · hazardous outdoors' : ''}`
    this.lineElements.weather.classList.toggle('hud-hazard', !!weather.hazardousOutdoors)
    this.lineElements.crisis.hidden = !simulation.crisis
    this.lineElements.crisis.textContent = simulation.crisis ? `⚠ ${simulation.crisis}` : ''
    this.lineElements.alive.textContent = String(alive)
    this.lineElements.dead.textContent = String(dead)
    this.lineElements.buildings.textContent = String(this.world.buildings.size)
    this.lineElements.rumours.textContent = String(simulation.rumourCount)
    this.lineElements.events.textContent = String(simulation.eventCount)

    const throttle = simulation.loadThrottle ?? 1
    const slowed = throttle < 0.99 ? `  |  slowed to ${(simulation.speedMultiplier * throttle).toFixed(2)}x (model busy)` : ''
    this.lineElements.simulation.textContent = `${simulation.paused ? '❚❚ Paused' : '▶ Running'} · ${simulation.speedMultiplier}x${slowed}`
    this.lineElements.simulation.dataset.state = simulation.paused ? 'paused' : 'running'

    this.lineElements.llm.textContent = `Oracle queries: ${simulation.llmQueries.made} (${simulation.llmQueries.successful} answered)`
    const load = simulation.llmLoad
    if (load) {
      const { performance: p } = load
      const seconds = (ms: number) => (ms / 1000).toFixed(1)
      const cached = p.promptTokens > 0 ? Math.round((p.cachedPromptTokens / p.promptTokens) * 100) : 0
      this.lineElements.llmLoad.textContent =
        `Oracle · ${load.waiting} queued · avg ${seconds(p.averageLatencyMs)}s`
      this.lineElements.llmLoad.title = `${load.waiting} waiting, ${p.inFlight} in flight, avg ${seconds(p.averageLatencyMs)}s, cache ${cached}%, autopilot ${load.autopilot ?? 0}. ${this.lineElements.llm.textContent}`
      // Amber when villagers are queueing behind a slow model, so a "frozen" one is explained.
      this.lineElements.llmLoad.dataset.state = load.waiting >= load.capacity * 2 || p.averageLatencyMs > 15000 ? 'warn' : ''
    }

    const corruption = this.computeCorruptionStats()
    this.lineElements.corruption.textContent = corruption.count > 0
      ? `Taint: ${corruption.count} tile(s) · peak ${Math.round(corruption.max * 100)}%`
      : 'Taint: none detected'
    this.lineElements.corruption.dataset.state = corruption.count > 0 ? 'taint' : ''

    const relics = this.computeRelicStats()
    this.lineElements.relics.textContent = relics.total > 0
      ? `Relics: ${relics.total} left behind · ${relics.forbidden} forbidden`
      : 'Relics: none left behind'
    this.lineElements.relics.dataset.state = relics.forbidden > 0 ? 'forbidden' : relics.total > 0 ? 'relic' : ''
  }

  private computeRelicStats(): { total: number; forbidden: number } {
    let total = 0
    let forbidden = 0
    for (const relic of this.world.relics.values()) {
      total++
      if (relic.containsForbiddenKnowledge && isPotent(relic)) forbidden++
    }
    return { total, forbidden }
  }

  private computeCorruptionStats(): { count: number; max: number } {
    let count = 0
    let max = 0
    for (const row of this.world.tiles) {
      for (const tile of row) {
        if (!tile.corruption) continue
        count++
        if (tile.corruption > max) max = tile.corruption
      }
    }
    return { count, max }
  }
}
