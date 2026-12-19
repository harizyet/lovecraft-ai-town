import { noteIntroductions } from '@/agent/systems/Strangers'
import { Agent } from '@/agent/Agent'
import { ActionType, RelationshipType, SimulationEvent } from '@/types'
import { EventBus } from '@/interaction/EventBus'
import type { World } from '@/world/World'
import { doorOf, isClosedBuilding } from '@/utils/AStarPathfinder'

export class AgentInteraction {
  private static readonly INSTANT_KILL_CHANCE = 0.1
  private eventBus: EventBus
  private witnessRadius: number
  private world: World | null = null
  nowMinute: () => number = () => 0
  // Who was seen going into and out of which building, and by whom out of doors. A killing behind a door is not seen,
  // but those who watched two people go in, or the one come out, have something to say.
  private rooms = new Map<string, string | null>()
  public sightings: { observer: string; who: string; room: string; kind: 'enter' | 'exit'; minute: number }[] = []

  constructor(eventBus: EventBus) {
    this.eventBus = eventBus
    this.witnessRadius = 8
  }

  // victim id -> the one a killer means the blame to fall on
  private framed = new Map<string, string>()
  public frame(victimId: string, scapegoatId: string): void {
    this.framed.set(victimId, scapegoatId)
  }

  public setWorld(world: World): void {
    this.world = world
  }

  // Called every minute: notes who has just gone into or out of a building, and who was out of doors to see it.
  public trackMovements(allAgents: Agent[]): void {
    if (!this.world) return
    const now = this.nowMinute()
    for (const agent of allAgents) {
      if (!agent.state.alive) continue
      const room = this.roomOf(agent.state.position)
      const before = this.rooms.get(agent.state.id)
      this.rooms.set(agent.state.id, room)
      if (before === undefined || before === room) continue
      for (const [id, kind] of [[room, 'enter'], [before, 'exit']] as const) {
        const b = id ? this.world.buildings.get(id) : undefined
        if (!b) continue
        const door = doorOf(b)
        for (const other of allAgents) {
          if (!other.state.alive || other === agent || this.roomOf(other.state.position)) continue
          if (Math.hypot(other.state.position.x - door.ax, other.state.position.y - door.ay) <= this.witnessRadius) {
            this.sightings.push({ observer: other.state.id, who: agent.state.id, room: b.id, kind, minute: now })
          }
        }
      }
    }
    if (this.sightings.length > 400) this.sightings = this.sightings.filter((x) => now - x.minute <= 240)
  }

  // Those out of doors beside a building, who could see its door.
  private nearDoor(roomId: string, allAgents: Agent[]): string[] {
    const b = this.world?.buildings.get(roomId)
    if (!b) return []
    const door = doorOf(b)
    return allAgents.filter((a) => a.state.alive && !this.roomOf(a.state.position) &&
      Math.hypot(a.state.position.x - door.ax, a.state.position.y - door.ay) <= this.witnessRadius).map((a) => a.state.id)
  }

  // The closed building someone is in, if they are in one.
  private roomOf(position: { x: number; y: number }): string | null {
    const b = this.world?.getBuildingAt(Math.round(position.x), Math.round(position.y))
    return b && isClosedBuilding(b) ? b.id : null
  }

  // Who could see something done at this spot. Walls matter: indoors only those in the same building see it, and
  // from indoors nobody sees what is done out of doors. Out of doors it is whoever is within sight of it.
  public witnessesAt(position: { x: number; y: number }, allAgents: Agent[]): Agent[] {
    const room = this.roomOf(position)
    return allAgents.filter((agent) => {
      if (!agent.state.alive) return false
      const there = this.roomOf(agent.state.position)
      if (room) return there === room
      if (there) return false
      return Math.hypot(agent.state.position.x - position.x, agent.state.position.y - position.y) <= this.witnessRadius
    })
  }

  public handleAttack(
    attacker: Agent,
    target: Agent,
    allAgents: Agent[]
  ): { damage: number; died: boolean; instantKill: boolean; eventId: string } {
    const demonProtected = Boolean(target.state.demon)
    const instantKill = !demonProtected && target.state.alive && Math.random() < AgentInteraction.INSTANT_KILL_CHANCE
    const damage = instantKill
      ? target.state.health
      : demonProtected ? 0 : 20 + Math.floor(Math.random() * 30)
    const died = target.takeDamage(damage, attacker.state.id, true)
    const reaction = died || demonProtected
      ? { developedFear: false, developedGrudge: false }
      : this.maybeDevelopAttackResentment(target, attacker, damage)

    const event = this.eventBus.emit({
      type: 'attack',
      agentId: attacker.state.id,
      actionType: ActionType.ATTACK,
      targetId: target.state.id,
      outcome: died ? 'death' : demonProtected ? 'invulnerable' : 'injury',
      description: demonProtected
        ? `${attacker.state.name} attacked ${target.state.name}, but the Entity is not a thing that can be slain by mortal weapons - the blow passed through it as if it were smoke.`
        : `${attacker.state.name} attacked ${target.state.name}${instantKill ? ' and struck them dead' : died ? ' and killed them' : ' and hurt them'}`,
      causationIds: this.findCausation(attacker.state.id, 'aggression'),
      worldStateDelta: {
        eventClassification: 'violent_incident',
        eventOccurred: true,
        instantKill,
        demonProtected,
        developedFear: reaction.developedFear,
        developedGrudge: reaction.developedGrudge,
        targetHealth: target.state.health,
        targetAlive: target.state.alive,
      },
      observers: [],
    })

    attacker.addRecentMemory(event)
    this.updateRelationships(attacker, target, 'hostile')
    this.notifyWitnesses(attacker.state.position, event.id, allAgents, 'attack')

    if (died) {
      this.handleDeath(target, attacker, allAgents)
    }

    return { damage, died, instantKill, eventId: event.id }
  }

  public handleConversation(
    speaker: Agent,
    listener: Agent,
    dialogue: string,
    causationIds: string[] = [],
    worldStateDelta: Record<string, unknown> = {}
  ): string {
    speaker.socialize()
    listener.socialize()
    noteIntroductions(speaker, listener, dialogue)

    const event = this.eventBus.emit({
      type: 'conversation',
      agentId: speaker.state.id,
      actionType: ActionType.TALK,
      targetId: listener.state.id,
      outcome: 'completed',
      description: `${speaker.state.name} said to ${listener.state.name}: "${dialogue}"`,
      causationIds,
      worldStateDelta,
      observers: [],
    })

    speaker.addRecentMemory(event)
    listener.addRecentMemory(event)
    this.updateRelationships(speaker, listener, 'friendly')

    return event.id
  }

  public handleCultSacrifice(
    sacrificer: Agent,
    victim: Agent,
    allAgents: Agent[],
    purpose = "to regain God's attention"
  ): { eventId: string; died: boolean } {
    if (!sacrificer.state.alive || !victim.state.alive) return { eventId: '', died: false }
    const fellow = victim.state.cult?.id === sacrificer.state.cult?.id ? 'fellow cult member ' : ''
    const selfSacrifice = sacrificer.state.id === victim.state.id
    const damage = victim.state.health
    const died = victim.takeDamage(damage, sacrificer.state.id, true)
    const cultName = sacrificer.state.cult?.name ?? 'their cult'
    const event = this.eventBus.emit({
      type: 'attack',
      agentId: sacrificer.state.id,
      targetId: victim.state.id,
      actionType: ActionType.ATTACK,
      outcome: 'death',
      description: selfSacrifice
        ? `${sacrificer.state.name} sacrificed themselves for ${cultName} ${purpose}.`
        : `${sacrificer.state.name} sacrificed ${fellow}${victim.state.name} for ${cultName} ${purpose}.`,
      causationIds: [],
      worldStateDelta: {
        eventClassification: 'violent_incident',
        eventOccurred: true,
        cultSacrifice: true,
        selfSacrifice,
        cultId: sacrificer.state.cult?.id,
        targetHealth: 0,
        targetAlive: false,
      },
      observers: [],
    })
    sacrificer.addRecentMemory(event)
    if (!selfSacrifice) {
      victim.addRecentMemory(event)
      this.updateRelationships(sacrificer, victim, 'hostile')
    }
    this.notifyWitnesses(sacrificer.state.position, event.id, allAgents, 'cult sacrifice')
    if (died) this.handleDeath(victim, sacrificer, allAgents)
    return { eventId: event.id, died }
  }

  // A killing meant to kill, done on a grudge: not a rite and not a brawl.
  public handleMurder(killer: Agent, victim: Agent, allAgents: Agent[]): { eventId: string; died: boolean } {
    if (!killer.state.alive || !victim.state.alive || victim.state.demon) return { eventId: '', died: false }
    const died = victim.takeDamage(victim.state.health, killer.state.id, true)
    const event = this.eventBus.emit({
      type: 'attack',
      agentId: killer.state.id,
      targetId: victim.state.id,
      actionType: ActionType.ATTACK,
      outcome: 'death',
      description: `${killer.state.name} murdered ${victim.state.name}.`,
      causationIds: this.findCausation(killer.state.id, 'aggression'),
      worldStateDelta: { eventClassification: 'violent_incident', eventOccurred: true, targetHealth: 0, targetAlive: false },
      observers: [],
    })
    killer.addRecentMemory(event)
    victim.addRecentMemory(event)
    this.updateRelationships(killer, victim, 'hostile')
    this.notifyWitnesses(killer.state.position, event.id, allAgents, 'murder')
    if (died) this.handleDeath(victim, killer, allAgents)
    return { eventId: event.id, died }
  }

  public handleHelp(
    helper: Agent,
    target: Agent
  ): string {
    target.heal(15 + Math.floor(Math.random() * 10))

    const event = this.eventBus.emit({
      type: 'help',
      agentId: helper.state.id,
      actionType: ActionType.HELP,
      targetId: target.state.id,
      outcome: 'healed',
      description: `${helper.state.name} helped ${target.state.name} recover`,
      causationIds: [],
      worldStateDelta: { targetHealth: target.state.health },
      observers: [],
    })

    helper.addRecentMemory(event)
    target.addRecentMemory(event)
    this.updateRelationships(helper, target, 'friendly')

    return event.id
  }

  public handleSteal(
    thief: Agent,
    target: Agent,
    allAgents: Agent[]
  ): string {
    const stolen = this.stealItem(target)

    const event = this.eventBus.emit({
      type: 'theft',
      agentId: thief.state.id,
      actionType: ActionType.STEAL,
      targetId: target.state.id,
      outcome: stolen ? 'success' : 'empty',
      description: `${thief.state.name} stole from ${target.state.name}${stolen ? ` (${stolen.name})` : ' - nothing to take'}`,
      causationIds: [],
      worldStateDelta: {},
      observers: [],
    })

    thief.addRecentMemory(event)
    target.addRecentMemory(event)
    this.updateRelationships(thief, target, 'hostile')
    this.notifyWitnesses(thief.state.position, event.id, allAgents, 'theft')

    return event.id
  }

  public handleFlee(
    agent: Agent,
    threatId: string,
    allAgents: Agent[]
  ): void {
    const threat = allAgents.find((a) => a.state.id === threatId)
    if (!threat) return

    const dx = agent.state.position.x - threat.state.position.x
    const dy = agent.state.position.y - threat.state.position.y
    const dist = Math.sqrt(dx * dx + dy * dy) || 1

    const fleeX = Math.round(agent.state.position.x + (dx / dist) * 5)
    const fleeY = Math.round(agent.state.position.y + (dy / dist) * 5)

    agent.moveTo(
      Math.max(1, Math.min(fleeX, 60)),
      Math.max(1, Math.min(fleeY, 40))
    )

    const event = this.eventBus.emit({
      type: 'flee',
      agentId: agent.state.id,
      actionType: ActionType.FLEE,
      targetId: threatId,
      outcome: 'fleeing',
      description: `${agent.state.name} is fleeing from ${threat.state.name}`,
      causationIds: [],
      worldStateDelta: {},
      observers: [],
    })

    agent.addRecentMemory(event)
    if (!agent.state.fears.includes(threatId)) agent.state.fears.push(threatId)
  }

  private maybeDevelopAttackResentment(
    victim: Agent,
    attacker: Agent,
    damage: number
  ): { developedFear: boolean; developedGrudge: boolean } {
    const severity = Math.min(1, damage / victim.state.maxHealth)
    const fearChance = Math.max(0.1, Math.min(0.8,
      0.15 + victim.state.personality.caution * 0.35 + severity * 0.3 -
      victim.state.personality.aggression * 0.1
    ))
    const grudgeChance = Math.max(0.1, Math.min(0.8,
      0.15 + victim.state.personality.aggression * 0.4 + severity * 0.3 -
      victim.state.personality.friendliness * 0.15
    ))
    const developedFear = !victim.state.fears.includes(attacker.state.id) && Math.random() < fearChance
    const developedGrudge = !victim.state.grudges.includes(attacker.state.id) && Math.random() < grudgeChance
    if (developedFear) victim.state.fears.push(attacker.state.id)
    if (developedGrudge) victim.state.grudges.push(attacker.state.id)
    return { developedFear, developedGrudge }
  }

  public handleSuicide(
    agent: Agent,
    allAgents: Agent[],
    description = `${agent.state.name} has committed suicide due to severe insanity.`
  ): string {
    agent.state.health = 0
    agent.state.alive = false
    agent.state.path = []
    agent.state.pathIndex = 0

    const event = this.eventBus.emit({
      type: 'death',
      agentId: agent.state.id,
      actionType: ActionType.ATTACK,
      targetId: agent.state.id,
      outcome: 'death',
      description,
      causationIds: [],
      worldStateDelta: { agentHealth: 0, agentAlive: false, suicide: true },
      observers: [],
    })

    agent.addRecentMemory(event)
    const witnessIds = this.notifyWitnesses(agent.state.position, event.id, allAgents, 'suicide')
    agent.state.lastDeath = { witnessIds: witnessIds.filter((id) => id !== agent.state.id) }
    return event.id
  }

  private handleDeath(
    deceased: Agent,
    killer: Agent,
    allAgents: Agent[]
  ): void {
    // Who saw it, before anything is said of it: a killing nobody could see is not known to be anyone's doing.
    const seers = this.witnessesAt(deceased.state.position, allAgents)
    const secret = seers.every((a) => a.state.id === deceased.state.id || a.state.id === killer.state.id)
    const event = this.eventBus.emit({
      type: 'death',
      agentId: deceased.state.id,
      actionType: ActionType.ATTACK,
      targetId: killer.state.id,
      outcome: 'death',
      description: secret
        ? `${deceased.state.name} has died, and nobody saw how`
        : `${deceased.state.name} has died, killed by ${killer.state.name}`,
      causationIds: [],
      worldStateDelta: { agentAlive: false, ...(secret ? { secret: true } : {}), ...(this.framed.has(deceased.state.id) ? { framedId: this.framed.get(deceased.state.id) } : {}) },
      observers: [],
    })

    deceased.addRecentMemory(event)
    const witnessIds = this.tellWitnesses(seers, event.id, 'death')
    const room = this.roomOf(deceased.state.position) ?? undefined
    deceased.state.lastDeath = {
      witnessIds: witnessIds.filter((id) => id !== deceased.state.id),
      ...(room ? { room, nearby: this.nearDoor(room, allAgents).filter((id) => id !== deceased.state.id && id !== killer.state.id) } : {}),
    }
    if (!secret) this.spreadGossip(deceased.state.id, killer.state.id, allAgents, deceased.state.position)
  }

  private updateRelationships(
    agent: Agent,
    target: Agent,
    interactionType: 'friendly' | 'hostile'
  ): void {
    // the Entity is not part of the village's web of friendships and grudges
    if (agent.state.demon || target.state.demon) return
    let rel = agent.state.relationships.find((r) => r.agentId === target.state.id)
    if (!rel) {
      rel = {
        agentId: target.state.id,
        type: RelationshipType.NEUTRAL,
        strength: 50,
        lastInteraction: 0,
      }
      agent.state.relationships.push(rel)
    }

    let tRel = target.state.relationships.find((r) => r.agentId === agent.state.id)
    if (!tRel) {
      tRel = {
        agentId: agent.state.id,
        type: RelationshipType.NEUTRAL,
        strength: 50,
        lastInteraction: 0,
      }
      target.state.relationships.push(tRel)
    }

    rel.lastInteraction = Date.now()
    tRel.lastInteraction = Date.now()

    if (interactionType === 'friendly') {
      rel.strength = Math.min(100, rel.strength + 10)
      tRel.strength = Math.min(100, tRel.strength + 10)

      if (rel.strength > 70) rel.type = RelationshipType.FRIEND
      if (tRel.strength > 70) tRel.type = RelationshipType.FRIEND
    } else {
      rel.strength = Math.max(0, rel.strength - 20)
      tRel.strength = Math.max(0, tRel.strength - 20)

      if (rel.strength < 30) rel.type = RelationshipType.ENEMY
      if (tRel.strength < 30) tRel.type = RelationshipType.ENEMY
    }
  }

  private stealItem(target: Agent): { id: string; name: string } | null {
    if (target.state.inventory.length === 0) return null
    const idx = Math.floor(Math.random() * target.state.inventory.length)
    const item = target.state.inventory.splice(idx, 1)[0]
    return { id: item.id, name: item.name }
  }

  private notifyWitnesses(
    position: { x: number; y: number },
    eventId: string,
    allAgents: Agent[],
    eventType: string
  ): string[] {
    return this.tellWitnesses(this.witnessesAt(position, allAgents), eventId, eventType)
  }

  private tellWitnesses(seers: Agent[], eventId: string, eventType: string): string[] {
    const witnessIds: string[] = []
    for (const agent of seers) {
      witnessIds.push(agent.state.id)
      const event: SimulationEvent = {
        id: `witness_${eventId}_${agent.state.id}`,
        timestamp: Date.now(),
        type: `witnessed_${eventType}`,
        agentId: agent.state.id,
        actionType: ActionType.IDLE,
        outcome: 'observed',
        description: `${agent.state.name} witnessed a ${eventType}`,
        causationIds: [eventId],
        worldStateDelta: {},
        observers: [],
      }
      agent.addRecentMemory(event)
    }
    return witnessIds
  }

  private spreadGossip(
    deceasedId: string,
    killerId: string,
    allAgents: Agent[],
    origin: { x: number; y: number }
  ): void {
    const deceased = allAgents.find((a) => a.state.id === deceasedId)
    const killer = allAgents.find((a) => a.state.id === killerId)
    if (!deceased || !killer) return

    const queue: Agent[] = allAgents
      .filter((a) => a.state.alive && a.state.id !== killerId)
      .filter((a) => this.witnessesAt(origin, [a]).length > 0)

    const informed = new Set<string>(queue.map((a) => a.state.id))

    for (const agent of queue) {
      const gossipEvent: SimulationEvent = {
        id: `gossip_${agent.state.id}_${deceasedId}`,
        timestamp: Date.now(),
        type: 'gossip_death',
        agentId: agent.state.id,
        actionType: ActionType.IDLE,
        outcome: 'informed',
        description: `${agent.state.name} heard that ${killer.state.name} killed ${deceased.state.name}`,
        causationIds: [],
        worldStateDelta: {},
        observers: [],
      }
      agent.addRecentMemory(gossipEvent)

      if (killer.state.demon) continue
      let rel = agent.state.relationships.find((r) => r.agentId === killerId)
      if (!rel) {
        rel = {
          agentId: killerId,
          type: RelationshipType.NEUTRAL,
          strength: 50,
          lastInteraction: 0,
        }
        agent.state.relationships.push(rel)
      }
      rel.strength = Math.max(0, rel.strength - 15)
      if (rel.strength < 30) rel.type = RelationshipType.ENEMY
    }
  }

  private findCausation(agentId: string, reason: string): string[] {
    const recent = this.eventBus.getRecentEvents(5)
    return recent
      .filter((e) => e.agentId === agentId)
      .map((e) => e.id)
  }
}
