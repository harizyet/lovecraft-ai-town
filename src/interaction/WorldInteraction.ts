import { worldConditions } from '@/agent/WorldConditions'
import { Agent } from '@/agent/Agent'
import { World } from '@/world/World'
import { ActionType, BuildingType, EmotionalState, SimulationEvent, TileType } from '@/types'
import { doorOf } from '@/utils/AStarPathfinder'
import { EventBus } from '@/interaction/EventBus'

const JOB_BUILDING_TYPES: Record<string, string> = {
  Fisherman: 'pier',
  Carpenter: 'carpenter_workshop',
  Merchant: 'market',
  'Constable': 'guardhouse',
  Doctor: 'apothecary',
  Selectman: 'manor',
  Innkeeper: 'tavern',
  Farmer: 'farm',
  Priest: 'church',
  Prophet: 'church',
  Investigator: 'guardhouse',
  Examiner: 'church',
}

export class WorldInteraction {
  private world: World
  private eventBus: EventBus
  // the game minute, so a ruin knows when it began to burn
  public nowMinute: () => number = () => 0

  constructor(world: World, eventBus: EventBus) {
    this.world = world
    this.eventBus = eventBus
  }

  public handleEnterBuilding(
    agent: Agent,
    buildingId: string
  ): boolean {
    const building = this.world.buildings.get(buildingId)
    if (!building) return false

    const bx = Math.round(agent.state.position.x)
    const by = Math.round(agent.state.position.y)
    const tile = this.world.getTile(bx, by)

    if (tile?.buildingId !== buildingId) {
      agent.moveTo(
        building.position.x + Math.floor(building.size.x / 2),
        building.position.y + Math.floor(building.size.y / 2)
      )
    }

    agent.state.currentBuilding = buildingId

    this.eventBus.emit({
      type: 'enter_building',
      agentId: agent.state.id,
      actionType: ActionType.MOVE,
      outcome: 'entered',
      description: `${agent.state.name} entered ${building.name}`,
      causationIds: [],
      worldStateDelta: { currentBuilding: buildingId },
      observers: [],
    })

    return true
  }

  public handleLeaveBuilding(agent: Agent): void {
    if (!agent.state.currentBuilding) return

    const building = this.world.buildings.get(agent.state.currentBuilding)
    const oldBuilding = agent.state.currentBuilding

    this.eventBus.emit({
      type: 'leave_building',
      agentId: agent.state.id,
      actionType: ActionType.MOVE,
      outcome: 'left',
      description: `${agent.state.name} left ${building?.name ?? 'a building'}`,
      causationIds: [],
      worldStateDelta: { currentBuilding: null },
      observers: [],
    })

    agent.state.currentBuilding = undefined
  }

  public handleWork(
    agent: Agent,
    allAgents: Agent[]
  ): void {
    const building = this.getCurrentBuilding(agent)
    // Work belongs at the villager's own workplace. Standing in some other building (the town
    // square after an assembly, a friend's house) is not the same as being at work; without
    // this check they "worked" wherever they stood and never went anywhere.
    const jobBuilding = this.jobBuildingFor(agent)
    if (!building || (jobBuilding && building.id !== jobBuilding.id)) {
      this.moveToJobBuilding(agent)
      if (!building || jobBuilding) return
    }
    if (!building) return

    const workEffects = this.getWorkEffects(building, agent)
    workEffects(agent)

    // Reward agent with wealth for working (capped at 100)
    agent.state.wealth = Math.min(100, agent.state.wealth + 10)

    this.eventBus.emit({
      type: 'work',
      agentId: agent.state.id,
      actionType: ActionType.WORK,
      outcome: 'worked',
      description: `${agent.state.name} is working at ${building.name} and earned 10 wealth`,
      causationIds: [],
      worldStateDelta: { wealth: agent.state.wealth },
      observers: [],
    })
  }

  // Arson: a villager sets a building alight (to settle a grudge, or to burn the evidence inside it).
  public handleDestroy(
    agent: Agent,
    targetId: string | null,
    allAgents: Agent[]
  ): void {
    const building = (targetId ? this.world.buildings.get(targetId) : undefined) ?? this.getCurrentBuilding(agent)
    if (!building || !isFlammable(building)) return
    // they have to be at the door with the torch
    const door = doorOf(building)
    if (Math.hypot(agent.state.position.x - door.ax, agent.state.position.y - door.ay) > 4) {
      agent.moveTo(door.ax, door.ay + 1)
      return
    }
    const result = this.burnBuilding(building, allAgents, agent)
    const witnesses = allAgents.filter((a) => a.state.alive && a.state.id !== agent.state.id && !a.state.demon && agent.distanceTo(a.state) <= 12)
    const lostEvidence = result.relicsLost.length > 0
    const event = this.eventBus.emit({
      type: 'destroy_building',
      agentId: agent.state.id,
      actionType: ActionType.DESTROY,
      outcome: 'destroyed',
      description: `${agent.state.name} set fire to ${building.name}${lostEvidence ? ', and what was hidden inside it burned too' : ''}`,
      causationIds: [],
      worldStateDelta: { destroyedBuilding: building.id, arson: true, burnedRelics: result.relicsLost, trapped: result.insideIds },
      observers: witnesses.map((a) => a.state.id),
    })
    agent.addRecentMemory(event)
    agent.state.reputation = Math.max(-100, agent.state.reputation - 15)
    for (const w of witnesses) {
      w.addRecentMemory(event)
      w.state.emotionalState = EmotionalState.AFRAID
    }
  }

  // The building is gone and its footprint left as burning rubble. Whoever is inside is driven out
  // (singed, never killed); relics lying in it are lost. `culprit` is only used to keep them out of it.
  public burnBuilding(building: import('@/types').Building, allAgents: Agent[], culprit: Agent | null): { insideIds: string[]; relicsLost: string[] } {
    const door = doorOf(building)
    const inside = (x: number, y: number): boolean =>
      x >= building.position.x - 0.5 && x < building.position.x + building.size.x + 0.5 &&
      y >= building.position.y - 0.5 && y < building.position.y + building.size.y + 0.5
    const insideIds: string[] = []
    for (const a of allAgents) {
      if (!a.state.alive || a.state.demon || a === culprit || !inside(a.state.position.x, a.state.position.y)) continue
      a.closeActiveConversation()
      a.state.position.x = door.ax + (Math.random() - 0.5) * 2
      a.state.position.y = door.ay + 1 + Math.random()
      a.state.path = []
      a.state.pathIndex = 0
      a.state.currentBuilding = undefined
      a.state.health = Math.max(1, a.state.health - (5 + Math.random() * 10))
      a.state.emotionalState = EmotionalState.PANICKED
      insideIds.push(a.state.id)
    }
    const relicsLost: string[] = []
    for (const [id, r] of Array.from(this.world.relics.entries())) {
      if (inside(r.position.x, r.position.y)) {
        relicsLost.push(r.title)
        this.world.relics.delete(id)
      }
    }
    this.destroyBuilding(culprit ?? allAgents[0], building, true)
    return { insideIds, relicsLost }
  }

  public handleGather(
    agent: Agent
  ): boolean {
    const bx = Math.round(agent.state.position.x)
    const by = Math.round(agent.state.position.y)
    const tile = this.world.getTile(bx, by)

    if (tile?.type === TileType.GRASS) {
      const item = {
        id: `gathered_${Date.now()}`,
        name: 'Herbs',
        type: 'resource',
        quantity: 1 + Math.floor(Math.random() * 3),
        data: { gatheredBy: agent.state.id },
      }
      agent.state.inventory.push(item)

      this.eventBus.emit({
        type: 'gather',
        agentId: agent.state.id,
        actionType: ActionType.GATHER,
        outcome: 'gathered',
        description: `${agent.state.name} gathered herbs`,
        causationIds: [],
        worldStateDelta: { inventory: [...agent.state.inventory] },
        observers: [],
      })

      return true
    }

    return false
  }

  public getBuildingsNearAgent(
    agent: Agent,
    radius: number = 5
  ): string[] {
    const bx = Math.round(agent.state.position.x)
    const by = Math.round(agent.state.position.y)
    const nearby: string[] = []

    for (const [id, building] of this.world.buildings) {
      const dx = building.position.x - bx
      const dy = building.position.y - by
      const dist = Math.sqrt(dx * dx + dy * dy)
      if (dist <= radius) {
        nearby.push(id)
      }
    }

    return nearby
  }

  private getCurrentBuilding(
    agent: Agent
  ): import('@/types').Building | null {
    if (agent.state.currentBuilding) {
      return this.world.buildings.get(agent.state.currentBuilding) ?? null
    }

    const bx = Math.round(agent.state.position.x)
    const by = Math.round(agent.state.position.y)
    return this.world.getBuildingAt(bx, by)
  }

  private jobBuildingFor(agent: Agent): import('@/types').Building | null {
    const job = agent.state.currentJob
    const type = job ? JOB_BUILDING_TYPES[job] : undefined
    if (!type) return null
    for (const building of this.world.buildings.values()) if (building.type === type) return building
    return null
  }

  private moveToJobBuilding(agent: Agent): void {
    const job = agent.state.currentJob
    if (!job) return

    const buildingTypes = JOB_BUILDING_TYPES

    const type = buildingTypes[job]
    if (!type) return

    for (const building of this.world.buildings.values()) {
      if (building.type === type) {
        agent.moveTo(
          building.position.x + Math.floor(building.size.x / 2),
          building.position.y + Math.floor(building.size.y / 2)
        )
        this.eventBus.emit({
          type: 'move_to_work',
          agentId: agent.state.id,
          actionType: ActionType.MOVE,
          outcome: 'moving',
          description: `${agent.state.name} heading to ${building.name} to work`,
          causationIds: [],
          worldStateDelta: {},
          observers: [],
        })
        return
      }
    }
  }

  private getWorkEffects(
    building: import('@/types').Building,
    agent: Agent
  ): (agent: Agent) => void {
    switch (building.type) {
      case BuildingType.HOME:
      case BuildingType.MANOR:
        return () => {
          agent.state.needs.energy = Math.min(100, agent.state.needs.energy + 20)
          agent.state.health = Math.min(
            agent.state.maxHealth,
            agent.state.health + 5
          )
        }

      case BuildingType.RESTAURANT:
      case BuildingType.TAVERN:
        return () => {
          agent.state.needs.hunger = Math.max(0, agent.state.needs.hunger - 25 * worldConditions.foodRelief)
          agent.state.needs.social = Math.min(100, agent.state.needs.social + 15)
        }

      case BuildingType.CHURCH:
      case BuildingType.APOTHECARY:
        return () => {
          agent.state.health = Math.min(
            agent.state.maxHealth,
            agent.state.health + 10
          )
          agent.state.needs.energy = Math.min(100, agent.state.needs.energy + 10)
        }

      case BuildingType.WORKSHOP:
      case BuildingType.PIER:
      case BuildingType.CARPENTER_WORKSHOP:
        return () => {
          const tool = {
            id: `tool_${Date.now()}`,
            name: 'Tool',
            type: 'tool',
            quantity: 1,
            data: { utility: 10 + Math.floor(Math.random() * 10) },
          }
          if (Math.random() > 0.5) {
            agent.state.inventory.push(tool)
          }
        }

      case BuildingType.SHOP:
      case BuildingType.MARKET:
      case BuildingType.FARM:
        return () => {
          agent.state.needs.hunger = Math.max(0, agent.state.needs.hunger - 15 * worldConditions.foodRelief)
        }

      default:
        return () => {
          agent.state.needs.energy = Math.max(
            0,
            agent.state.needs.energy - 5
          )
        }
    }
  }

  public destroyBuilding(
    agent: Agent,
    building: import('@/types').Building,
    quiet = false // a mass collapse reports itself once instead of building by building
  ): void {
    const buildingName = building.name

    for (let dy = 0; dy < building.size.y; dy++) {
      for (let dx = 0; dx < building.size.x; dx++) {
        const tx = building.position.x + dx
        const ty = building.position.y + dy
        const tile = this.world.getTile(tx, ty)
        if (tile) {
          tile.type = TileType.GRASS
          tile.walkable = true
          tile.buildingId = undefined
        }
      }
    }

    this.world.buildings.delete(building.id)
    this.world.ruins.set(building.id, { id: building.id, name: buildingName, x: building.position.x, y: building.position.y, w: building.size.x, h: building.size.y })

    const ruin = this.world.ruins.get(building.id)
    if (ruin) ruin.at = this.nowMinute()
    if (quiet) return
    this.eventBus.emit({
      type: 'destroy_building',
      agentId: agent.state.id,
      actionType: ActionType.DESTROY,
      outcome: 'destroyed',
      description: `${agent.state.name} destroyed ${buildingName}`,
      causationIds: [],
      worldStateDelta: { destroyedBuilding: building.id },
      observers: [],
    })
  }
}

// Open ground (a market, a park, a farm) has nothing to burn.
function isFlammable(building: import('@/types').Building): boolean {
  return ![BuildingType.TOWN_SQUARE, BuildingType.PARK, BuildingType.MARKET, BuildingType.FARM].includes(building.type)
}
