import { AgentState, TileType } from '@/types'
import type { World } from '@/world/World'
import { hashString } from './util'

// Where a villager on the motor road is drawn. The simulation walks them down the middle of the tile;
// on the tarmac they are shown at the side of it, out of the way of the traffic, except while crossing.
// The villager drawn and the driver deciding whether to stop both ask here, so that they agree.

const KERB = 0.9 // tiles from the road's centre line: just off the carriageway
const BRIDGE_KERB = 0.82 // inside the rails

export function kerbPosition(world: World, agent: AgentState, spreadX = 0, spreadZ = 0): { x: number; z: number } {
  const x = agent.position.x + 0.5 + spreadX
  const z = agent.position.y + 0.5 + spreadZ
  const tx = Math.round(agent.position.x)
  const ty = Math.round(agent.position.y)
  const tarmac = (a: number, b: number): boolean => {
    const t = world.tiles[b]?.[a]
    return t?.type === TileType.ROAD && !t.cobble
  }
  if (!tarmac(tx, ty)) return { x, z }
  const alongX = tarmac(tx - 1, ty) || tarmac(tx + 1, ty)
  const next = agent.path[agent.pathIndex]
  const end = agent.path[agent.path.length - 1]
  const along = next ? (alongX ? next.x - agent.position.x : next.y - agent.position.y) : 0
  const across = next ? (alongX ? next.y - agent.position.y : next.x - agent.position.x) : 0
  // on the way over: walk straight across (the drivers stop for them)
  if (Math.abs(across) > 0.1 && Math.abs(across) > Math.abs(along) * 0.75) return { x, z }
  const row = alongX ? ty : tx
  // the side they are bound for; failing that the right of the way they walk; failing that, their own habit
  let side = end ? Math.sign((alongX ? end.y : end.x) - row) : 0
  if (!side && Math.abs(along) > 0.05) side = Math.sign(along) * (alongX ? 1 : -1)
  if (!side) side = hashString(agent.id) % 2 ? 1 : -1
  const kerb = world.tiles[ty][tx].bridge ? BRIDGE_KERB : KERB
  const at = row + 0.5 + side * kerb
  return alongX ? { x, z: at + spreadZ * 0.3 } : { x: at + spreadX * 0.3, z }
}
