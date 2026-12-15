import { BuildingType, TileType, Vector2, Building } from '@/types'
import { World } from '@/world/World'

// Pathfinding over the tile grid. Villagers walk like people:
//  - 8-way movement, but never cutting a corner past a wall or tree;
//  - roads and paths are cheaper than open grass, so they keep to the roads;
//  - closed buildings (homes, the church, the pier...) can only be entered through their door,
//    from the doorstep in front of it. Inside, they move freely;
//  - the route is then pulled straight (string-pulled) wherever a straight walk is as cheap, so
//    they do not zig-zag along the grid.
// Open-air places (the square, market, farm, workshop yard, shrine) have no walls.

const CLOSED = new Set<BuildingType>([
  BuildingType.HOME,
  BuildingType.SHOP,
  BuildingType.RESTAURANT,
  BuildingType.TAVERN,
  BuildingType.MANOR,
  BuildingType.CHURCH,
  BuildingType.PIER,
  BuildingType.WORKSHOP,
  BuildingType.GUARDHOUSE,
  BuildingType.APOTHECARY,
])

export interface Door {
  x: number // the door tile, in the front (south) row of the building
  y: number
  ax: number // the doorstep: the tile just outside it
  ay: number
}

export function isClosedBuilding(b: Building): boolean {
  return CLOSED.has(b.type)
}

// Every building's door faces south (the front), in the middle of its front wall.
export function doorOf(b: Building): Door {
  const x = b.position.x + Math.floor(b.size.x / 2)
  const y = b.position.y + b.size.y - 1
  return { x, y, ax: x, ay: y + 1 }
}

const SQRT2 = Math.SQRT2
const ROAD_COST = 0.65

export class AStarPathfinder {
  // Set for the Entity, and for everyone while it walks the village: nobody can go into a building,
  // though anyone already inside can still walk out.
  public outdoorsOnly = false
  private W: number
  private H: number

  constructor(private world: World) {
    this.W = world.width
    this.H = world.height
  }

  // ---- the rules of the grid ------------------------------------------------------------

  private zoneAt(x: number, y: number): string {
    const id = this.world.getTile(x, y)?.buildingId
    if (!id) return ''
    const b = this.world.buildings.get(id)
    return b && CLOSED.has(b.type) ? id : ''
  }

  private cost(x: number, y: number): number {
    const t = this.world.getTile(x, y)
    if (!t) return Infinity
    if (t.bridge) return 0.8
    if (t.type === TileType.ROAD || t.type === TileType.PATH) return ROAD_COST
    if (t.type === TileType.BLIGHTED) return 1.4
    return 1
  }

  // May a villager step from one tile to the orthogonally or diagonally adjacent one?
  private canStep(ax: number, ay: number, bx: number, by: number): boolean {
    if (!this.world.isWalkable(ax, ay) || !this.world.isWalkable(bx, by)) return false
    const za = this.zoneAt(ax, ay)
    const zb = this.zoneAt(bx, by)
    if (this.outdoorsOnly && zb && za !== zb) return false
    const diagonal = ax !== bx && ay !== by
    if (diagonal) {
      // no cutting corners: all four tiles around the move must be in the same zone and open
      if (za !== zb) return false
      if (!this.world.isWalkable(ax, by) || !this.world.isWalkable(bx, ay)) return false
      return this.zoneAt(ax, by) === za && this.zoneAt(bx, ay) === za
    }
    if (za === zb) return true
    // crossing a wall: only by the door
    if (za && !zb) return this.isDoorCrossing(za, ax, ay, bx, by)
    if (!za && zb) return this.isDoorCrossing(zb, bx, by, ax, ay)
    return false
  }

  // `inside` is the tile in building `id`, `outside` the tile beyond the wall.
  private isDoorCrossing(id: string, ix: number, iy: number, ox: number, oy: number): boolean {
    const b = this.world.buildings.get(id)
    if (!b) return false
    const d = doorOf(b)
    return ix === d.x && iy === d.y && ox === d.ax && oy === d.ay
  }

  // ---- A* ---------------------------------------------------------------------------------

  findPath(start: Vector2, end: Vector2): Vector2[] {
    const W = this.W
    const sx = start.x
    const sy = start.y
    const ex = end.x
    const ey = end.y
    if (!this.world.getTile(sx, sy) || !this.world.getTile(ex, ey)) return []
    if (!this.world.isWalkable(ex, ey)) return []
    // no route into a closed building: say so now rather than searching the whole map for one
    if (this.outdoorsOnly && this.zoneAt(ex, ey) && this.zoneAt(sx, sy) !== this.zoneAt(ex, ey)) return []
    if (sx === ex && sy === ey) return [{ x: sx, y: sy }]

    const idx = (x: number, y: number): number => y * W + x
    const g = new Map<number, number>()
    const parent = new Map<number, number>()
    const closed = new Set<number>()
    // binary heap of [f, index]
    const heap: [number, number][] = []
    const push = (f: number, i: number): void => {
      heap.push([f, i])
      let c = heap.length - 1
      while (c > 0) {
        const p = (c - 1) >> 1
        if (heap[p][0] <= heap[c][0]) break
        ;[heap[p], heap[c]] = [heap[c], heap[p]]
        c = p
      }
    }
    const pop = (): [number, number] => {
      const top = heap[0]
      const last = heap.pop()!
      if (heap.length) {
        heap[0] = last
        let p = 0
        for (;;) {
          const l = p * 2 + 1
          const r = l + 1
          let m = p
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r
          if (m === p) break
          ;[heap[p], heap[m]] = [heap[m], heap[p]]
          p = m
        }
      }
      return top
    }
    const h = (x: number, y: number): number => {
      const dx = Math.abs(x - ex)
      const dy = Math.abs(y - ey)
      return (dx + dy + (SQRT2 - 2) * Math.min(dx, dy)) * ROAD_COST // octile, never over-estimates
    }

    const si = idx(sx, sy)
    g.set(si, 0)
    push(h(sx, sy), si)
    const goal = idx(ex, ey)
    let expanded = 0
    while (heap.length) {
      const [, ci] = pop()
      if (closed.has(ci)) continue
      if (ci === goal) return this.smooth(this.rebuild(ci, parent))
      closed.add(ci)
      if (++expanded > 6000) break
      const cx = ci % W
      const cy = (ci / W) | 0
      const cg = g.get(ci)!
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue
          const nx = cx + dx
          const ny = cy + dy
          if (nx < 0 || ny < 0 || nx >= W || ny >= this.H) continue
          const ni = idx(nx, ny)
          if (closed.has(ni)) continue
          if (!this.canStep(cx, cy, nx, ny)) continue
          const step = (dx && dy ? SQRT2 : 1) * this.cost(nx, ny)
          const ng = cg + step
          const old = g.get(ni)
          if (old === undefined || ng < old) {
            g.set(ni, ng)
            parent.set(ni, ci)
            push(ng + h(nx, ny), ni)
          }
        }
      }
    }
    return []
  }

  private rebuild(goal: number, parent: Map<number, number>): Vector2[] {
    const out: Vector2[] = []
    let cur: number | undefined = goal
    while (cur !== undefined) {
      out.push({ x: cur % this.W, y: (cur / this.W) | 0 })
      cur = parent.get(cur)
    }
    return out.reverse()
  }

  // ---- string pulling -----------------------------------------------------------------------

  // Cost of walking the straight line a -> b if every tile it touches is open and every
  // change of tile is a legal step, else Infinity. The line is traced exactly (every tile it
  // passes through, and a corner touch counts as a diagonal step), so nothing is clipped.
  private lineCost(a: Vector2, b: Vector2): number {
    const x0 = a.x + 0.5
    const y0 = a.y + 0.5
    const dx = b.x - a.x
    const dy = b.y - a.y
    const dist = Math.hypot(dx, dy)
    let cx = a.x
    let cy = a.y
    const stepX = Math.sign(dx)
    const stepY = Math.sign(dy)
    const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity
    const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity
    let tMaxX = dx !== 0 ? ((stepX > 0 ? cx + 1 : cx) - x0) / dx : Infinity
    let tMaxY = dy !== 0 ? ((stepY > 0 ? cy + 1 : cy) - y0) / dy : Infinity
    const cells: [number, number][] = [[cx, cy]]
    let guard = 0
    while ((cx !== b.x || cy !== b.y) && guard++ < 200) {
      const eps = 1e-9
      let nx = cx
      let ny = cy
      if (Math.abs(tMaxX - tMaxY) < eps) {
        nx += stepX
        ny += stepY
        tMaxX += tDeltaX
        tMaxY += tDeltaY
      } else if (tMaxX < tMaxY) {
        nx += stepX
        tMaxX += tDeltaX
      } else {
        ny += stepY
        tMaxY += tDeltaY
      }
      if (!this.canStep(cx, cy, nx, ny)) return Infinity
      cx = nx
      cy = ny
      cells.push([cx, cy])
    }
    if (cx !== b.x || cy !== b.y) return Infinity
    let total = 0
    for (const [x, y] of cells) total += this.cost(x, y) * (dist / cells.length)
    return total
  }

  private smooth(path: Vector2[]): Vector2[] {
    if (path.length <= 2) return path
    // cumulative cost along the original route
    const cum: number[] = [0]
    for (let i = 1; i < path.length; i++) {
      const diag = path[i].x !== path[i - 1].x && path[i].y !== path[i - 1].y
      cum.push(cum[i - 1] + (diag ? SQRT2 : 1) * this.cost(path[i].x, path[i].y))
    }
    const out: Vector2[] = [path[0]]
    let i = 0
    while (i < path.length - 1) {
      let best = i + 1
      // farthest waypoint reachable in a straight line that is no dearer than the route it replaces
      for (let j = path.length - 1; j > i + 1; j--) {
        const c = this.lineCost(path[i], path[j])
        if (c <= (cum[j] - cum[i]) * 1.02) {
          best = j
          break
        }
      }
      out.push(path[best])
      i = best
    }
    return out
  }
}
