import { isClosedBuilding, doorOf } from '@/utils/AStarPathfinder'
import { Tile, TileType, Building, BuildingType, Vector2, ForbiddenRelic, Structure } from '@/types'
import { placeStructures } from './Structures'

export class World {
  public tiles: Tile[][]
  public buildings: Map<string, Building>
  public objects: Map<string, Record<string, unknown>>
  public relics: Map<string, ForbiddenRelic>
  public structures = new Map<string, Structure>()
  // what is left where a building stood: drawn as burning rubble (see rendering3d/Ruins.ts)
  public ruins = new Map<string, { id: string; name: string; x: number; y: number; w: number; h: number; at?: number }>()
  public width: number
  public height: number

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.tiles = []
    this.buildings = new Map()
    this.objects = new Map()
    this.relics = new Map()
  }

  generate(maxBuildings?: number): void {
    this.buildings.clear()
    this.structures.clear()
    this.ruins.clear()
    this.initializeTiles()
    this.generateTerrain()
    this.generateRoads()
    this.placeBuildings(maxBuildings)
    this.layFootpaths()
    this.generateTrees()
    this.ensureDoorAccess()
    this.layFootpaths(true)
    placeStructures(this)
  }

  private initializeTiles(): void {
    this.tiles = []
    for (let y = 0; y < this.height; y++) {
      const row: Tile[] = []
      for (let x = 0; x < this.width; x++) {
        row.push({
          type: TileType.GRASS,
          walkable: true,
        })
      }
      this.tiles.push(row)
    }
  }

  // What kind of country this is. Most villages sit by a river or a lake; a minority are
  // marshland, where the water really is a scatter of pools and sloughs.
  public biome: 'river' | 'lake' | 'river_lake' | 'marsh' = 'river'

  private pickBiome(): 'river' | 'lake' | 'river_lake' | 'marsh' {
    const forced = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('biome') : null
    if (forced === 'river' || forced === 'lake' || forced === 'river_lake' || forced === 'marsh') return forced
    const r = Math.random()
    if (r < 0.3) return 'river'
    if (r < 0.6) return 'lake'
    if (r < 0.85) return 'river_lake'
    return 'marsh'
  }

  private generateTerrain(): void {
    this.biome = this.pickBiome()
    if (this.biome === 'marsh') {
      const waterChance = 0.03
      for (let y = 0; y < this.height; y++) {
        for (let x = 0; x < this.width; x++) {
          if (Math.random() < waterChance) this.tiles[y][x] = { type: TileType.WATER, walkable: false }
        }
      }
      this.floodWater(0.3)
      return
    }
    if (this.biome === 'river' || this.biome === 'river_lake') this.carveRiver()
    if (this.biome === 'lake' || this.biome === 'river_lake') {
      const lakes = this.biome === 'lake' ? 1 + (Math.random() < 0.45 ? 1 : 0) : 1
      for (let i = 0; i < lakes; i++) this.carveLake()
    } else if (Math.random() < 0.5) {
      this.carveLake(2.6, 3.8) // a pond beside the river
    }
  }

  private setWater(x: number, y: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return
    this.tiles[y][x] = { type: TileType.WATER, walkable: false }
  }

  // A river that enters one edge of the map and leaves by the opposite one, wandering as it
  // goes and varying in width. The main roads run edge to edge, so every river is crossed.
  private carveRiver(): void {
    const W = this.width
    const H = this.height
    const horizontal = Math.random() < 0.5
    const along = horizontal ? W : H
    const across = horizontal ? H : W
    // keep the river off the middle band where the main road runs beside it
    const side = Math.random() < 0.5 ? -1 : 1
    const mid = across / 2
    const startC = mid + side * (across * (0.16 + Math.random() * 0.22))
    const endC = mid + side * (across * (0.1 + Math.random() * 0.28))
    const A = 2.5 + Math.random() * 3.5
    const f1 = 0.9 + Math.random() * 0.7
    const f2 = 2.2 + Math.random() * 1.1
    const p1 = Math.random() * 6.28
    const p2 = Math.random() * 6.28
    const w1 = Math.random() * 6.28
    for (let s = 0; s <= along * 3; s++) {
      const t = s / (along * 3)
      const a = t * along
      let c = startC + (endC - startC) * t + A * (Math.sin(t * 6.28 * f1 + p1) * 0.65 + Math.sin(t * 6.28 * f2 + p2) * 0.35)
      c = Math.max(3, Math.min(across - 4, c))
      const radius = 1.15 + 0.4 * Math.sin(t * 6.28 * 1.7 + w1) + 0.25 * Math.sin(t * 6.28 * 4.1 + p2)
      const cx = horizontal ? a : c
      const cy = horizontal ? c : a
      const r = Math.ceil(radius + 1)
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.hypot(dx, dy) <= radius) this.setWater(Math.round(cx) + dx, Math.round(cy) + dy)
        }
      }
    }
  }

  // An irregular lake, kept clear of the map centre so the crossroads stays dry.
  private carveLake(minR = 3.6, maxR = 6): void {
    const W = this.width
    const H = this.height
    for (let attempt = 0; attempt < 30; attempt++) {
      const r = minR + Math.random() * (maxR - minR)
      const cx = r + 3 + Math.random() * (W - 2 * (r + 3))
      const cy = r + 3 + Math.random() * (H - 2 * (r + 3))
      if (Math.hypot(cx - W / 2, cy - H / 2) < r + 7) continue
      const aspect = 0.65 + Math.random() * 0.7
      const rot = Math.random() * Math.PI
      const ph = [Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28]
      for (let y = Math.floor(cy - r * 2); y <= Math.ceil(cy + r * 2); y++) {
        for (let x = Math.floor(cx - r * 2); x <= Math.ceil(cx + r * 2); x++) {
          const dx = x - cx
          const dy = y - cy
          const ux = (dx * Math.cos(rot) + dy * Math.sin(rot)) / aspect
          const uy = -dx * Math.sin(rot) + dy * Math.cos(rot)
          const ang = Math.atan2(uy, ux)
          const shore = 1 + 0.2 * Math.sin(ang * 2 + ph[0]) + 0.12 * Math.sin(ang * 3 + ph[1]) + 0.07 * Math.sin(ang * 5 + ph[2])
          if (Math.hypot(ux, uy) <= r * shore) this.setWater(x, y)
        }
      }
      return
    }
  }

  private floodWater(spread = 0.3): void {
    const visited = new Set<string>()
    const queue: Vector2[] = []

    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (this.tiles[y][x].type === TileType.WATER) {
          queue.push({ x, y })
          visited.add(`${x},${y}`)
        }
      }
    }

    while (queue.length > 0) {
      const current = queue.shift()!
      const neighbors = [
        { x: current.x + 1, y: current.y },
        { x: current.x - 1, y: current.y },
        { x: current.x, y: current.y + 1 },
        { x: current.x, y: current.y - 1 },
      ]

      for (const neighbor of neighbors) {
        if (
          neighbor.x >= 0 &&
          neighbor.x < this.width &&
          neighbor.y >= 0 &&
          neighbor.y < this.height &&
          !visited.has(`${neighbor.x},${neighbor.y}`)
        ) {
          if (Math.random() < spread) {
            this.tiles[neighbor.y][neighbor.x] = {
              type: TileType.WATER,
              walkable: false,
            }
            visited.add(`${neighbor.x},${neighbor.y}`)
            queue.push(neighbor)
          }
        }
      }
    }
  }

  // One tarmac road runs through the village, edge to edge; everything else is reached by cobbled footpaths.
  private generateRoads(): void {
    if (Math.random() < 0.65) {
      const y = Math.floor(this.height / 2)
      this.createRoad(0, y, this.width - 1, y)
    } else {
      const x = Math.floor(this.width / 2)
      this.createRoad(x, 0, x, this.height - 1)
    }
  }

  private createRoad(x1: number, y1: number, x2: number, y2: number, cobble = false): void {
    let x = x1
    let y = y1

    while (x !== x2 || y !== y2) {
      if (x >= 0 && x < this.width && y >= 0 && y < this.height) {
        const wasWater = this.tiles[y][x].type === TileType.WATER || !!this.tiles[y][x].bridge
        const existing = this.tiles[y][x]
        // a cobbled lane never downgrades a stretch that is already tarmac where they cross
        const keepsTarmac = existing.type === TileType.ROAD && !existing.cobble
        this.tiles[y][x] = {
          type: TileType.ROAD,
          walkable: true,
          ...(wasWater || existing.bridge ? { bridge: true } : {}),
          ...(cobble && !keepsTarmac ? { cobble: true } : {}),
        }
      }

      if (x < x2) x++
      else if (x > x2) x--
      else if (y < y2) y++
      else if (y > y2) y--
    }
  }

  private placeBuildings(maxBuildings?: number): void {
    const buildingTypes: BuildingType[] = [
      BuildingType.TOWN_SQUARE,
      BuildingType.CHURCH,
      BuildingType.GUARDHOUSE,
      BuildingType.APOTHECARY,
      BuildingType.FARM,
      BuildingType.HOME,
      BuildingType.TAVERN,
      BuildingType.PIER,
      BuildingType.MARKET,
      BuildingType.CARPENTER_WORKSHOP,
      BuildingType.MANOR,
      BuildingType.HOME,
      BuildingType.HOME,
      BuildingType.HOME,
    ]

    const roadPositions = this.findRoadPositions()

    for (const buildingType of buildingTypes) {
      if (maxBuildings !== undefined && this.buildings.size >= maxBuildings) break
      if (roadPositions.length === 0) break

      const size = this.footprintFor(buildingType)
      const attempts = 500
      let placed = false
      // The pier is built on the shore: of every spot that fits beside a road, the one nearest the water wins.
      if (buildingType === BuildingType.PIER) {
        let best: { x: number; y: number; d: number } | null = null
        for (let i = 0; i < 600; i++) {
          const roadPos = roadPositions[Math.floor(Math.random() * roadPositions.length)]
          const side = Math.random() > 0.5 ? 1 : -1
          const offsetAxis = Math.random() > 0.5
          const bx = offsetAxis ? (side > 0 ? roadPos.x + 2 : roadPos.x - size.w - 1) : roadPos.x - Math.floor(size.w / 2)
          const by = offsetAxis ? roadPos.y - Math.floor(size.h / 2) : (side > 0 ? roadPos.y + 2 : roadPos.y - size.h - 1)
          if (!this.canPlaceBuilding(bx, by, size.w, size.h)) continue
          const water = this.nearestWater(bx + size.w / 2, by + size.h / 2)
          if (water && (!best || water.d < best.d)) best = { x: bx, y: by, d: water.d }
        }
        if (best) {
          const building = this.createBuilding(buildingType, best.x, best.y, size.w, size.h)
          const water = this.nearestWater(best.x + size.w / 2, best.y + size.h / 2)
          if (water) building.waterSide = water.side
          this.buildings.set(building.id, building)
          this.markBuildingTiles(best.x, best.y, size.w, size.h, building.id)
          placed = true
        }
      }
      for (let i = 0; i < attempts && !placed; i++) {
        // with a single road the houses would string out along all of it: favour the middle, so there is a village
        const pickA = roadPositions[Math.floor(Math.random() * roadPositions.length)]
        const pickB = roadPositions[Math.floor(Math.random() * roadPositions.length)]
        const mid = { x: this.width / 2, y: this.height / 2 }
        const roadPos = i < 150 && Math.hypot(pickA.x - mid.x, pickA.y - mid.y) > Math.hypot(pickB.x - mid.x, pickB.y - mid.y) ? pickB : pickA
        const side = Math.random() > 0.5 ? 1 : -1
        const offsetAxis = Math.random() > 0.5

        const bx = offsetAxis
          ? side > 0 ? roadPos.x + 2 : roadPos.x - size.w - 1
          : roadPos.x - Math.floor(size.w / 2)
        const by = offsetAxis
          ? roadPos.y - Math.floor(size.h / 2)
          : side > 0 ? roadPos.y + 2 : roadPos.y - size.h - 1

        if (this.canPlaceBuilding(bx, by, size.w, size.h)) {
          const building = this.createBuilding(buildingType, bx, by, size.w, size.h)
          this.buildings.set(building.id, building)
          this.markBuildingTiles(bx, by, size.w, size.h, building.id)
          placed = true
          break
        }
      }
      if (!placed) {
        const fallback = this.findNonOverlappingBuildingPosition(size.w, size.h)
        if (fallback) {
          const building = this.createBuilding(
            buildingType,
            fallback.x,
            fallback.y,
            size.w,
            size.h
          )
          this.buildings.set(building.id, building)
          this.markBuildingTiles(fallback.x, fallback.y, size.w, size.h, building.id)
        }
      }
    }
  }

  // How big each kind of building is, in tiles (width x depth, the front being the south side). A cottage is
  // small, a barn or a market wide, and the meetinghouse the biggest thing in the village.
  private footprintFor(type: BuildingType): { w: number; h: number } {
    const options: Record<BuildingType, [number, number][]> = {
      [BuildingType.HOME]: [[4, 4], [5, 4], [4, 5]],
      [BuildingType.SHOP]: [[5, 5], [6, 5]],
      [BuildingType.TOWN_SQUARE]: [[7, 7]],
      [BuildingType.PARK]: [[7, 6]],
      [BuildingType.RESTAURANT]: [[5, 5]],
      [BuildingType.CHURCH]: [[7, 9], [8, 9]],
      [BuildingType.WORKSHOP]: [[5, 5]],
      [BuildingType.PIER]: [[5, 4], [6, 4]],
      [BuildingType.CARPENTER_WORKSHOP]: [[6, 5], [7, 5]],
      [BuildingType.MARKET]: [[8, 6], [9, 6]],
      [BuildingType.GUARDHOUSE]: [[5, 5], [6, 5]],
      [BuildingType.APOTHECARY]: [[5, 5], [5, 6]],
      [BuildingType.MANOR]: [[7, 6], [8, 6]],
      [BuildingType.TAVERN]: [[7, 6], [7, 7]],
      [BuildingType.FARM]: [[8, 7], [9, 7]],
      [BuildingType.CULT_SHRINE]: [[5, 5]],
    }
    const [w, h] = options[type][Math.floor(Math.random() * options[type].length)]
    return { w, h }
  }

  // The nearest water tile to a point, and which side of it the water lies on.
  private nearestWater(cx: number, cy: number): { d: number; side: 'n' | 's' | 'e' | 'w' } | null {
    let best: { d: number; dx: number; dy: number } | null = null
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const t = this.tiles[y][x].type
        if (t !== TileType.WATER && t !== TileType.BRACKISH_WATER) continue
        const dx = x + 0.5 - cx
        const dy = y + 0.5 - cy
        const d = Math.hypot(dx, dy)
        if (!best || d < best.d) best = { d, dx, dy }
      }
    }
    if (!best) return null
    const side = Math.abs(best.dx) > Math.abs(best.dy) ? (best.dx > 0 ? 'e' : 'w') : (best.dy > 0 ? 's' : 'n')
    return { d: best.d, side }
  }

  private findRoadPositions(): Vector2[] {
    const positions: Vector2[] = []
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (this.tiles[y][x].type === TileType.ROAD) {
          positions.push({ x, y })
        }
      }
    }
    return positions
  }

  private canPlaceBuilding(
    x: number,
    y: number,
    w: number,
    h: number
  ): boolean {
    if (x < 1 || y < 1 || x + w > this.width - 1 || y + h > this.height - 1) {
      return false
    }

    const gap = 2
    for (const building of this.buildings.values()) {
      const existingX = building.position.x
      const existingY = building.position.y
      const existingW = building.size.x
      const existingH = building.size.y
      if (
        x < existingX + existingW + gap &&
        x + w + gap > existingX &&
        y < existingY + existingH + gap &&
        y + h + gap > existingY
      ) {
        return false
      }
    }

    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const tile = this.tiles[y + dy][x + dx]
        if (
          tile.type === TileType.WATER ||
          tile.type === TileType.BRACKISH_WATER ||
          tile.type === TileType.ROAD ||
          tile.type === TileType.BUILDING ||
          tile.buildingId ||
          tile.structureId
        ) {
          return false
        }
      }
    }

    return true
  }

  private createBuilding(
    type: BuildingType,
    x: number,
    y: number,
    w: number,
    h: number,
    customName?: string
  ): Building {
    const names: Record<BuildingType, string[]> = {
      [BuildingType.HOME]: [
        'Timber Cottage',
        'Saltbox House',
        'Stone Hearth Cottage',
        'Cape Cod Cottage',
        'Clapboard Farmhouse',
        'Gambrel House',
      ],
      [BuildingType.SHOP]: ['General Store', 'Village Chandler'],
      [BuildingType.TOWN_SQUARE]: ['Market Square'],
      [BuildingType.RESTAURANT]: ['Corner Lunchroom', 'The Ladies’ Tea Room'],
      [BuildingType.WORKSHOP]: ['Joiner’s Shop', 'Cooper’s Shop'],
      [BuildingType.CHURCH]: ['First Congregational Church', 'Stone Chapel', 'The Old Meetinghouse'],
      [BuildingType.PARK]: ['Village Green'],
      [BuildingType.PIER]: ['Hallett’s Pier', 'The Fishing Pier', 'Boat Landing'],
      [BuildingType.CARPENTER_WORKSHOP]: ['Carpenter’s Shop', 'Boatwright’s Yard'],
      [BuildingType.MARKET]: ['Grange Market', 'Saturday Market'],
      [BuildingType.GUARDHOUSE]: ['Constable’s Office', 'Town Lockup'],
      [BuildingType.APOTHECARY]: ['Village Clinic', 'Dr. Whitcomb’s Clinic'],
      [BuildingType.MANOR]: ['Town Hall', 'Selectmen’s Hall'],
      [BuildingType.TAVERN]: ['The Pilgrim’s Rest Inn', 'Harrow’s Boarding House'],
      [BuildingType.FARM]: ['Village Farmstead', 'Common Fields Farm'],
      [BuildingType.CULT_SHRINE]: ['Hidden Shrine', 'Sacred Grove', 'Forgotten Altar'],
    }

    const descriptions: Record<BuildingType, string> = {
      [BuildingType.HOME]: 'A clapboard home for resting and sleeping.',
      [BuildingType.SHOP]: 'A general store where dry goods, tinned food and hardware are sold.',
      [BuildingType.TOWN_SQUARE]: 'The central gathering place of the village, with the soldiers’ monument.',
      [BuildingType.RESTAURANT]: 'A place to eat and talk.',
      [BuildingType.WORKSHOP]: 'A shop for joinery, barrels and repairs.',
      [BuildingType.CHURCH]: 'The white meetinghouse where the village worships and keeps its records.',
      [BuildingType.PARK]: 'The village green: grass, elms and a bench or two.',
      [BuildingType.PIER]: 'A weathered boathouse and wooden pier where the fisherman keeps his boat, mends nets and cleans the catch.',
      [BuildingType.CARPENTER_WORKSHOP]: 'A timber yard and shop for carpentry, joinery and boat repair.',
      [BuildingType.MARKET]: 'The Grange market, where farmers and storekeepers trade produce, cloth, tools and household goods.',
      [BuildingType.GUARDHOUSE]: 'The constable’s stone office and lockup beside the village approaches.',
      [BuildingType.APOTHECARY]: 'The doctor’s clinic: a waiting room, a consulting room and a small dispensary of glass bottles and a brass scale.',
      [BuildingType.MANOR]: 'The town hall, where the selectmen administer village affairs and keep its books.',
      [BuildingType.TAVERN]: 'A busy inn and boarding house offering meals, lodging, strong cider and conversation.',
      [BuildingType.FARM]: 'A working farmstead with fields, an orchard, livestock and stored produce.',
      [BuildingType.CULT_SHRINE]: 'A shrine raised by a cult for its own private rites and gatherings.',
    }

    const nameList = names[type]
    const name = customName?.trim() || this.pickUnusedBuildingName(nameList)

    return {
      id: `building_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      type,
      position: { x, y },
      size: { x: w, y: h },
      name,
      description: descriptions[type],
    }
  }

  private pickUnusedBuildingName(nameList: string[]): string {
    const usedNames = new Set(Array.from(this.buildings.values()).map((b) => b.name))
    const available = nameList.filter((n) => !usedNames.has(n))
    if (available.length > 0) {
      return available[Math.floor(Math.random() * available.length)]
    }
    const base = nameList[Math.floor(Math.random() * nameList.length)]
    let suffix = 2
    let name = `${base} ${suffix}`
    while (usedNames.has(name)) {
      suffix++
      name = `${base} ${suffix}`
    }
    return name
  }

  // A burnt-out building put back where it stood (the assembly voted to rebuild it).
  public restoreBuilding(building: Building): void {
    this.buildings.set(building.id, building)
    this.markBuildingTiles(building.position.x, building.position.y, building.size.x, building.size.y, building.id)
    this.ruins.delete(building.id)
  }

  private markBuildingTiles(
    x: number,
    y: number,
    w: number,
    h: number,
    buildingId: string
  ): void {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        this.tiles[y + dy][x + dx] = {
          type: TileType.BUILDING,
          walkable: true,
          buildingId,
        }
      }
    }
  }

  // Every closed building has one door, on its south side. Keep the doorstep in front of it
  // clear (no tree or pool in the way), so villagers can always get in and out.
  // Cobbled footpaths: the worn ways people actually take. Every house and shop gets a path from its door to the
  // nearest road, and about half of the homes are joined to the church, inn or market by a path that wanders over
  // the ground the way a path worn by feet does (cheapest route through a patchwork of easy and awkward ground),
  // not a ruled line.
  // `repair`: a second pass once doors are cleared and cut-off places bridged, giving a path to any door still without one.
  private layFootpaths(repair = false): void {
    const W = this.width
    const H = this.height
    const salt = Math.random() * 1000
    const lattice = (x: number, y: number): number => {
      const h = Math.sin(x * 127.1 + y * 311.7 + salt) * 43758.5453
      return h - Math.floor(h)
    }
    const ground = (x: number, y: number): number => {
      // smooth noise on a ~3-tile lattice: patches of easy and awkward ground
      const gx = x / 2.4
      const gy = y / 2.4
      const x0 = Math.floor(gx)
      const y0 = Math.floor(gy)
      const fx = gx - x0
      const fy = gy - y0
      const sx = fx * fx * (3 - 2 * fx)
      const sy = fy * fy * (3 - 2 * fy)
      const a = lattice(x0, y0) + (lattice(x0 + 1, y0) - lattice(x0, y0)) * sx
      const b = lattice(x0, y0 + 1) + (lattice(x0 + 1, y0 + 1) - lattice(x0, y0 + 1)) * sx
      return a + (b - a) * sy
    }
    const open = (x: number, y: number): boolean => {
      const t = this.tiles[y]?.[x]
      return !!t && t.type !== TileType.WATER && t.type !== TileType.BUILDING && !t.buildingId
    }
    const isRoad = (x: number, y: number): boolean => this.tiles[y]?.[x]?.type === TileType.ROAD

    // a path from (sx, sy) to the first tile satisfying `goal`, over open ground
    let roadCost = 0.35
    const route = (sx: number, sy: number, goal: (x: number, y: number) => boolean): { x: number; y: number }[] | null => {
      if (!open(sx, sy)) return null
      const dist = new Float64Array(W * H).fill(Infinity)
      const from = new Int32Array(W * H).fill(-1)
      const heap: [number, number][] = []
      const push = (d: number, i: number): void => {
        heap.push([d, i])
        let k = heap.length - 1
        while (k > 0) {
          const parent = (k - 1) >> 1
          if (heap[parent][0] <= heap[k][0]) break
          ;[heap[parent], heap[k]] = [heap[k], heap[parent]]
          k = parent
        }
      }
      const pop = (): [number, number] => {
        const top = heap[0]
        const last = heap.pop()!
        if (heap.length) {
          heap[0] = last
          let k = 0
          for (;;) {
            const l = 2 * k + 1
            const r = l + 1
            let m = k
            if (l < heap.length && heap[l][0] < heap[m][0]) m = l
            if (r < heap.length && heap[r][0] < heap[m][0]) m = r
            if (m === k) break
            ;[heap[m], heap[k]] = [heap[k], heap[m]]
            k = m
          }
        }
        return top
      }
      dist[sy * W + sx] = 0
      push(0, sy * W + sx)
      while (heap.length) {
        const [d, i] = pop()
        if (d > dist[i]) continue
        const x = i % W
        const y = (i - x) / W
        if (i !== sy * W + sx && goal(x, y)) {
          const out: { x: number; y: number }[] = []
          for (let c = i; c !== -1; c = from[c]) out.push({ x: c % W, y: Math.floor(c / W) })
          return out.reverse()
        }
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= W || ny >= H || !open(nx, ny)) continue
          const ni = ny * W + nx
          // existing roads are cheap to join; ordinary ground varies a lot, which is what makes the way wind
          let cost = isRoad(nx, ny) ? roadCost : 0.7 + 3.4 * ground(nx, ny)
          // a footpath does not run hard along a road or the wall of a house: it keeps a little off both
          if (!isRoad(nx, ny)) {
            for (const [ex, ey] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const q = this.tiles[ny + ey]?.[nx + ex]
              if (q && (q.type === TileType.BUILDING || (q.type === TileType.ROAD && !q.cobble))) cost += 1.6
            }
          }
          const nd = d + cost
          if (nd < dist[ni]) {
            dist[ni] = nd
            from[ni] = i
            push(nd, ni)
          }
        }
      }
      return null
    }
    const lay = (path: { x: number; y: number }[]): void => {
      for (const { x, y } of path) {
        const t = this.tiles[y][x]
        if (t.type === TileType.ROAD) continue
        this.tiles[y][x] = { type: TileType.ROAD, walkable: true, cobble: true }
      }
    }

    const closed = Array.from(this.buildings.values()).filter((b) => isClosedBuilding(b))
    const all = Array.from(this.buildings.values())
    const hubs = all.filter((b) => [BuildingType.CHURCH, BuildingType.TAVERN, BuildingType.MARKET, BuildingType.MANOR, BuildingType.PIER, BuildingType.TOWN_SQUARE, BuildingType.GUARDHOUSE].includes(b.type))
    const centre = (b: Building): { x: number; y: number } => ({ x: b.position.x + b.size.x / 2, y: b.position.y + b.size.y / 2 })
    for (const b of closed) {
      const d = doorOf(b)
      if (repair && isRoad(d.ax, d.ay)) continue
      // from the door to the nearest road
      roadCost = 0.35
      const toRoad = route(d.ax, d.ay, (x, y) => isRoad(x, y))
      if (toRoad && toRoad.length > 1) lay(toRoad.slice(0, -1))
      // and from most homes and shops across the ground to somewhere people go: the church, the inn, the pier...
      // Walking along a road earns nothing here (the road is already there), so these cut across the grass.
      if (repair) continue
      if (b.type === BuildingType.HOME || b.type === BuildingType.SHOP || b.type === BuildingType.CARPENTER_WORKSHOP || b.type === BuildingType.APOTHECARY) {
        if (Math.random() < 0.6) {
          const me = centre(b)
          // somewhere across the block, not next door: those are the shortcuts people wear into the grass
          const near = hubs.filter((h) => h.id !== b.id && Math.hypot(centre(h).x - me.x, centre(h).y - me.y) >= 9).sort((p, q) => Math.hypot(centre(p).x - me.x, centre(p).y - me.y) - Math.hypot(centre(q).x - me.x, centre(q).y - me.y))
          const hub = near[Math.floor(Math.random() * Math.min(3, near.length))]
          if (!hub) continue
          const hd = doorOf(hub)
          roadCost = 3
          const link = route(d.ax, d.ay, (x, y) => Math.abs(x - hd.ax) + Math.abs(y - hd.ay) <= 1)
          if (link) lay(link)
        }
      }
    }
  }

  public ensureDoorAccess(): void {
    for (const b of this.buildings.values()) {
      if (!isClosedBuilding(b)) continue
      const d = doorOf(b)
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const tile = this.getTile(d.ax + dx, d.ay + dy)
          if (!tile) continue
          if (tile.type === TileType.TREE || tile.type === TileType.WATER) {
            tile.type = TileType.GRASS
            tile.walkable = true
            delete tile.bridge
          }
        }
      }
    }
    this.ensureReachable()
  }

  // Water or trees can seal a doorstep into a pocket, and then nobody can ever walk there.
  // Lay a footbridge (or clear a way) from any such place back to the road.
  private ensureReachable(): void {
    const roadY = this.tiles.findIndex((row) => row.some((t) => t.type === TileType.ROAD))
    if (roadY < 0) return
    const root = { x: this.tiles[roadY].findIndex((t) => t.type === TileType.ROAD), y: roadY }
    const walled = (x: number, y: number): boolean => {
      const id = this.tiles[y][x].buildingId
      const b = id ? this.buildings.get(id) : undefined
      return Boolean(b && isClosedBuilding(b))
    }
    const around = (p: Vector2): Vector2[] => [[1, 0], [-1, 0], [0, 1], [0, -1]]
      .map(([dx, dy]) => ({ x: p.x + dx, y: p.y + dy }))
      .filter((n) => this.getTile(n.x, n.y) && !walled(n.x, n.y))
    const key = (p: Vector2): number => p.y * this.width + p.x

    for (const b of this.buildings.values()) {
      const reached = new Set<number>([key(root)])
      const open: Vector2[] = [root]
      while (open.length) {
        for (const n of around(open.pop()!)) {
          if (reached.has(key(n)) || !this.isWalkable(n.x, n.y)) continue
          reached.add(key(n))
          open.push(n)
        }
      }
      const door = doorOf(b)
      const goal = isClosedBuilding(b)
        ? { x: door.ax, y: door.ay }
        : { x: b.position.x + Math.floor(b.size.x / 2), y: b.position.y + Math.floor(b.size.y / 2) }
      if (!this.getTile(goal.x, goal.y) || reached.has(key(goal))) continue

      // the way back that has the fewest tiles to bridge or clear
      const from = new Map<number, Vector2 | null>([[key(goal), null]])
      let ring: Vector2[] = [goal]
      let next: Vector2[] = []
      let end: Vector2 | null = null
      while (!end && (ring.length || next.length)) {
        if (!ring.length) { ring = next; next = [] }
        const p = ring.shift()!
        if (reached.has(key(p))) { end = p; break }
        for (const n of around(p)) {
          if (from.has(key(n))) continue
          from.set(key(n), p)
          if (this.isWalkable(n.x, n.y)) ring.unshift(n)
          else next.push(n)
        }
      }
      for (let p: Vector2 | null | undefined = end; p; p = from.get(key(p))) {
        const tile = this.tiles[p.y][p.x]
        if (tile.walkable) continue
        if (tile.type === TileType.WATER) this.tiles[p.y][p.x] = { type: TileType.ROAD, walkable: true, bridge: true, cobble: true }
        else {
          tile.type = TileType.GRASS
          tile.walkable = true
        }
      }
    }
  }

  private generateTrees(): void {
    const treeChance = 0.02
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const tile = this.tiles[y][x]
        if (tile.type === TileType.GRASS && Math.random() < treeChance) {
          tile.type = TileType.TREE
          tile.walkable = false
        }
      }
    }
  }

  public repairBuildingOverlaps(): number {
    const savedBuildings = Array.from(this.buildings.values())
    for (const row of this.tiles) {
      for (const tile of row) {
        if (tile.type !== TileType.BUILDING && !tile.buildingId) continue
        tile.type = TileType.GRASS
        tile.walkable = true
        delete tile.buildingId
      }
    }

    this.buildings = new Map()
    let moved = 0
    for (const building of savedBuildings) {
      let x = Math.round(building.position.x)
      let y = Math.round(building.position.y)
      const w = Math.max(1, Math.round(building.size.x))
      const h = Math.max(1, Math.round(building.size.y))
      if (!this.canPlaceBuilding(x, y, w, h)) {
        const replacement = this.findNonOverlappingBuildingPosition(w, h)
        if (!replacement) continue
        x = replacement.x
        y = replacement.y
        moved++
      }
      building.position = { x, y }
      building.size = { x: w, y: h }
      this.buildings.set(building.id, building)
      this.markBuildingTiles(x, y, w, h, building.id)
    }
    this.ensureDoorAccess()
    return moved
  }

  private findNonOverlappingBuildingPosition(w: number, h: number): Vector2 | null {
    for (let y = 1; y <= this.height - h - 1; y++) {
      for (let x = 1; x <= this.width - w - 1; x++) {
        if (this.canPlaceBuilding(x, y, w, h)) return { x, y }
      }
    }
    return null
  }

  getTile(x: number, y: number): Tile | null {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) {
      return null
    }
    return this.tiles[y][x]
  }

  isWalkable(x: number, y: number): boolean {
    const tile = this.getTile(x, y)
    return tile?.walkable ?? false
  }

  getBuildingAt(x: number, y: number): Building | null {
    const tile = this.getTile(x, y)
    if (tile?.buildingId) {
      return this.buildings.get(tile.buildingId) ?? null
    }
    return null
  }

  public getBuildings(): Building[] {
    return Array.from(this.buildings.values())
  }

  // Places a genuinely new building at runtime (used for cult shrines),
  // searching outward from a preferred spot before falling back to any free
  // location in the world, the same placement rules world generation uses
  // (clearance, no road/water tiles).
  public tryPlaceBuilding(
    type: BuildingType,
    near: Vector2,
    w: number,
    h: number,
    options: { cultId?: string; name?: string } = {}
  ): Building | null {
    const maxRadius = 24
    let position: Vector2 | null = null
    const originX = Math.round(near.x)
    const originY = Math.round(near.y)
    search:
    for (let radius = 0; radius <= maxRadius; radius++) {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue
          const x = originX + dx
          const y = originY + dy
          if (this.canPlaceBuilding(x, y, w, h)) {
            position = { x, y }
            break search
          }
        }
      }
    }
    if (!position) position = this.findNonOverlappingBuildingPosition(w, h)
    if (!position) return null

    const building = this.createBuilding(type, position.x, position.y, w, h, options.name)
    if (options.cultId) building.cultId = options.cultId
    this.buildings.set(building.id, building)
    this.markBuildingTiles(position.x, position.y, w, h, building.id)
    return building
  }
}
