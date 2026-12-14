import { Structure, StructureKind, TileType, Vector2 } from '@/types'
import { doorOf, isClosedBuilding } from '@/utils/AStarPathfinder'
import type { World } from './World'

// Monuments, water and other street furniture. They are there to be looked at and walked round: their
// tiles are solid, and nothing lives, works or gathers in them.

const PLAN: { kind: StructureKind; w: number; h: number; names: string[] }[] = [
  // the large ones first, while there is still room for them
  { kind: 'pond', w: 4, h: 3, names: ['The Duck Pond'] },
  { kind: 'fountain', w: 3, h: 3, names: ['The Temperance Fountain'] },
  { kind: 'bandstand', w: 3, h: 3, names: ['The Bandstand'] },
  { kind: 'clock_tower', w: 2, h: 2, names: ['The Town Clock'] },
  { kind: 'statue', w: 2, h: 2, names: ['Statue of Captain Josiah Marsh'] },
  { kind: 'obelisk', w: 1, h: 1, names: ['The Mariners’ Memorial'] },
  { kind: 'well', w: 1, h: 1, names: ['The Old Well'] },
  { kind: 'trough', w: 2, h: 1, names: ['The Horse Trough'] },
  { kind: 'well', w: 1, h: 1, names: ['The Widow’s Well'] },
  { kind: 'statue', w: 2, h: 2, names: ['The Weeping Angel'] },
]

// Fills the village with whatever of the plan there is room for. `keepClear` holds spots that must stay
// open: where villagers stand or are walking, and anything lying on the ground.
export function placeStructures(world: World, keepClear: Vector2[] = []): void {
  const doors = world.getBuildings().filter(isClosedBuilding).map((b) => doorOf(b))
  const isWay = (x: number, y: number): boolean => {
    const t = world.getTile(x, y)?.type
    return t === TileType.ROAD || t === TileType.PATH
  }

  const fits = (x: number, y: number, w: number, h: number): boolean => {
    if (x < 2 || y < 2 || x + w > world.width - 2 || y + h > world.height - 2) return false
    // the footprint is bare grass, and the ring round it is all open ground: that ring is what
    // guarantees a structure can always be walked round and never cuts the village in two
    for (let ty = y - 1; ty <= y + h; ty++) {
      for (let tx = x - 1; tx <= x + w; tx++) {
        const t = world.getTile(tx, ty)
        if (!t || !t.walkable || t.buildingId || t.structureId || t.bridge) return false
        const inside = tx >= x && tx < x + w && ty >= y && ty < y + h
        if (inside && t.type !== TileType.GRASS) return false
      }
    }
    const near = (p: Vector2, gap: number): boolean => p.x > x - gap - 1 && p.x < x + w + gap && p.y > y - gap - 1 && p.y < y + h + gap
    if (doors.some((d) => near({ x: d.ax, y: d.ay }, 2))) return false
    if (keepClear.some((p) => near(p, 0))) return false
    // well apart from one another, so that they are spread about the village
    return [...world.structures.values()].every((s) =>
      x >= s.position.x + s.size.x + 4 || s.position.x >= x + w + 4 || y >= s.position.y + s.size.y + 4 || s.position.y >= y + h + 4)
  }

  // beside a road or footpath, where people will pass it
  const byTheWay = (x: number, y: number, w: number, h: number): boolean => {
    for (let ty = y - 2; ty < y + h + 2; ty++) {
      for (let tx = x - 2; tx < x + w + 2; tx++) if (isWay(tx, ty)) return true
    }
    return false
  }

  for (const item of PLAN) {
    const name = item.names[0]
    if ([...world.structures.values()].some((s) => s.name === name)) continue
    const spots: Vector2[] = []
    for (let y = 2; y < world.height - 2; y++) {
      for (let x = 2; x < world.width - 2; x++) if (fits(x, y, item.w, item.h) && byTheWay(x, y, item.w, item.h)) spots.push({ x, y })
    }
    if (spots.length === 0) continue
    // the best of a few random spots: central more often than not, without bunching in one place
    const fromMiddle = (p: Vector2): number => Math.hypot(p.x - world.width / 2, p.y - world.height / 2)
    let best = spots[Math.floor(Math.random() * spots.length)]
    for (let i = 0; i < 2; i++) {
      const other = spots[Math.floor(Math.random() * spots.length)]
      if (fromMiddle(other) < fromMiddle(best)) best = other
    }
    const structure: Structure = {
      id: `structure_${item.kind}_${Math.random().toString(36).slice(2, 9)}`,
      kind: item.kind,
      name,
      position: { x: best.x, y: best.y },
      size: { x: item.w, y: item.h },
    }
    world.structures.set(structure.id, structure)
    for (let ty = best.y; ty < best.y + item.h; ty++) {
      for (let tx = best.x; tx < best.x + item.w; tx++) {
        const tile = world.getTile(tx, ty)!
        tile.structureId = structure.id
        tile.walkable = false
      }
    }
  }
}
