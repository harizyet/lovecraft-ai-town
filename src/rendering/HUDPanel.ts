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
    population: HTMLElement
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
    container.style.cssText = `
      position: fixed;
      top: 15px;
      left: 15px;
      width: 390px;
      padding: 10px 12px;
      background: rgba(0, 0, 0, 0.7);
      border: 1px solid rgba(150, 206, 180, 0.65);
      color: #fff;
      font: 13px sans-serif;
      line-height: 18px;
      pointer-events: none;
      z-index: 10;
    `
    container.innerHTML = `
      <div style="font: bold 14px sans-serif; color: #96ceb4; margin-bottom: 4px;">World State</div>
      <div data-line="time"></div>
      <div data-line="brightness"></div>
      <div data-line="weather"></div>
      <div data-line="population"></div>
      <div data-line="events"></div>
      <div data-line="simulation"></div>
      <div data-line="llm"></div>
      <div data-line="llmLoad"></div>
      <div data-line="corruption"></div>
      <div data-line="relics"></div>
    `
    document.body.appendChild(container)

    this.lineElements = {
      time: container.querySelector('[data-line="time"]')!,
      brightness: container.querySelector('[data-line="brightness"]')!,
      weather: container.querySelector('[data-line="weather"]')!,
      population: container.querySelector('[data-line="population"]')!,
      events: container.querySelector('[data-line="events"]')!,
      simulation: container.querySelector('[data-line="simulation"]')!,
      llm: container.querySelector('[data-line="llm"]')!,
      llmLoad: container.querySelector('[data-line="llmLoad"]')!,
      corruption: container.querySelector('[data-line="corruption"]')!,
      relics: container.querySelector('[data-line="relics"]')!,
    }
  }

  update(agents: AgentState[], dayNight: DayNightCycle, weather: WeatherState, simulation: HUDSimulationState): void {
    const timeStr = `${dayNight.hour.toString().padStart(2, '0')}:${Math.floor(dayNight.minute).toString().padStart(2, '0')}`
    const alive = agents.filter((a) => a.alive).length
    const dead = agents.filter((a) => !a.alive).length

    this.lineElements.time.textContent = `Day ${dayNight.day}  |  ${timeStr}  |  ${dayNight.isDaytime ? 'Daytime' : 'Nighttime'}`
    this.lineElements.brightness.textContent = `Brightness: ${Math.round(dayNight.brightness * 100)}%`
    this.lineElements.weather.textContent = `Weather: ${weather.condition}  |  ${weather.temperatureC}°C${weather.hazardousOutdoors ? '  |  Hazardous' : ''}`
    this.lineElements.population.textContent = `Population: ${alive} alive, ${dead} dead  |  Buildings: ${this.world.buildings.size}`
    this.lineElements.events.textContent = `Events: ${simulation.eventCount}  |  Rumours: ${simulation.rumourCount}`

    const throttle = simulation.loadThrottle ?? 1
    const slowed = throttle < 0.99 ? `  |  slowed to ${(simulation.speedMultiplier * throttle).toFixed(2)}x (model busy)` : ''
    this.lineElements.simulation.textContent = `Simulation: ${simulation.paused ? 'Paused' : 'Running'}  |  Speed: ${simulation.speedMultiplier}x${slowed}`
    this.lineElements.simulation.style.color = simulation.paused ? '#ffb74d' : '#81c784'

    this.lineElements.llm.textContent = `LLM queries: ${simulation.llmQueries.made}  |  Successful: ${simulation.llmQueries.successful}`
    const load = simulation.llmLoad
    if (load) {
      const { performance: p } = load
      const seconds = (ms: number) => (ms / 1000).toFixed(1)
      const cached = p.promptTokens > 0 ? Math.round((p.cachedPromptTokens / p.promptTokens) * 100) : 0
      this.lineElements.llmLoad.textContent =
        `LLM load: ${load.waiting} waiting  |  ${p.inFlight} in flight  |  avg ${seconds(p.averageLatencyMs)}s  |  cache ${cached}%  |  autopilot ${load.autopilot ?? 0}`
      // Amber when villagers are queueing behind a slow model, so a "frozen" one is explained.
      this.lineElements.llmLoad.style.color = load.waiting >= load.capacity * 2 || p.averageLatencyMs > 15000 ? '#ffb74d' : ''
    }

    const corruption = this.computeCorruptionStats()
    this.lineElements.corruption.textContent = corruption.count > 0
      ? `Corruption: ${corruption.count} tile(s) tainted  |  Peak: ${Math.round(corruption.max * 100)}%`
      : 'Corruption: none detected'
    this.lineElements.corruption.style.color = corruption.count > 0 ? '#ce93d8' : '#fff'

    const relics = this.computeRelicStats()
    this.lineElements.relics.textContent = relics.total > 0
      ? `Relics: ${relics.total} left behind  |  ${relics.forbidden} forbidden`
      : 'Relics: none left behind'
    this.lineElements.relics.style.color = relics.forbidden > 0 ? '#ff5252' : relics.total > 0 ? '#b39ddb' : '#fff'
  }

  private computeRelicStats(): { total: number; forbidden: number } {
    let total = 0
    let forbidden = 0
    for (const relic of this.world.relics.values()) {
      total++
      if (relic.containsForbiddenKnowledge) forbidden++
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
