import { Agent } from '@/agent/Agent'
import { ActionType } from '@/types'
import { SystemDeps } from './SystemDeps'
import { CultState } from './CultSystem'
import { isCosmicCult } from './Endings'

// Two cults, and nothing else left to fight over.
//
// While any villager stands outside a cult, the cults spend their strength on that villager. Once every living
// villager belongs to a cult and more than one cult remains, nothing is left to push them together or apart, and the
// village would sit frozen. So each day the cults are given a roll: the two largest either make common cause and
// become one, or set on each other. The leaders' own natures weigh the roll; no outcome is scripted.
//
// An alliance leaves one cult and, with five or more left, the vote for Alderman. A war runs on, a mob against a
// rival at a time, until one cult is gone or its leaders grow tired of it and call a truce (which is a merger).

const RIVALRY_WAIT = 6 * 24 * 60
const DAILY_CHANCE = 0.45
const TRUCE_CHANCE = 0.18

type Cults = Map<string, Agent[]>

export class CultRivalry {
  private lastDay = 0
  private since: number | null = null
  // 'idA|idB' (sorted) for cults that have already gone to war
  private wars = new Set<string>()

  constructor(private deps: SystemDeps, private cult: { state: CultState }) {}

  // The cosmic cults, when every living villager is in one and there is more than one.
  private cultsInPlay(): Cults | null {
    const living = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider)
    if (living.length === 0 || !living.every((a) => isCosmicCult(a.state.cult))) return null
    const cults: Cults = new Map()
    for (const a of living) {
      const id = a.state.cult!.id
      cults.set(id, [...(cults.get(id) ?? []), a])
    }
    return cults.size >= 2 ? cults : null
  }

  // Wars between cults that are both still standing.
  private activeWars(cults: Cults): string[] {
    return [...this.wars].filter((key) => key.split('|').every((id) => cults.has(id)))
  }

  public save(): { lastDay: number; since: number | null; wars: string[] } {
    return { lastDay: this.lastDay, since: this.since, wars: [...this.wars] }
  }

  public load(saved: any): void {
    this.lastDay = saved?.lastDay ?? 0
    this.since = saved?.since ?? null
    this.wars = new Set(saved?.wars ?? [])
  }

  // True while the roll is still to be made, or a war is still being fought (the ending is held for either).
  public pending(now: number): boolean {
    const cults = this.cultsInPlay()
    if (!cults) return false
    if (this.activeWars(cults).length > 0) return true
    return this.since === null || now - this.since < RIVALRY_WAIT
  }

  private leaderOf(members: Agent[]): Agent {
    return members.find((m) => m.state.cult?.role === 'leader' || m.state.cult?.role === 'founder') ??
      [...members].sort((a, b) => b.state.personality.ambition - a.state.personality.ambition)[0]
  }

  private mean(members: Agent[], key: 'aggression' | 'friendliness' | 'ambition'): number {
    return members.reduce((t, m) => t + m.state.personality[key], 0) / members.length
  }

  public advance(): void {
    let cults = this.cultsInPlay()
    const now = this.deps.getAbsoluteMinute()
    if (!cults) { this.since = null; return }
    this.since ??= now
    const day = this.deps.getCurrentDay()
    if (day <= this.lastDay) return
    this.lastDay = day

    // wars already declared go on (or end in a truce) whichever cults are largest
    for (const key of this.activeWars(cults)) {
      const [idA, idB] = key.split('|')
      const membersA = cults.get(idA), membersB = cults.get(idB)
      if (!membersA || !membersB) continue
      const leaderA = this.leaderOf(membersA)
      const leaderB = this.leaderOf(membersB)
      if (Math.random() < TRUCE_CHANCE) this.merge(membersA, membersB, leaderA, leaderB, true)
      else this.war(membersA, membersB, leaderA, leaderB)
      cults = this.cultsInPlay()
      if (!cults) return
    }

    // the two largest cults not already at war may make common cause or turn on each other
    if (Math.random() >= DAILY_CHANCE) return
    const ranked = [...cults.entries()].sort((a, b) => b[1].length - a[1].length || Math.random() - 0.5)
    let pair: [[string, Agent[]], [string, Agent[]]] | null = null
    search: for (let i = 0; i < ranked.length; i++) {
      for (let j = i + 1; j < ranked.length; j++) {
        if (!this.wars.has([ranked[i][0], ranked[j][0]].sort().join('|'))) { pair = [ranked[i], ranked[j]]; break search }
      }
    }
    if (!pair) return
    const [[, membersA], [, membersB]] = pair

    const leaderA = this.leaderOf(membersA)
    const leaderB = this.leaderOf(membersB)

    const bond = leaderA.state.relationships.find((r) => r.agentId === leaderB.state.id)?.strength ?? 0
    const feud = membersA.some((m) => membersB.some((o) => m.state.grudges.includes(o.state.id) || o.state.grudges.includes(m.state.id)))
    const deityA = leaderA.state.beliefSystem.deities[0]?.name
    const sharedDeity = Boolean(deityA && deityA === leaderB.state.beliefSystem.deities[0]?.name)
    const aggression = (this.mean([leaderA], 'aggression') + this.mean([leaderB], 'aggression')) / 2
    const friendliness = (this.mean([leaderA], 'friendliness') + this.mean([leaderB], 'friendliness')) / 2
    const ambition = Math.max(leaderA.state.personality.ambition, leaderB.state.personality.ambition)
    const allyChance = Math.max(0.1, Math.min(0.85,
      0.35 + friendliness * 0.25 + (bond / 100) * 0.2 + (sharedDeity ? 0.2 : 0) - aggression * 0.3 - Math.max(0, ambition - 0.5) * 0.25 - (feud ? 0.2 : 0)
    ))
    if (Math.random() < allyChance) this.merge(membersA, membersB, leaderA, leaderB, false)
    else this.war(membersA, membersB, leaderA, leaderB)
  }

  private merge(membersA: Agent[], membersB: Agent[], leaderA: Agent, leaderB: Agent, truce: boolean): void {
    const now = this.deps.getAbsoluteMinute()
    // the larger cult stands; if they are level the more ambitious leader keeps the name
    const aWins = membersA.length !== membersB.length
      ? membersA.length > membersB.length
      : leaderA.state.personality.ambition >= leaderB.state.personality.ambition
    const [host, hostLeader, joining, joiningLeader] = aWins ? [membersA, leaderA, membersB, leaderB] : [membersB, leaderB, membersA, leaderA]
    const hostCult = hostLeader.state.cult!
    const oldName = joiningLeader.state.cult!.name
    const oldId = joiningLeader.state.cult!.id
    for (const m of joining) {
      m.state.cult = { id: hostCult.id, name: hostCult.name, role: 'member', joinedAtMinute: now, recruitedByAgentId: hostLeader.state.id, joinMethod: 'devotion' }
      m.state.cultRequests = []
      m.state.cultAgendas = []
      m.state.cultDesperation = undefined
      // grudges are kept: old blood does not wash out in a merger, and a cult may yet turn on itself
    }
    for (const key of [...this.wars]) if (key.split('|').includes(oldId)) this.wars.delete(key)
    const how = truce
      ? `After days of bloodshed the leaders of "${hostCult.name}" and "${oldName}" met and called a truce, and the lesser flock was folded into the greater.`
      : `${hostLeader.state.name} of "${hostCult.name}" and ${joiningLeader.state.name} of "${oldName}" made common cause: ${oldName} was folded into ${hostCult.name}, and ${joiningLeader.state.name} now follows where they once led.`
    const event = this.deps.eventBus.emit({
      type: 'cult_alliance',
      agentId: hostLeader.state.id,
      targetId: joiningLeader.state.id,
      actionType: ActionType.TALK,
      outcome: truce ? 'truce_merged' : 'merged',
      description: how,
      causationIds: [],
      worldStateDelta: { hostCultId: hostCult.id, hostCultName: hostCult.name, absorbedCultId: oldId, absorbedCultName: oldName, memberIds: joining.map((m) => m.state.id), truce },
      observers: [...host, ...joining].map((m) => m.state.id),
    })
    for (const m of [...host, ...joining]) m.addRecentMemory(event)
    console.log(`[CULT ALLIANCE] ${how}`)
    this.deps.story.queueStoryMoment(
      'cults_allied',
      truce ? `${hostCult.name} and ${oldName} lay down their arms` : `${oldName} joins ${hostCult.name}`,
      `${how} Members now of "${hostCult.name}": ${[...host, ...joining].map((m) => m.state.name).join(', ')}. Those who came over from "${oldName}": ${joining.map((m) => m.state.name).join(', ')}.`,
      hostLeader.state.id,
      event.id
    )
  }

  private war(membersA: Agent[], membersB: Agent[], leaderA: Agent, leaderB: Agent): void {
    const now = this.deps.getAbsoluteMinute()
    const fierceA = leaderA.state.personality.aggression + leaderA.state.personality.ambition
    const fierceB = leaderB.state.personality.aggression + leaderB.state.personality.ambition
    const aggressorIsA = fierceA >= fierceB
    const [attackers, attackLeader, defenders, defendLeader] = aggressorIsA ? [membersA, leaderA, membersB, leaderB] : [membersB, leaderB, membersA, leaderA]
    const attackCult = attackLeader.state.cult!
    const defendCult = defendLeader.state.cult!
    const key = [attackCult.id, defendCult.id].sort().join('|')
    const declared = !this.wars.has(key)
    this.wars.add(key)

    if (declared) {
      for (const a of attackers) for (const d of defenders) {
        if (!a.state.grudges.includes(d.state.id)) a.state.grudges.push(d.state.id)
        if (!d.state.grudges.includes(a.state.id)) d.state.grudges.push(a.state.id)
      }
      const event = this.deps.eventBus.emit({
        type: 'cult_war',
        agentId: attackLeader.state.id,
        targetId: defendLeader.state.id,
        actionType: ActionType.TALK,
        outcome: 'declared',
        description: `"${attackCult.name}" and "${defendCult.name}" have turned on one another: ${attackLeader.state.name} will not share the village with ${defendLeader.state.name}'s flock.`,
        causationIds: [],
        worldStateDelta: { aggressorCultId: attackCult.id, aggressorCultName: attackCult.name, defenderCultId: defendCult.id, defenderCultName: defendCult.name },
        observers: [...attackers, ...defenders].map((m) => m.state.id),
      })
      for (const m of [...attackers, ...defenders]) m.addRecentMemory(event)
      console.log(`[CULT WAR] ${event.description}`)
      this.deps.story.queueStoryMoment(
        'cults_at_war',
        `${attackCult.name} turns on ${defendCult.name}`,
        `${event.description} ${attackCult.name}: ${attackers.map((m) => m.state.name).join(', ')}. ${defendCult.name}: ${defenders.map((m) => m.state.name).join(', ')}. With no unbelievers left to win over, the two cults have only each other.`,
        attackLeader.state.id,
        event.id
      )
    }

    // a mob of the aggressors goes after one of the rivals, the leader now and then
    const mob = attackers.filter((m) => m.state.personality.aggression >= 0.3 && !this.cult.state.cultMobTargets.has(m.state.id))
    const raiders = mob.length > 0 ? mob : attackers.filter((m) => !this.cult.state.cultMobTargets.has(m.state.id))
    if (raiders.length === 0) return
    const target = Math.random() < 0.4 ? defendLeader : defenders[Math.floor(Math.random() * defenders.length)]
    this.cult.state.cultMobCooldownUntil.set(attackCult.id, now + 360)
    for (const m of raiders) {
      m.closeActiveConversation()
      this.deps.activeBlocks.delete(m.state.id)
      this.cult.state.cultMobTargets.set(m.state.id, target.state.id)
    }
    {
      const event = this.deps.eventBus.emit({
        type: 'cult_mob',
        agentId: raiders[0].state.id,
        targetId: target.state.id,
        actionType: ActionType.ATTACK,
        outcome: 'formed',
        description: `${raiders.map((m) => m.state.name).join(', ')} of ${attackCult.name} set out against ${target.state.name} of ${defendCult.name}.`,
        causationIds: [],
        worldStateDelta: { cultName: attackCult.name, memberIds: raiders.map((m) => m.state.id), rivalCult: defendCult.name },
        observers: raiders.map((m) => m.state.id),
      })
      for (const m of raiders) m.addRecentMemory(event)
    }
  }
}
