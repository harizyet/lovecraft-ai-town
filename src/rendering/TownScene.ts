import Phaser from 'phaser'
import { TileType, BuildingType, SimulationConfig, DayNightCycle, AgentState, EmotionalState, WeatherState, Structure } from '@/types'
import { World } from '@/world/World'
import { Camera } from '@/rendering/Camera'
import { getJobIcon } from '@/utils/JobIcons'
import { WeatherEffects } from '@/rendering/WeatherEffects'

// Kenney's "Tiny Town" pack (CC0 -- public/tiles/tiny-town-LICENSE.txt): a
// 12x11 grid of 16x16 tiles, 1px apart. Frame index = row*COLS + col.
const TILE_ATLAS_KEY = 'tiny-town'
const TILE_COLS = 12
const frame = (col: number, row: number): number => row * TILE_COLS + col

// The pack's grass and road tiles render quite bright at this game's scale;
// a neutral-gray multiply tint scales every channel down by the same
// amount, darkening each without shifting its hue or touching the source
// art. Road gets a lighter darkening than grass since its base color starts
// closer to white already.
const GRASS_TINT = 0xafafaf
const ROAD_TINT = 0xc8c8c8
// Peak intensity a light ramps up to at full darkness -- see
// TownScene.updateAmbientLight for why this can't just be a constant.
// Phaser sums every light's contribution at a pixel before shading, with
// no cap, so any two lights whose radii overlap (a building's own
// door+window lights sit only ~1.5 tiles apart; a road's lamp posts can too
// near a crossing) add together -- keep these low enough that even two or
// three overlapping lights don't blow out to solid white. Lamp posts still
// run a bit hotter than window lights since the same light reads much
// weaker over cool-toned road/grass tiles than a building's own warm wall
// texture (see the nightLights/lampLights field comment), but nowhere near
// enough to clip on their own.
const NIGHT_LIGHT_INTENSITY = 1
const STREET_LAMP_INTENSITY = 1.8

const TILE_FRAMES = {
  grassVariants: [frame(0, 0), frame(0, 0), frame(0, 0), frame(1, 0), frame(2, 0)],
  dirt: frame(1, 2),
  // frame(7,3) is a small decorative stone-pebble accent (a handful of
  // rounded blobs on grass), meant to dot a lawn, not tile as a road --
  // repeated across a whole street it reads as scattered stone balls.
  // frame(1,9) is the plain interior of the courtyard/plaza floor (rows
  // 9-10 border the crenellated wall at (0,8)-(2,8)) and tiles cleanly as
  // flagstone.
  cobble: frame(1, 9),
  treeVariants: [frame(4, 2), frame(4, 2), frame(4, 2), frame(4, 2), frame(3, 2)],
  plaza: frame(1, 9),
}

// Each building is rendered as a tiled roof band over a tiled wall, with a
// single door stamped bottom-center -- not a literal reproduction of the
// pack's fixed-size house art (which assumes one specific footprint), but
// composed from its wall/roof/door pieces to fit whatever size World.ts
// actually generated for that building.
interface BuildingPalette {
  roof: number
  wall: number
  door: number
  window: number
}

const BUILDING_PALETTES: Record<'warm' | 'stone', BuildingPalette> = {
  warm: { roof: frame(0, 4), wall: frame(0, 6), door: frame(1, 7), window: frame(0, 7) },
  stone: { roof: frame(4, 4), wall: frame(4, 6), door: frame(5, 7), window: frame(4, 7) },
}

const BUILDING_PALETTE_BY_TYPE: Record<BuildingType, 'warm' | 'stone' | 'plaza' | 'grass'> = {
  [BuildingType.HOME]: 'warm',
  [BuildingType.TAVERN]: 'warm',
  [BuildingType.MANOR]: 'warm',
  [BuildingType.FARM]: 'warm',
  [BuildingType.RESTAURANT]: 'warm',
  [BuildingType.MARKET]: 'warm',
  [BuildingType.SHOP]: 'warm',
  [BuildingType.CHURCH]: 'stone',
  [BuildingType.WORKSHOP]: 'stone',
  [BuildingType.PIER]: 'warm',
  [BuildingType.CARPENTER_WORKSHOP]: 'stone',
  [BuildingType.GUARDHOUSE]: 'stone',
  [BuildingType.APOTHECARY]: 'stone',
  [BuildingType.CULT_SHRINE]: 'stone',
  [BuildingType.TOWN_SQUARE]: 'plaza',
  [BuildingType.PARK]: 'grass',
}

export interface TownSceneSimulationState {
  paused: boolean
  speedMultiplier: number
  eventCount: number
  rumourCount: number
  rumourImpactCounts: Record<string, number>
  recentDialogue: Record<string, string>
  llmQueries: { made: number; successful: number }
  conversationChanceMultiplier: number
  rumourPropagationMultiplier: number
  inventedRumourProbability: number
  rumourExtremeBeliefProbability: number
  relicPlacementPreview?: { x: number; y: number }
  // The world event in force (famine, drought...), for the 3D view to dress the world.
  worldEvent?: { kind: string; level: number; site?: { x: number; y: number } } | null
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

  // Flat colors kept only for the tile types the Tiny Town pack has no art
  // for (water) and the dynamic corruption/relic overlays, which tint
  // whatever's underneath regardless of what drew it.
  private waterColors: Partial<Record<TileType, number>>
  private emotionColors: Record<EmotionalState, number>

  private worldGraphics!: Phaser.GameObjects.Graphics
  private screenGraphics!: Phaser.GameObjects.Graphics
  // Real Phaser point lights, one per building window/doorway (see
  // addBuildingLights) plus a separate pool for street lamps (see
  // placeStreetLamps) -- kept apart because lamps need a much higher peak
  // intensity to read as lit at all: a warm light lands as a vivid glow
  // against a building's own warm-toned wall texture, but the same light
  // over cool-toned road/grass tiles multiplies down to a barely-visible
  // muddy tint, so it needs the extra boost to actually look like a lamp.
  // Both this and worldGraphics run through the 'Light2D' pipeline (set in
  // create()), so day/night is now real ambient-light darkening of the
  // actual world (see updateAmbientLight) instead of a flat translucent
  // veil drawn on top -- tiles, buildings, agents, and corruption all
  // darken together, and these lights genuinely illuminate whatever's near
  // them rather than being a separately-composited glow.
  private nightLights: Phaser.GameObjects.Light[] = []
  private lampLights: Phaser.GameObjects.Light[] = []
  // Every world-space object (tiles, buildings, agents, all pooled labels)
  // lives on this Layer so the UI camera below can exclude the whole group
  // in one call instead of tracking each object/pooled label individually.
  private worldLayer!: Phaser.GameObjects.Layer
  // A second camera, fixed at zoom 1 with no scroll, dedicated to true
  // screen-space overlays (day/night tint, rain, lightning). scrollFactor(0)
  // alone isn't enough for that: it cancels a Graphics object's scroll but
  // NOT the main camera's zoom, so at any zoom other than 1 a "full-screen"
  // rect drawn with scrollFactor(0) still gets scaled around the camera's
  // center -- shrinking into a floating rectangle when zoomed out, exactly
  // the day/night tint bug this fixes. It ignores worldLayer entirely
  // (rather than the main camera ignoring the UI objects) so it never
  // double-renders the world at its own zoom-1/no-scroll transform, which
  // is what produced the ghosted duplicate along the screen edges.
  private uiCamera!: Phaser.Cameras.Scene2D.Camera
  private weatherEffects!: WeatherEffects

  // Tiles, trees, and every building's shell never change shape after
  // world generation (a reload is required to regenerate the map -- see
  // debug-reset-village), except for the rare permanent
  // BLIGHTED/BRACKISH_WATER conversion (EnvironmentSystem). So the whole
  // lot is baked once into a RenderTexture instead of redrawn every frame
  // like the old canvas renderer did; renderCorruptionOverlay's per-tile
  // scan (already required every frame for the dynamic corruption tint)
  // doubles as the cheap check for when a rebake is due.
  private staticLayer!: Phaser.GameObjects.RenderTexture
  // Throwaway Image (never added to the display list) used to hand
  // RenderTexture a scaled sprite frame to stamp -- see bakeStaticLayer's
  // `stamp` helper.
  private stampImage!: Phaser.GameObjects.Image
  private bakedTileTypes: TileType[][] | null = null

  private rainEmitter!: Phaser.GameObjects.Particles.ParticleEmitter
  private rainZoneRect!: Phaser.Geom.Rectangle
  private elapsed = 0

  private buildingLabels = new Map<string, Phaser.GameObjects.Text>()
  private agentNameLabels = new Map<string, Phaser.GameObjects.Text>()
  private deadNameLabels = new Map<string, Phaser.GameObjects.Text>()
  private agentJobLabels = new Map<string, Phaser.GameObjects.Text>()
  private agentRumourLabels = new Map<string, Phaser.GameObjects.Text>()
  private speechBubbleLabels = new Map<string, Phaser.GameObjects.Text>()

  private selectedAgentId: string | undefined
  private snapshot: RenderSnapshot | null = null

  constructor(world: World, camera: Camera, config: SimulationConfig) {
    super('Town')
    this.world = world
    this.camera = camera
    this.tileSize = config.tileSize

    this.waterColors = {
      [TileType.WATER]: 0x4a90d9,
      [TileType.BLIGHTED]: 0x4a3b52,
      [TileType.BRACKISH_WATER]: 0x4f5330,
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

  preload(): void {
    // tiny-town.png is Kenney's "packed" variant -- tightly packed, no
    // spacing between frames (192x176 = exactly 12x11 16px tiles). Their
    // padded `tilemap.png` variant does have 1px gaps, but that's a
    // different, slightly larger file; using that spacing value here
    // against the packed image drifts the frame slicing out of alignment.
    this.load.spritesheet(TILE_ATLAS_KEY, '/tiles/tiny-town.png', {
      frameWidth: 16,
      frameHeight: 16,
    })
  }

  create(): void {
    this.lights.enable()
    this.lights.setAmbientColor(0xffffff)

    this.worldLayer = this.add.layer()
    this.worldGraphics = this.add.graphics().setPipeline('Light2D')
    this.worldLayer.add(this.worldGraphics)
    this.screenGraphics = this.add.graphics().setScrollFactor(0).setDepth(1000)

    // A 4x4 solid-white swatch, used to stamp flat-color tiles (water --
    // the pack has no water art) via drawFrame's tint. A stand-in Image
    // (never added to the display list) is what actually lets RenderTexture
    // draw a *scaled* stamp -- drawFrame/repeat only ever draw a frame at
    // its native 16px size, so a tree or a door is drawn by setting this
    // image's frame/scale/tint and handing the object itself to `.draw()`,
    // which respects a Game Object's own transform.
    const whiteTile = this.make.graphics({ x: 0, y: 0 }, false)
    whiteTile.fillStyle(0xffffff, 1)
    whiteTile.fillRect(0, 0, 4, 4)
    whiteTile.generateTexture('white-tile', 4, 4)
    whiteTile.destroy()
    this.stampImage = this.make.image({ x: 0, y: 0, key: TILE_ATLAS_KEY }, false).setOrigin(0, 0)

    this.weatherEffects = new WeatherEffects(
      this.scale.width,
      this.scale.height,
      this.world.width * this.tileSize,
      this.world.height * this.tileSize
    )

    this.rainZoneRect = new Phaser.Geom.Rectangle(-100, -20, this.scale.width + 200, 1)
    this.createRainTexture()
    this.rainEmitter = this.add.particles(0, 0, 'raindrop', {
      lifespan: 1200,
      speedY: { min: 500, max: 900 },
      speedX: { min: 40, max: 110 },
      scaleY: { min: 0.8, max: 1.4 },
      alpha: { min: 0.25, max: 0.55 },
      tint: 0xb4c8e6,
      quantity: 2,
      frequency: 30,
    }).setScrollFactor(0).setDepth(999)
    this.rainEmitter.setEmitZone(new Phaser.GameObjects.Particles.Zones.RandomZone(
      this.rainZoneRect as unknown as Phaser.Types.GameObjects.Particles.RandomZoneSource
    ))
    this.rainEmitter.stop()

    this.uiCamera = this.cameras.add(0, 0, this.scale.width, this.scale.height)
    this.uiCamera.setScroll(0, 0)
    this.uiCamera.setZoom(1)
    this.cameras.main.ignore([this.screenGraphics, this.rainEmitter])
    this.uiCamera.ignore(this.worldLayer)

    this.scale.on('resize', (size: Phaser.Structs.Size) => {
      this.weatherEffects.setViewportSize(size.width, size.height)
      this.rainZoneRect.width = size.width + 200
      this.uiCamera.setSize(size.width, size.height)
    })

    this.cameras.main.setBackgroundColor(0x1a1a2e)
    this.bakeStaticLayer()
  }

  private createRainTexture(): void {
    const g = this.make.graphics({ x: 0, y: 0 }, false)
    g.lineStyle(2, 0xffffff, 1)
    g.lineBetween(2, 0, 0, 12)
    g.generateTexture('raindrop', 4, 12)
    g.destroy()
  }

  setSelectedAgent(id: string | undefined): void {
    this.selectedAgentId = id
  }

  setSnapshot(snapshot: RenderSnapshot): void {
    this.snapshot = snapshot
  }

  update(_time: number, delta: number): void {
    this.elapsed += delta
    this.applyCamera()

    this.worldGraphics.clear()
    this.renderCorruptionOverlay()
    this.renderRelics()

    if (this.snapshot) {
      const { agents, dayNight, weather, simulation } = this.snapshot

      if (simulation.relicPlacementPreview) this.renderRelicPreview(simulation.relicPlacementPreview)
      this.updateAmbientLight(dayNight)
      this.renderDeadBodies(agents)
      this.renderAgents(agents, simulation.rumourImpactCounts, simulation.recentDialogue)
      this.weatherEffects.update(weather.condition)
      this.weatherEffects.renderClouds(this.worldGraphics)
      this.updateRainEmitter(weather.condition)

      this.screenGraphics.clear()
      this.weatherEffects.renderPrecipitation(this.screenGraphics, weather.condition)
    }
  }

  private updateRainEmitter(condition: WeatherState['condition']): void {
    if (condition === 'rain' || condition === 'storm') {
      this.rainEmitter.frequency = condition === 'storm' ? 8 : 30
      this.rainEmitter.start()
    } else {
      this.rainEmitter.stop()
    }
  }

  private applyCamera(): void {
    const cam = this.cameras.main
    cam.setZoom(this.camera.zoom)
    cam.centerOn(this.camera.position.x, this.camera.position.y)
  }

  // Draws the static layer -- tiles, trees, and every building's shell --
  // once into a RenderTexture (see the staticLayer field comment) instead
  // of every frame. Buildings live here too, not just tiles: a building's
  // position/size/type never changes after World.generate(), so there's no
  // more reason to redraw its walls every tick than a grass tile -- only
  // its name label stays a separate (pooled, one-time-positioned) Text
  // object, since RenderTexture can't host crisp scalable text itself.
  private bakeStaticLayer(): void {
    for (const light of [...this.nightLights, ...this.lampLights]) this.lights.removeLight(light)
    this.nightLights = []
    this.lampLights = []

    const width = this.world.width * this.tileSize
    const height = this.world.height * this.tileSize
    if (!this.staticLayer) {
      this.staticLayer = this.add.renderTexture(0, 0, width, height).setOrigin(0, 0).setDepth(-1000).setPipeline('Light2D')
      this.worldLayer.add(this.staticLayer)
    }
    this.staticLayer.clear()

    for (let y = 0; y < this.world.height; y++) {
      for (let x = 0; x < this.world.width; x++) {
        const tile = this.world.getTile(x, y)
        if (!tile) continue
        this.bakeTile(tile.type, x * this.tileSize, y * this.tileSize)
        if (tile.bridge) this.bakeBridge(x, y)
      }
    }

    for (const building of this.world.buildings.values()) {
      this.bakeBuilding(building)
    }
    for (const structure of this.world.structures.values()) this.bakeStructure(structure)

    this.placeStreetLamps()

    this.bakedTileTypes = this.world.tiles.map((row) => row.map((tile) => tile.type))
  }

  // Monuments and water, drawn as simple shapes (the atlas has no art for them).
  private bakeStructure(s: Structure): void {
    const T = this.tileSize
    const w = s.size.x * T
    const h = s.size.y * T
    const r = Math.min(w, h) / 2
    const g = this.make.graphics({ x: 0, y: 0 }, false)
    const disc = (color: number, k: number): void => { g.fillStyle(color, 1); g.fillCircle(w / 2, h / 2, r * k) }
    const square = (color: number, k: number): void => { g.fillStyle(color, 1); g.fillRect((w * (1 - k)) / 2, (h * (1 - k)) / 2, w * k, h * k) }
    switch (s.kind) {
      case 'pond': g.fillStyle(0x8b877c, 1); g.fillEllipse(w / 2, h / 2, w, h); g.fillStyle(0x3b7a96, 1); g.fillEllipse(w / 2, h / 2, w * 0.85, h * 0.8); break
      case 'fountain': disc(0x8b877c, 0.95); disc(0x3b7a96, 0.75); disc(0x8b877c, 0.32); disc(0xbfe0ea, 0.14); break
      case 'well': disc(0x8b877c, 0.85); disc(0x1d2a30, 0.55); g.fillStyle(0x6a4a30, 1); g.fillRect(0, h * 0.45, w, h * 0.1); break
      case 'bandstand': disc(0xcfc9b6, 0.98); disc(0x4d6a58, 0.82); disc(0xb8943a, 0.14); break
      case 'clock_tower': square(0x62605a, 0.92); square(0x7d4a3c, 0.68); disc(0xf1e6bd, 0.42); g.lineStyle(2, 0x23262a, 1); g.lineBetween(w / 2, h / 2, w / 2, h * 0.34); g.lineBetween(w / 2, h / 2, w * 0.62, h / 2); break
      case 'statue': square(0x62605a, 0.85); square(0x8b877c, 0.6); disc(s.name.includes('Angel') ? 0xcfc9b6 : 0x4c6256, 0.32); break
      case 'obelisk': square(0x62605a, 0.8); square(0x8b877c, 0.5); square(0xcfc9b6, 0.2); break
      case 'trough': g.fillStyle(0x6a4a30, 1); g.fillRect(w * 0.06, h * 0.25, w * 0.88, h * 0.5); g.fillStyle(0x3b7a96, 1); g.fillRect(w * 0.12, h * 0.35, w * 0.76, h * 0.3); break
    }
    this.staticLayer.draw(g, s.position.x * T, s.position.y * T)
    g.destroy()
  }

  // A timber deck: planks across the way you walk, with a rail along each open edge.
  private bakeBridge(x: number, y: number): void {
    const T = this.tileSize
    const isWay = (tx: number, ty: number): boolean => {
      const t = this.world.getTile(tx, ty)?.type
      return t === TileType.ROAD || t === TileType.PATH
    }
    const alongX = isWay(x - 1, y) || isWay(x + 1, y)
    const g = this.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(0x84623f, 1)
    g.fillRect(0, 0, T, T)
    g.lineStyle(1, 0x3d2c1f, 1)
    for (let k = 0; k <= 4; k++) {
      const p = (k * T) / 4
      if (alongX) g.lineBetween(p, 0, p, T)
      else g.lineBetween(0, p, T, p)
    }
    g.fillStyle(0x4d3726, 1)
    if (!isWay(x, y - 1)) g.fillRect(0, 0, T, T * 0.14)
    if (!isWay(x, y + 1)) g.fillRect(0, T * 0.86, T, T * 0.14)
    if (!isWay(x - 1, y)) g.fillRect(0, 0, T * 0.14, T)
    if (!isWay(x + 1, y)) g.fillRect(T * 0.86, 0, T * 0.14, T)
    this.staticLayer.draw(g, x * T, y * T)
    g.destroy()
  }

  // Evenly spaced lamp posts along every road, greedily walking tiles in
  // reading order and skipping ahead once one's placed so they land roughly
  // `minSpacing` apart rather than clustering wherever roads happen to
  // start. There's no lamp post art in the Tiny Town pack, so the post
  // itself is drawn procedurally (see bakeLampPost) the same way a relic or
  // an Entity is when there's nothing to stamp from the atlas.
  private placeStreetLamps(): void {
    const minSpacingSq = (this.tileSize * 14) ** 2
    const placed: { x: number; y: number }[] = []

    for (let y = 0; y < this.world.height; y++) {
      for (let x = 0; x < this.world.width; x++) {
        if (this.world.getTile(x, y)?.type !== TileType.ROAD) continue

        const worldX = x * this.tileSize + this.tileSize / 2
        const worldY = y * this.tileSize + this.tileSize / 2
        const tooClose = placed.some((p) => (p.x - worldX) ** 2 + (p.y - worldY) ** 2 < minSpacingSq)
        if (tooClose) continue

        placed.push({ x: worldX, y: worldY })
        this.bakeLampPost(worldX, worldY)
      }
    }
  }

  // A lamp post has no source art in this pack, so it's drawn as a small
  // procedural shape (post + lantern head) via a throwaway Graphics object
  // stamped into the static layer -- the same "draw a Game Object into the
  // RenderTexture" trick as stamp()/stampImage, just with a hand-drawn
  // shape instead of an atlas frame. The lantern gets a real Light like a
  // building's windows (see addBuildingLights/updateAmbientLight).
  private bakeLampPost(x: number, y: number): void {
    const postHeight = this.tileSize * 0.85
    const postWidth = Math.max(2, this.tileSize * 0.09)
    const headRadius = this.tileSize * 0.16
    const headLocalY = -postHeight

    const g = this.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(0x2a2418, 1)
    g.fillRect(-postWidth / 2, headLocalY, postWidth, postHeight)
    g.fillRect(-postWidth * 1.4, -postWidth * 0.6, postWidth * 2.8, postWidth * 1.2)
    g.fillStyle(0x1c1812, 1)
    g.fillCircle(0, headLocalY, headRadius)
    g.fillStyle(0xfff2c0, 1)
    g.fillCircle(0, headLocalY, headRadius * 0.55)
    this.staticLayer.draw(g, x, y)
    g.destroy()

    this.lampLights.push(this.lights.addLight(x, y + headLocalY, this.tileSize * 2.5, 0xffe9a8, 0))
  }

  private bakeTile(type: TileType, x: number, y: number): void {
    const waterColor = this.waterColors[type]
    if (waterColor !== undefined) {
      this.staticLayer.repeat('white-tile', undefined, x, y, this.tileSize, this.tileSize, 1, waterColor)
      return
    }

    const hash = ((x * 928371 + y * 123457) ^ (x << 5) ^ (y << 3)) >>> 0
    const grassFrame = TILE_FRAMES.grassVariants[hash % TILE_FRAMES.grassVariants.length]
    const groundFrame = type === TileType.ROAD ? TILE_FRAMES.cobble
      : type === TileType.PATH ? TILE_FRAMES.dirt
      : grassFrame
    const groundTint = type === TileType.ROAD ? ROAD_TINT
      : type === TileType.PATH ? 0xffffff
      : GRASS_TINT
    this.staticLayer.repeat(TILE_ATLAS_KEY, groundFrame, x, y, this.tileSize, this.tileSize, 1, groundTint)

    if (type === TileType.TREE) {
      const treeFrame = TILE_FRAMES.treeVariants[hash % TILE_FRAMES.treeVariants.length]
      this.stamp(treeFrame, x, y)
    }
  }

  // Stamps a single sprite frame scaled up to fill one world tile (the
  // atlas is 16px, tiles are `tileSize` -- typically 32). repeat()/
  // drawFrame() only ever draw a frame at native size, so getting a scaled
  // stamp means handing RenderTexture a Game Object instead (draw()
  // respects a Game Object's own transform); stampImage is a throwaway
  // Image never added to the display list, reused for every stamp.
  private stamp(frameIndex: number, x: number, y: number, tint = 0xffffff): void {
    this.stampImage.setFrame(frameIndex)
    this.stampImage.setScale(this.tileSize / 16)
    this.stampImage.setTint(tint)
    this.staticLayer.draw(this.stampImage, x, y)
  }

  private bakeBuilding(building: { position: { x: number; y: number }; size: { x: number; y: number }; type: BuildingType; name: string; id: string }): void {
    const x = building.position.x * this.tileSize
    const y = building.position.y * this.tileSize
    const w = building.size.x * this.tileSize
    const h = building.size.y * this.tileSize
    const category = BUILDING_PALETTE_BY_TYPE[building.type]

    if (category === 'plaza') {
      this.staticLayer.repeat(TILE_ATLAS_KEY, TILE_FRAMES.plaza, x, y, w, h, 1, ROAD_TINT)
    } else if (category === 'grass') {
      this.staticLayer.repeat(TILE_ATLAS_KEY, TILE_FRAMES.grassVariants[0], x, y, w, h, 1, GRASS_TINT)
    } else {
      const palette = BUILDING_PALETTES[category]
      const roofHeight = Math.max(this.tileSize, Math.round(h * 0.35))
      this.staticLayer.repeat(TILE_ATLAS_KEY, palette.wall, x, y + roofHeight, w, h - roofHeight)
      this.staticLayer.repeat(TILE_ATLAS_KEY, palette.roof, x, y, w, roofHeight)
      this.stamp(palette.door, x + w / 2 - this.tileSize / 2, y + h - this.tileSize)
      for (const windowX of this.windowPositions(x, w)) {
        this.stamp(palette.window, windowX - this.tileSize / 2, y + h - this.tileSize)
      }
      this.addBuildingLights(x, y, w, h)
    }

    const labelHeight = Math.max(13, this.tileSize * 0.42)
    this.staticLayer.repeat('white-tile', undefined, x + 2, y + h - labelHeight - 2, Math.max(0, w - 4), labelHeight, 0.68, 0x000000)

    const label = this.getOrCreateLabel(this.buildingLabels, building.id, Math.max(9, this.tileSize * 0.27))
    label.setText(building.name)
    label.setPosition(x + w / 2, y + h - 5)
  }

  // World-x centers for the windows flanking a building's door, one tile
  // out on each side -- shared between the bake (stamping the actual window
  // art) and placing that window's real Light (see bakeBuilding) so the
  // light always lines up with a real window rather than a guessed spot.
  // Skipped on anything too narrow to fit them without touching the door.
  private windowPositions(x: number, w: number): number[] {
    if (w < this.tileSize * 4) return []
    const doorX = x + w / 2
    return [doorX - this.tileSize * 1.5, doorX + this.tileSize * 1.5]
  }

  // Real point lights at a building's door and windows, warm-colored,
  // created once at intensity 0 -- updateAmbientLight ramps each one up as
  // the sky darkens every frame, since (unlike a screen-space overlay) a
  // Phaser Light's contribution doesn't dim itself against a bright
  // ambient; left at full intensity it would blow out into an overexposed
  // patch in broad daylight instead of just going unnoticed.
  private addBuildingLights(x: number, y: number, w: number, h: number): void {
    const lightY = y + h - this.tileSize / 2
    const radius = this.tileSize * 2
    for (const lightX of [x + w / 2, ...this.windowPositions(x, w)]) {
      this.nightLights.push(this.lights.addLight(lightX, lightY, radius, 0xffcf80, 0))
    }
  }

  // Corruption bleeding from cult shrines, demons, or active summoning
  // rituals (see EnvironmentSystem): water is tinted brackish, other tiles
  // are tinted a sickly blight, and past a heavier threshold a translucent
  // fog patch is layered on top -- a persistent, localized haze rather than
  // the ambient, global weather overlay. Drawn as its own dynamic pass on
  // top of the static baked layer (tiles + buildings), not folded into the
  // bake itself: a building's walls are stamped directly over its
  // footprint's tiles, so a tint applied during the bake (e.g. on a
  // blighted farm or a cult's own shrine tile) would be invisibly painted
  // over and never actually seen. This scan also doubles as the rebake
  // trigger: it's already walking every tile every frame for the
  // corruption value, so noticing a permanent type change
  // (BLIGHTED/BRACKISH_WATER) here is free, and a water shimmer highlight
  // rides along for the same reason.
  private renderCorruptionOverlay(): void {
    let tilesDirty = false
    for (let y = 0; y < this.world.height; y++) {
      for (let x = 0; x < this.world.width; x++) {
        const tile = this.world.getTile(x, y)
        if (!tile) continue

        if (!tilesDirty && this.bakedTileTypes && this.bakedTileTypes[y][x] !== tile.type) tilesDirty = true

        const screenX = x * this.tileSize
        const screenY = y * this.tileSize
        if (tile.type === TileType.WATER || tile.type === TileType.BRACKISH_WATER) {
          this.renderWaterShimmer(screenX, screenY)
        }
        if (tile.corruption) this.renderCorruption(screenX, screenY, tile.type, tile.corruption)
      }
    }
    if (tilesDirty) this.bakeStaticLayer()
  }

  // A thin, slowly-drifting highlight band per water tile -- cheap enough
  // to compute every frame since water only ever covers a small slice of
  // the map, and keeps the baked tile layer from looking static and dead.
  private renderWaterShimmer(x: number, y: number): void {
    const phase = ((this.elapsed / 1200 + (x + y) * 0.015) % 1 + 1) % 1
    this.worldGraphics.fillStyle(0xdfefff, 0.12)
    this.worldGraphics.fillRect(x, y + phase * this.tileSize - 1, this.tileSize, 2)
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

  // Nothing in the simulation keeps two agents from occupying the same (or
  // near-enough) tile -- a shared building anchor, a conversation's meeting
  // point, a crowd converging on one spot -- so without this they'd render
  // as one fully overlapped circle, indistinguishable and unclickable
  // beyond the topmost. This is purely a draw-position nudge: agent.position
  // itself (movement, pathfinding, click hit-testing) is untouched, so it
  // only fans out how a coincident cluster *looks*, arranged in a small
  // circle around the group's shared spot.
  private computeSeparationOffsets(agents: AgentState[]): Map<string, { dx: number; dy: number }> {
    const buckets = new Map<string, AgentState[]>()
    for (const agent of agents) {
      if (!agent.alive) continue
      const bucketSize = 0.4
      const key = `${Math.round(agent.position.x / bucketSize)},${Math.round(agent.position.y / bucketSize)}`
      const group = buckets.get(key)
      if (group) group.push(agent)
      else buckets.set(key, [agent])
    }

    const offsets = new Map<string, { dx: number; dy: number }>()
    for (const group of buckets.values()) {
      if (group.length <= 1) continue
      group.sort((a, b) => a.id.localeCompare(b.id))
      const radius = this.tileSize * 0.3
      group.forEach((agent, i) => {
        const angle = (2 * Math.PI * i) / group.length
        offsets.set(agent.id, { dx: Math.cos(angle) * radius, dy: Math.sin(angle) * radius })
      })
    }
    return offsets
  }

  private renderAgents(agents: AgentState[], rumourImpactCounts: Record<string, number>, recentDialogue: Record<string, string>): void {
    const g = this.worldGraphics
    const liveIds = new Set<string>()
    const liveJobIds = new Set<string>()
    const liveRumourIds = new Set<string>()
    const speechCandidates: { agentId: string; text: string; cx: number; groundBottomY: number }[] = []
    const separationOffsets = this.computeSeparationOffsets(agents)

    for (const agent of agents) {
      if (!agent.alive) continue
      liveIds.add(agent.id)

      const offset = separationOffsets.get(agent.id)
      const x = agent.position.x * this.tileSize + (offset?.dx ?? 0)
      const y = agent.position.y * this.tileSize + (offset?.dy ?? 0)
      const cx = x + this.tileSize / 2
      const cy = y + this.tileSize / 2
      const r = this.tileSize * (agent.demon ? 1.4 : 0.35)

      // A small idle bob (skipped for the room-filling demon sprite, where
      // it would read as jitter rather than life) -- purely cosmetic, phased
      // per-agent from a stable id hash so the whole crowd doesn't bounce in
      // unison. The ground shadow stays put at the true tile position so the
      // body reads as lifting off the ground rather than sliding around.
      const bobHash = agent.id.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0)
      const bob = agent.demon ? 0 : Math.sin(this.elapsed / 450 + bobHash) * (this.tileSize * 0.05)
      const bcy = cy + bob
      const by = y + bob

      g.fillStyle(0x000000, 0.28)
      g.fillEllipse(cx, y + this.tileSize * 0.82, r * 1.7, this.tileSize * 0.18)

      if (agent.id === this.selectedAgentId) {
        g.lineStyle(3, 0xffd700, 1)
        g.strokeCircle(cx, bcy, r + 4)
      }

      if (agent.demon) {
        this.renderDemon(cx, bcy, r)
      } else {
        g.fillStyle(this.getAgentColor(agent), 1)
        g.fillCircle(cx, bcy, r)
        g.lineStyle(2, 0x333333, 1)
        g.strokeCircle(cx, bcy, r)
      }

      const nameLabel = this.getOrCreateLabel(this.agentNameLabels, agent.id, Math.max(9, this.tileSize * 0.25), '#fff', true)
      nameLabel.setText(agent.name)
      nameLabel.setPosition(cx, agent.demon ? bcy - r - 8 : by - 5)

      this.renderHealthBar(agent, x, y)
      this.renderEmotionIcon(agent, cx, by)

      const jobLabel = this.getOrCreateLabel(this.agentJobLabels, agent.id, 11)
      const jobIconPos = this.jobIconPosition(cx, bcy, r)
      jobLabel.setText(getJobIcon(agent.currentJob))
      jobLabel.setPosition(jobIconPos.x, jobIconPos.y)
      liveJobIds.add(agent.id)
      g.fillStyle(0x141414, 0.75)
      g.fillCircle(jobIconPos.x, jobIconPos.y, 8)

      const rumourCount = rumourImpactCounts[agent.id] ?? 0
      if (rumourCount > 0) {
        liveRumourIds.add(agent.id)
        this.renderRumourImpactIcon(agent.id, cx, bcy, r, rumourCount)
      }

      const dialogue = recentDialogue[agent.id]
      if (dialogue) {
        const emotionIconY = by - this.tileSize * 0.35 - 8
        speechCandidates.push({ agentId: agent.id, text: dialogue, cx, groundBottomY: emotionIconY - 10 })
      }
    }

    this.renderSpeechBubbles(speechCandidates)

    this.removeStale(this.agentNameLabels, liveIds)
    this.removeStale(this.agentJobLabels, liveJobIds)
    this.removeStale(this.agentRumourLabels, liveRumourIds)
    this.removeStale(this.speechBubbleLabels, new Set(speechCandidates.map((c) => c.agentId)))
  }

  // A speaking agent's most recent line, in a classic tail-down bubble
  // above their head (see AgentManager.getRecentDialogue for how "most
  // recent" is picked so exactly one bubble shows per active conversation).
  // Renders every agent with something to say this frame in one pass (never
  // one bubble at a time) so overlap can actually be detected: any bubble
  // that would collide with one already placed gets pushed straight up by
  // its own height instead of drawing on top of it, which is what used to
  // turn a cluster of speaking agents (a shared building, a crowd) into an
  // unreadable merged blob. A pushed-up bubble drops its tail rather than
  // stretching a triangle across the gap back down to its agent.
  private renderSpeechBubbles(candidates: { agentId: string; text: string; cx: number; groundBottomY: number }[]): void {
    const padding = 6
    const gap = 4
    const edgeMargin = 4
    const safe = this.camera.getSafeWorldBounds()
    const placed: { left: number; right: number; top: number; bottom: number }[] = []
    const g = this.worldGraphics

    for (const { agentId, text, cx, groundBottomY } of candidates) {
      const label = this.getOrCreateLabel(this.speechBubbleLabels, agentId, Math.max(10, this.tileSize * 0.28), '#222')

      // Only the edge-clamp (below) is meant to nudge a bubble back on
      // screen for an agent standing right at the boundary of what's
      // visible; an agent who has scrolled well clear of view (zoomed/
      // panned away) shouldn't have their bubble dragged along and pinned
      // to the screen edge regardless -- that reads as a stray textbox
      // with no owner in sight rather than "off". A half-tile margin still
      // counts an agent just barely at the edge as on-screen.
      const margin = this.tileSize * 0.5
      const onScreen = cx >= safe.left - margin && cx <= safe.right + margin
        && groundBottomY >= safe.top - margin && groundBottomY <= safe.bottom + margin
      if (!onScreen) {
        label.setVisible(false)
        continue
      }
      label.setVisible(true)

      const truncated = text.length > 140 ? `${text.slice(0, 137)}...` : text
      label.setWordWrapWidth(160, true)
      label.setAlign('center')
      label.setText(truncated)

      const bounds = label.getBounds()
      const bubbleWidth = bounds.width + padding * 2
      const bubbleHeight = bounds.height + padding * 2

      // Slide the whole box sideways to stay on-screen (and clear of the
      // GUI) for an agent standing near the map's edge, rather than
      // centering it on the agent and letting half of it run off into
      // territory the camera can't even scroll to show -- an edge the pan
      // clamp (Camera.clampToMapBounds) puts agents flush up against
      // constantly. The tail stays as close to the agent's true x as the
      // shifted box allows, instead of snapping to the box's new center.
      let left = cx - bubbleWidth / 2
      let right = cx + bubbleWidth / 2
      if (bubbleWidth <= safe.right - safe.left) {
        if (left < safe.left) { right += safe.left - left; left = safe.left }
        else if (right > safe.right) { left -= right - safe.right; right = safe.right }
      }
      const tailX = Math.max(left + edgeMargin, Math.min(right - edgeMargin, cx))

      let bottomY = groundBottomY
      let top = bottomY - bubbleHeight
      while (placed.some((r) => left < r.right && right > r.left && top < r.bottom && bottomY > r.top)) {
        bottomY -= bubbleHeight + gap
        top = bottomY - bubbleHeight
      }
      if (top < safe.top) {
        bottomY += safe.top - top
        top = safe.top
      }
      placed.push({ left, right, top, bottom: bottomY })

      label.setPosition((left + right) / 2, bottomY)
      g.fillStyle(0xffffff, 0.95)
      g.lineStyle(1.5, 0x333333, 1)
      g.fillRoundedRect(left, top, bubbleWidth, bubbleHeight, 6)
      g.strokeRoundedRect(left, top, bubbleWidth, bubbleHeight, 6)
      if (bottomY === groundBottomY) {
        g.fillTriangle(tailX - 6, bottomY, tailX + 6, bottomY, tailX, bottomY + 8)
      }
    }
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

  // Day/night is now real ambient light (see the Light2D pipeline set on
  // worldGraphics/staticLayer in create()/bakeStaticLayer) rather than a
  // flat translucent rect drawn on top of the whole scene: interpolating
  // the ambient color itself darkens (and cools toward blue) everything in
  // the world together, per-pixel, the way actual light works, instead of
  // veiling an already-fully-lit render behind a dark sheet.
  private updateAmbientLight(dayNight: DayNightCycle): void {
    const steps = 100
    const index = Math.round(Phaser.Math.Clamp(dayNight.brightness, 0, 1) * steps)
    const blended = Phaser.Display.Color.Interpolate.ColorWithColor(
      Phaser.Display.Color.ValueToColor(0x20244a),
      Phaser.Display.Color.ValueToColor(0xffffff),
      steps,
      index
    )
    this.lights.setAmbientColor(Phaser.Display.Color.GetColor(blended.r, blended.g, blended.b))

    // Phaser's lighting model adds each light's contribution on top of the
    // ambient color before multiplying by the texture -- it doesn't cap the
    // total, so a light at full intensity against a bright daytime ambient
    // overexposes into a washed-out blown-out patch rather than just being
    // outshone. Scaling intensity by darkness is what actually keeps the
    // lights invisible in daylight and only meaningfully lit at night.
    const darkness = 1 - dayNight.brightness
    const nightFactor = darkness * darkness
    for (const light of this.nightLights) {
      light.setIntensity(nightFactor * NIGHT_LIGHT_INTENSITY)
    }
    for (const light of this.lampLights) {
      light.setIntensity(nightFactor * STREET_LAMP_INTENSITY)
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
      this.worldLayer.add(label)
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
