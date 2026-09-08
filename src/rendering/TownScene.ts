import Phaser from 'phaser'
import { TileType, BuildingType, SimulationConfig, DayNightCycle, AgentState, EmotionalState, WeatherState } from '@/types'
import { World } from '@/world/World'
import { Camera } from '@/rendering/Camera'
import { getJobIcon } from '@/utils/JobIcons'
import { WeatherEffects } from '@/rendering/WeatherEffects'

export interface TownSceneSimulationState {
  paused: boolean
  speedMultiplier: number
  eventCount: number
  rumourCount: number
  rumourImpactCounts: Record<string, number>
  llmQueries: { made: number; successful: number }
  conversationChanceMultiplier: number
  rumourPropagationMultiplier: number
  inventedRumourProbability: number
  rumourExtremeBeliefProbability: number
  relicPlacementPreview?: { x: number; y: number }
}

interface RenderSnapshot {
  agents: AgentState[]
  dayNight: DayNightCycle
  weather: WeatherState
  simulation: TownSceneSimulationState
}

// The world view: tiles, buildings, agents, weather and the day/night tint.
// Everything here is retained Phaser GameObjects (Graphics + pooled Text)
// updated in place every tick, rather than the immediate-mode canvas redraw
// this replaced -- the actual architectural win of the Phaser migration.
// The DOM panels (DebugOverlay, ConversationPanel, HUDPanel, etc.) are
// untouched by this: they overlay the page independently of whatever draws
// the game canvas.
export class TownScene extends Phaser.Scene {
  private world: World
  private camera: Camera
  private tileSize: number

  private tileColors: Record<TileType, number>
  private buildingColors: Record<BuildingType, number>
  private emotionColors: Record<EmotionalState, number>

  private worldGraphics!: Phaser.GameObjects.Graphics
  private screenGraphics!: Phaser.GameObjects.Graphics
  private weatherEffects!: WeatherEffects

  private buildingLabels = new Map<string, Phaser.GameObjects.Text>()
  private agentNameLabels = new Map<string, Phaser.GameObjects.Text>()
  private deadNameLabels = new Map<string, Phaser.GameObjects.Text>()
  private agentJobLabels = new Map<string, Phaser.GameObjects.Text>()
  private agentRumourLabels = new Map<string, Phaser.GameObjects.Text>()

  private selectedAgentId: string | undefined
  private snapshot: RenderSnapshot | null = null

  constructor(world: World, camera: Camera, config: SimulationConfig) {
    super('Town')
    this.world = world
    this.camera = camera
    this.tileSize = config.tileSize

    this.tileColors = {
      [TileType.GRASS]: 0x4a7c59,
      [TileType.ROAD]: 0x8b7355,
      [TileType.WATER]: 0x4a90d9,
      [TileType.BUILDING]: 0xc4a882,
      [TileType.TREE]: 0x2d5a27,
      [TileType.PATH]: 0xa0896c,
      [TileType.BLIGHTED]: 0x4a3b52,
      [TileType.BRACKISH_WATER]: 0x4f5330,
    }

    this.buildingColors = {
      [BuildingType.HOME]: 0xd4a574,
      [BuildingType.SHOP]: 0x8b6914,
      [BuildingType.TOWN_SQUARE]: 0xc0c0c0,
      [BuildingType.RESTAURANT]: 0x8b4513,
      [BuildingType.WORKSHOP]: 0x696969,
      [BuildingType.CHURCH]: 0xdeb887,
      [BuildingType.PARK]: 0x6b8e23,
      [BuildingType.SMITHY]: 0x55504a,
      [BuildingType.CARPENTER_WORKSHOP]: 0x9a6b3f,
      [BuildingType.MARKET]: 0xb88632,
      [BuildingType.GUARDHOUSE]: 0x787878,
      [BuildingType.APOTHECARY]: 0x718c4b,
      [BuildingType.MANOR]: 0xaa8060,
      [BuildingType.TAVERN]: 0x7f4428,
      [BuildingType.FARM]: 0x8b7d3c,
      [BuildingType.CULT_SHRINE]: 0x4a1a5c,
    }

    this.emotionColors = {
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
  }

  create(): void {
    this.worldGraphics = this.add.graphics()
    this.screenGraphics = this.add.graphics().setScrollFactor(0).setDepth(1000)

    this.weatherEffects = new WeatherEffects(
      this.scale.width,
      this.scale.height,
      this.world.width * this.tileSize,
      this.world.height * this.tileSize
    )

    this.scale.on('resize', (size: Phaser.Structs.Size) => {
      this.weatherEffects.setViewportSize(size.width, size.height)
    })

    this.cameras.main.setBackgroundColor(0x1a1a2e)
  }

  setSelectedAgent(id: string | undefined): void {
    this.selectedAgentId = id
  }

  setSnapshot(snapshot: RenderSnapshot): void {
    this.snapshot = snapshot
  }

  update(): void {
    this.applyCamera()

    this.worldGraphics.clear()
    this.renderTiles()
    this.renderBuildings()
    this.renderCorruptionOverlay()
    this.renderRelics()

    if (this.snapshot) {
      const { agents, dayNight, weather, simulation } = this.snapshot

      if (simulation.relicPlacementPreview) this.renderRelicPreview(simulation.relicPlacementPreview)
      this.renderDeadBodies(agents)
      this.renderAgents(agents, simulation.rumourImpactCounts)
      this.weatherEffects.update(weather.condition)
      this.weatherEffects.renderClouds(this.worldGraphics)

      this.screenGraphics.clear()
      this.renderDayNightOverlay(dayNight)
      this.weatherEffects.renderPrecipitation(this.screenGraphics, weather.condition)
    }
  }

  private applyCamera(): void {
    const cam = this.cameras.main
    cam.setZoom(this.camera.zoom)
    cam.setScroll(
      this.camera.position.x - cam.width / (2 * this.camera.zoom),
      this.camera.position.y - cam.height / (2 * this.camera.zoom)
    )
  }

  private renderTiles(): void {
    const g = this.worldGraphics
    for (let y = 0; y < this.world.height; y++) {
      for (let x = 0; x < this.world.width; x++) {
        const tile = this.world.getTile(x, y)
        if (!tile) continue

        const screenX = x * this.tileSize
        const screenY = y * this.tileSize

        g.fillStyle(this.tileColors[tile.type], 1)
        g.fillRect(screenX, screenY, this.tileSize, this.tileSize)

        if (tile.type === TileType.TREE) {
          this.renderTree(screenX, screenY)
        }
      }
    }
  }

  // Corruption bleeding from cult shrines, demons, or active summoning
  // rituals (see EnvironmentSystem): water is tinted brackish, other tiles
  // are tinted a sickly blight, and past a heavier threshold a translucent
  // fog patch is layered on top -- a persistent, localized haze rather than
  // the ambient, global weather overlay. Drawn as its own pass *after*
  // renderBuildings(), not folded into renderTiles(): a building's solid
  // fill rect is painted directly over its footprint's tiles, so a tint
  // applied during the base tile pass (e.g. on a blighted farm or a cult's
  // own shrine tile) would be invisibly painted over and never actually
  // seen.
  private renderCorruptionOverlay(): void {
    for (let y = 0; y < this.world.height; y++) {
      for (let x = 0; x < this.world.width; x++) {
        const tile = this.world.getTile(x, y)
        if (!tile?.corruption) continue
        this.renderCorruption(x * this.tileSize, y * this.tileSize, tile.type, tile.corruption)
      }
    }
  }

  private renderCorruption(x: number, y: number, tileType: TileType, intensity: number): void {
    const g = this.worldGraphics
    const alpha = Math.min(0.85, 0.15 + intensity * 0.7)
    const isWaterLike = tileType === TileType.WATER || tileType === TileType.BRACKISH_WATER
    const tint = isWaterLike ? 0x464a26 : 0x542e5e
    const tintAlpha = isWaterLike ? alpha : alpha * 0.75
    g.fillStyle(tint, tintAlpha)
    g.fillRect(x, y, this.tileSize, this.tileSize)

    if (intensity >= 0.5) {
      const fogAlpha = (intensity - 0.5) * 0.7
      const cx = x + this.tileSize / 2
      const cy = y + this.tileSize / 2
      this.drawRadialGlow(g, cx, cy, this.tileSize * 0.9, 0xb4beb4, fogAlpha)
    }
  }

  // Forbidden Relics (see RelicSystem): a diamond marker at the spot an
  // investigation was written up, glowing red if the findings contain
  // forbidden knowledge and purple otherwise. Drawn in the same pass slot as
  // renderCorruptionOverlay (after buildings, so it isn't painted over) but
  // before renderDeadBodies/renderAgents so agent markers stay on top of it.
  private renderRelics(): void {
    for (const relic of this.world.relics.values()) {
      const x = relic.position.x * this.tileSize
      const y = relic.position.y * this.tileSize
      const cx = x + this.tileSize / 2
      const cy = y + this.tileSize / 2
      const r = this.tileSize * 0.22
      const forbidden = relic.containsForbiddenKnowledge

      this.drawRadialGlow(this.worldGraphics, cx, cy, r * 2.4, forbidden ? 0xb41414 : 0x8264d2, forbidden ? 0.55 : 0.5)
      this.drawDiamond(this.worldGraphics, cx, cy, r, forbidden ? 0x4a0d0d : 0x2b1a4a, forbidden ? 0xff5252 : 0xb39ddb)
    }
  }

  private renderRelicPreview(preview: { x: number; y: number }): void {
    const px = preview.x * this.tileSize
    const py = preview.y * this.tileSize
    const cx = px + this.tileSize / 2
    const cy = py + this.tileSize / 2
    const r = this.tileSize * 0.22
    const g = this.worldGraphics
    g.fillStyle(0xff0000, 0.4)
    g.fillRect(px, py, this.tileSize, this.tileSize)
    this.drawDiamond(g, cx, cy, r, 0xff5252, undefined)
  }

  private renderTree(x: number, y: number): void {
    const g = this.worldGraphics
    const cx = x + this.tileSize / 2
    const cy = y + this.tileSize / 2
    const r = this.tileSize * 0.35

    g.fillStyle(0x1a4a1a, 1)
    g.fillCircle(cx, cy, r)

    g.fillStyle(0x2d6a2d, 1)
    g.fillCircle(cx - r * 0.2, cy - r * 0.2, r * 0.7)
  }

  private renderBuildings(): void {
    const g = this.worldGraphics
    const liveIds = new Set<string>()

    for (const building of this.world.buildings.values()) {
      liveIds.add(building.id)
      const x = building.position.x * this.tileSize
      const y = building.position.y * this.tileSize
      const w = building.size.x * this.tileSize
      const h = building.size.y * this.tileSize

      g.fillStyle(this.buildingColors[building.type], 1)
      g.fillRect(x, y, w, h)

      g.lineStyle(2, 0x333333, 1)
      g.strokeRect(x, y, w, h)

      if (building.type !== BuildingType.TOWN_SQUARE) {
        this.renderRoof(x, y, w)
      }

      const labelHeight = Math.max(13, this.tileSize * 0.42)
      g.fillStyle(0x000000, 0.68)
      g.fillRect(x + 2, y + h - labelHeight - 2, Math.max(0, w - 4), labelHeight)

      const label = this.getOrCreateLabel(this.buildingLabels, building.id, Math.max(9, this.tileSize * 0.27))
      label.setText(building.name)
      label.setPosition(x + w / 2, y + h - 5)
    }

    this.removeStale(this.buildingLabels, liveIds)
  }

  private renderRoof(x: number, y: number, w: number): void {
    const roofHeight = this.tileSize * 0.8
    const g = this.worldGraphics
    g.fillStyle(0x8b0000, 1)
    g.beginPath()
    g.moveTo(x - 3, y)
    g.lineTo(x + w / 2, y - roofHeight)
    g.lineTo(x + w + 3, y)
    g.closePath()
    g.fillPath()
  }

  private renderDeadBodies(agents: AgentState[]): void {
    const g = this.worldGraphics
    const liveIds = new Set<string>()

    for (const agent of agents) {
      if (agent.alive || agent.exiled) continue
      liveIds.add(agent.id)

      const x = agent.position.x * this.tileSize
      const y = agent.position.y * this.tileSize
      const cx = x + this.tileSize / 2
      const cy = y + this.tileSize / 2
      const r = this.tileSize * 0.3

      g.fillStyle(0x643232, 0.7)
      g.fillEllipse(cx, cy + r * 0.2, r * 2, r)
      g.lineStyle(1, 0x666666, 1)
      g.strokeEllipse(cx, cy + r * 0.2, r * 2, r)

      const label = this.getOrCreateLabel(this.deadNameLabels, agent.id, Math.max(8, this.tileSize * 0.2), '#aaa')
      label.setText(`RIP ${agent.name}`)
      label.setPosition(cx, y - 5)
    }

    this.removeStale(this.deadNameLabels, liveIds)
  }

  private renderAgents(agents: AgentState[], rumourImpactCounts: Record<string, number>): void {
    const g = this.worldGraphics
    const liveIds = new Set<string>()
    const liveJobIds = new Set<string>()
    const liveRumourIds = new Set<string>()

    for (const agent of agents) {
      if (!agent.alive) continue
      liveIds.add(agent.id)

      const x = agent.position.x * this.tileSize
      const y = agent.position.y * this.tileSize
      const cx = x + this.tileSize / 2
      const cy = y + this.tileSize / 2
      const r = this.tileSize * (agent.demon ? 1.4 : 0.35)

      if (agent.id === this.selectedAgentId) {
        g.lineStyle(3, 0xffd700, 1)
        g.strokeCircle(cx, cy, r + 4)
      }

      if (agent.demon) {
        this.renderDemon(cx, cy, r)
      } else {
        g.fillStyle(this.getAgentColor(agent), 1)
        g.fillCircle(cx, cy, r)
        g.lineStyle(2, 0x333333, 1)
        g.strokeCircle(cx, cy, r)
      }

      const nameLabel = this.getOrCreateLabel(this.agentNameLabels, agent.id, Math.max(9, this.tileSize * 0.25), '#fff', true)
      nameLabel.setText(agent.name)
      nameLabel.setPosition(cx, agent.demon ? cy - r - 8 : y - 5)

      this.renderHealthBar(agent, x, y)
      this.renderEmotionIcon(agent, cx, y)

      const jobLabel = this.getOrCreateLabel(this.agentJobLabels, agent.id, 11)
      const jobIconPos = this.jobIconPosition(cx, cy, r)
      jobLabel.setText(getJobIcon(agent.currentJob))
      jobLabel.setPosition(jobIconPos.x, jobIconPos.y)
      liveJobIds.add(agent.id)
      g.fillStyle(0x141414, 0.75)
      g.fillCircle(jobIconPos.x, jobIconPos.y, 8)

      const rumourCount = rumourImpactCounts[agent.id] ?? 0
      if (rumourCount > 0) {
        liveRumourIds.add(agent.id)
        this.renderRumourImpactIcon(agent.id, cx, cy, r, rumourCount)
      }
    }

    this.removeStale(this.agentNameLabels, liveIds)
    this.removeStale(this.agentJobLabels, liveJobIds)
    this.removeStale(this.agentRumourLabels, liveRumourIds)
  }

  private jobIconPosition(cx: number, cy: number, agentRadius: number): { x: number; y: number } {
    return { x: cx - agentRadius - 5, y: cy + agentRadius + 5 }
  }

  private renderDemon(cx: number, cy: number, r: number): void {
    const g = this.worldGraphics
    this.drawRadialShadedCircle(g, cx, cy, r, 0xd32f2f, 0x160000)
    g.lineStyle(3, 0xff3d00, 1)
    g.strokeCircle(cx, cy, r)

    g.fillStyle(0x130707, 1)
    g.beginPath()
    g.moveTo(cx - r * 0.65, cy - r * 0.55)
    g.lineTo(cx - r * 0.95, cy - r * 1.05)
    g.lineTo(cx - r * 0.2, cy - r * 0.72)
    g.closePath()
    g.fillPath()
    g.beginPath()
    g.moveTo(cx + r * 0.65, cy - r * 0.55)
    g.lineTo(cx + r * 0.95, cy - r * 1.05)
    g.lineTo(cx + r * 0.2, cy - r * 0.72)
    g.closePath()
    g.fillPath()

    g.fillStyle(0xffd600, 1)
    g.fillEllipse(cx - r * 0.3, cy - r * 0.15, r * 0.28, r * 0.14)
    g.fillEllipse(cx + r * 0.3, cy - r * 0.15, r * 0.28, r * 0.14)
  }

  private renderRumourImpactIcon(agentId: string, cx: number, cy: number, agentRadius: number, count: number): void {
    const iconX = cx + agentRadius + 5
    const iconY = cy - agentRadius - 7
    const g = this.worldGraphics

    g.fillStyle(0x8e44ad, 1)
    g.fillCircle(iconX, iconY, 8)
    g.beginPath()
    g.moveTo(iconX - 4, iconY + 6)
    g.lineTo(iconX - 7, iconY + 11)
    g.lineTo(iconX + 1, iconY + 7)
    g.closePath()
    g.fillPath()

    const label = this.getOrCreateLabel(this.agentRumourLabels, agentId, 10)
    label.setOrigin(0.5, 0.5)
    label.setText(count > 1 ? String(count) : '!')
    label.setPosition(iconX, iconY)
  }

  private renderEmotionIcon(agent: AgentState, cx: number, y: number): void {
    const color = this.emotionColors[agent.emotionalState]
    if (color === undefined) return

    const r = this.tileSize * 0.35
    const indicatorY = y - r - 8

    this.worldGraphics.fillStyle(color, 1)
    this.worldGraphics.fillCircle(cx, indicatorY, 3)
  }

  private getAgentColor(agent: AgentState): number {
    if (agent.demon) return 0x7f0000
    const colors = [
      0xff6b6b, 0x4ecdc4, 0x45b7d1, 0x96ceb4,
      0xfeca57, 0xff9ff3, 0x54a0ff, 0x5f27cd,
    ]
    const hash = agent.name.split('').reduce((acc: number, c: string) => acc + c.charCodeAt(0), 0)
    return colors[hash % colors.length]
  }

  private renderHealthBar(agent: AgentState, x: number, y: number): void {
    const g = this.worldGraphics
    const barWidth = this.tileSize * 0.7
    const barHeight = 4
    const barX = x + (this.tileSize - barWidth) / 2
    const barY = y + this.tileSize * 0.7

    g.fillStyle(0x333333, 1)
    g.fillRect(barX, barY, barWidth, barHeight)

    const healthPercent = agent.health / agent.maxHealth
    const healthColor = healthPercent > 0.5 ? 0x4caf50 : healthPercent > 0.25 ? 0xff9800 : 0xf44336
    g.fillStyle(healthColor, 1)
    g.fillRect(barX, barY, barWidth * healthPercent, barHeight)
  }

  private renderDayNightOverlay(dayNight: DayNightCycle): void {
    if (dayNight.brightness < 1) {
      this.screenGraphics.fillStyle(0x00001e, 1 - dayNight.brightness)
      this.screenGraphics.fillRect(0, 0, this.cameras.main.width, this.cameras.main.height)
    }
  }

  // Cheap radial-glow approximation: Phaser's Graphics fillStyle has no
  // radial gradient (only 4-corner linear gradients on rects), so a soft
  // glow is built from a handful of concentric circles fading out in alpha.
  private drawRadialGlow(g: Phaser.GameObjects.Graphics, cx: number, cy: number, maxRadius: number, color: number, maxAlpha: number, steps = 5): void {
    for (let i = steps; i >= 1; i--) {
      const t = i / steps
      g.fillStyle(color, maxAlpha * (1 - t) * 0.9)
      g.fillCircle(cx, cy, maxRadius * t)
    }
  }

  private drawRadialShadedCircle(g: Phaser.GameObjects.Graphics, cx: number, cy: number, r: number, innerColor: number, outerColor: number, steps = 6): void {
    for (let i = steps; i >= 1; i--) {
      const t = i / steps
      const color = Phaser.Display.Color.Interpolate.ColorWithColor(
        Phaser.Display.Color.ValueToColor(innerColor),
        Phaser.Display.Color.ValueToColor(outerColor),
        steps,
        i
      )
      g.fillStyle(Phaser.Display.Color.GetColor(color.r, color.g, color.b), 1)
      g.fillCircle(cx, cy, r * t)
    }
  }

  private drawDiamond(g: Phaser.GameObjects.Graphics, cx: number, cy: number, r: number, fillColor: number, strokeColor: number | undefined): void {
    g.fillStyle(fillColor, 1)
    g.beginPath()
    g.moveTo(cx, cy - r)
    g.lineTo(cx + r, cy)
    g.lineTo(cx, cy + r)
    g.lineTo(cx - r, cy)
    g.closePath()
    g.fillPath()
    if (strokeColor !== undefined) {
      g.lineStyle(1.5, strokeColor, 1)
      g.strokePath()
    }
  }

  private getOrCreateLabel(pool: Map<string, Phaser.GameObjects.Text>, key: string, fontSize: number, color = '#fff', bold = false): Phaser.GameObjects.Text {
    let label = pool.get(key)
    if (!label) {
      label = this.add.text(0, 0, '', {
        fontFamily: 'sans-serif',
        fontSize: `${fontSize}px`,
        fontStyle: bold ? 'bold' : 'normal',
        color,
      })
      label.setOrigin(0.5, 1)
      pool.set(key, label)
    }
    return label
  }

  private removeStale(pool: Map<string, Phaser.GameObjects.Text>, liveIds: Set<string>, keep?: (key: string) => boolean): void {
    for (const [key, label] of pool) {
      if (keep && !keep(key)) continue
      if (!liveIds.has(key)) {
        label.destroy()
        pool.delete(key)
      }
    }
  }

}
