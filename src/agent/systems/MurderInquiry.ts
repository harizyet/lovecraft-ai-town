import type { Agent } from '@/agent/Agent'
import { BuildingType } from '@/types'
import { ActionType, AgentAction, SimulationEvent } from '@/types'
import { SystemDeps } from './SystemDeps'

// A killing is looked into. When the body is found the constable goes round the village asking, with the same
// walking, talking and rumour-and-court machinery as any other inquiry. Those who saw it may say so; a
// congregation may close ranks round one of its own, in the questioning and again in the court. Once the evidence
// points at someone, the court is called.

export interface MurderCase {
  victimId: string
  killerId: string
  diedAt: number
  eventId: string
  mob: string[] // who set out with the killer
  investigatorId?: string
  framedId?: string // the one the killer meant to be blamed
  foundAt?: number // when the body was found, by someone with no part in it
  asked: string[]
  current?: { id: string; since: number }
  lastAsked: number
  evidence: Record<string, number> // suspect id -> weight
  shields: Record<string, boolean> // "witness>suspect" -> will they cover for them
}
export interface MurderState {
  open: MurderCase[]
  closed: string[] // victim ids
  mobs: Record<string, { members: string[]; at: number }> // by target
}
export const createMurderState = (): MurderState => ({ open: [], closed: [], mobs: {} })

const ACCUSE_AT = 45 // one honest eyewitness is enough
const CERTAIN_AT = 90
const MOST_QUESTIONED = 6

export class MurderInquiry {
  constructor(private deps: SystemDeps, public state: MurderState = createMurderState()) {}

  private find(id: string | undefined): Agent | undefined {
    return id ? this.deps.getAgents().find((a) => a.state.id === id) : undefined
  }

  private folk(): Agent[] {
    return this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider)
  }

  public onEvent(event: SimulationEvent): void {
    if (event.type === 'cult_mob' && event.targetId) {
      this.state.mobs[event.targetId] = { members: (event.worldStateDelta as { memberIds?: string[] }).memberIds ?? [], at: this.deps.getAbsoluteMinute() }
      return
    }
    if (event.type !== 'death' || !event.targetId || event.targetId === event.agentId) return
    const victim = this.find(event.agentId)
    const killer = this.find(event.targetId)
    // what is not a person cannot be taken up by a constable
    if (!victim || !killer || victim.state.demon || victim.state.outsider || killer.state.demon) return
    if (this.state.closed.includes(victim.state.id) || this.state.open.some((c) => c.victimId === victim.state.id)) return
    const now = this.deps.getAbsoluteMinute()
    const mob = this.state.mobs[victim.state.id]
    const framedId = (event.worldStateDelta as { framedId?: string }).framedId
    const scapegoat = this.find(framedId)
    this.state.open.push({
      victimId: victim.state.id, killerId: killer.state.id, diedAt: now, eventId: event.id,
      mob: mob && now - mob.at < 6 * 60 && mob.members.includes(killer.state.id) ? mob.members : [],
      asked: [], lastAsked: 0, evidence: scapegoat?.state.alive ? { [scapegoat.state.id]: 30 } : {}, shields: {},
      framedId: scapegoat?.state.alive ? scapegoat.state.id : undefined,
    })
    // the killer sees to it that talk goes the right way
    if (scapegoat?.state.alive) {
      const talk = this.deps.createRumour(`${scapegoat.state.name} killed ${victim.state.name}`, 'natural', killer.state.id, event.id, 0.7)
      for (const a of this.folk().filter((x) => x !== killer && x !== scapegoat && x.distanceTo(killer.state) <= 20).slice(0, 3)) this.deps.deliverRumour(talk, a, killer.state.id, [event.id])
    }
  }

  // While a killing is being looked into, talk about it waits for the constable before it comes to court.
  public covers(claim: string): boolean {
    return this.state.open.some((c) => {
      const name = this.find(c.victimId)?.state.name
      return Boolean(name) && claim.includes(name!)
    })
  }

  private involved(c: MurderCase, id: string): boolean {
    return id === c.killerId || c.mob.includes(id)
  }

  private witnesses(c: MurderCase): string[] {
    const seen = this.find(c.victimId)?.state.lastDeath?.witnessIds ?? []
    return seen.filter((id) => !this.involved(c, id))
  }

  // Whether this person will lie for that one. Those who struck together keep quiet together; a congregation
  // mostly stands by its own, the devout most of all, unless the dead was dear to them.
  private shields(c: MurderCase, witness: Agent, suspect: Agent): boolean {
    const key = `${witness.state.id}>${suspect.state.id}`
    if (c.shields[key] !== undefined) return c.shields[key]
    const together = c.mob.includes(witness.state.id) && this.involved(c, suspect.state.id)
    const congregation = Boolean(witness.state.cult && witness.state.cult.id === suspect.state.cult?.id)
    const grieves = witness.state.relationships.some((r) => r.agentId === c.victimId && r.strength >= 60)
    return (c.shields[key] = together || (congregation && !grieves && Math.random() < 0.35 + witness.state.beliefSystem.faith / 200))
  }

  private chooseInvestigator(c: MurderCase): Agent | undefined {
    const able = this.folk().filter((a) => a.state.id !== c.victimId && !this.involved(c, a.state.id) && !a.isInsane())
    return able.find((a) => a.state.currentJob === 'Constable')
      ?? able.find((a) => a.state.alderman || a.state.currentJob === 'Selectman')
      ?? [...able].sort((a, b) => b.state.reputation - a.state.reputation)[0]
  }

  private record(agent: Agent, outcome: string, description: string, c: MurderCase, targetId?: string): string {
    const event = this.deps.eventBus.emit({
      type: 'investigation', agentId: agent.state.id, targetId, actionType: ActionType.INVESTIGATE, outcome,
      description, causationIds: [c.eventId], worldStateDelta: { victimId: c.victimId }, observers: [agent.state.id],
    })
    agent.addRecentMemory(event)
    return event.id
  }

  // Whether the death has come out. A killing that was seen is known at once; one that was not is known only when
  // somebody who had no part in it comes upon the body. Until then the dead are only missing.
  public isFound(victimId: string): boolean {
    const c = this.state.open.find((k) => k.victimId === victimId)
    return !c || c.foundAt !== undefined
  }

  private findBody(c: MurderCase): void {
    if (c.foundAt !== undefined) return
    const victim = this.find(c.victimId)
    if (!victim) return
    const killer = this.find(c.killerId)
    const here = this.deps.agentInteraction.witnessesAt(victim.state.position, this.folk())
    const near = this.folk().filter((a) => a.distanceTo(victim.state) <= 3)
    const seen = this.witnesses(c).length > 0
    const finder = [...here, ...near].find((a) => a.state.id !== c.victimId && !this.involved(c, a.state.id) &&
      !(killer?.state.cult && a.state.cult?.id === killer.state.cult.id) && !a.isInsane())
    if (seen || finder) c.foundAt = this.deps.getAbsoluteMinute()
  }

  public update(): void {
    for (const k of this.state.open) this.findBody(k)
    if (this.state.open.length === 0) return
    const c = this.state.open.find((k) => k.foundAt !== undefined) // one at a time, oldest first
    if (!c) return
    const victim = this.find(c.victimId)
    // raised from the dead, or gone from the record
    if (!victim || victim.state.alive && !victim.state.exiled) return this.close(c)
    // already gone from the village by some other road: there is nobody left to name
    if (!this.find(c.killerId)?.state.alive) return this.close(c)
    const now = this.deps.getAbsoluteMinute()

    if (!c.investigatorId) {
      const investigator = this.chooseInvestigator(c)
      if (!investigator) return
      c.investigatorId = investigator.state.id
      // a killing nobody saw is only now known: the body is found, and the talk of it begins with the one who takes it up
      const found = [...this.deps.rumours.values()].find((r) => r.sourceEventId === c.eventId && !r.accusedAgentId)
      if (found) this.deps.deliverRumour(found, investigator, investigator.state.id, [c.eventId])
      // what they saw with their own eyes needs nobody's word
      if (this.witnesses(c).includes(investigator.state.id)) this.weigh(c, investigator, c.killerId, 60)
      this.record(investigator, 'murder_opened', `${investigator.state.name}, the village's ${(investigator.state.currentJob ?? 'villager').toLowerCase()}, has taken up the killing of ${victim.state.name}.`, c)
      return
    }

    const investigator = this.find(c.investigatorId)
    if (!investigator?.state.alive || investigator.isInsane()) { c.investigatorId = undefined; c.current = undefined; return }
    // nights, sleep and a sickbed come first: the inquiry waits rather than pulling against them
    const hour = Math.floor(this.deps.getMinuteOfDay() / 60)
    const occupied = this.deps.activeBlocks.get(investigator.state.id)?.action
    const laidUp = occupied?.action === 'sleep' || this.deps.world.getBuildings()
      .some((b) => b.type === BuildingType.APOTHECARY && b.name === occupied?.target)
    if (hour < 7 || !this.deps.simManager.getDayNight().isDaytime || laidUp) { c.current = undefined; return }

    const best = this.strongest(c)
    const left = this.folk().filter((a) => a !== investigator && !c.asked.includes(a.state.id))
    if ((best && best[1] >= CERTAIN_AT) || left.length === 0 || c.asked.length >= MOST_QUESTIONED) return this.conclude(c, investigator, victim)
    if (!c.current) {
      if (now - c.lastAsked < 20) return
      // witnesses first, then whoever is nearest
      const saw = this.witnesses(c)
      const next = left.sort((a, b) => Number(saw.includes(b.state.id)) - Number(saw.includes(a.state.id)) || investigator.distanceTo(a.state) - investigator.distanceTo(b.state))[0]
      c.current = { id: next.state.id, since: now }
    }
    this.question(c, investigator, victim)
  }

  private question(c: MurderCase, investigator: Agent, victim: Agent): void {
    const now = this.deps.getAbsoluteMinute()
    const other = this.find(c.current!.id)
    // could not be found: go on to somebody else
    if (!other?.state.alive || now - c.current!.since > 180) {
      c.asked.push(c.current!.id)
      c.current = undefined
      return
    }
    const action = {
      action: 'investigate', target: other.state.name, dialogue: '', emotionalState: 'determined', durationMinutes: 30,
      reasoning: `Finding out who killed ${victim.state.name}`,
    } as AgentAction
    const held = this.deps.activeBlocks.get(investigator.state.id)
    if (held?.action.reasoning !== action.reasoning || held.action.target !== action.target) {
      const eventId = this.record(investigator, 'seeking', `${investigator.state.name} went to question ${other.state.name} about ${victim.state.name}.`, c, other.state.id)
      this.deps.activeBlocks.set(investigator.state.id, { action, endsAt: now + 30, eventId })
    } else held.endsAt = now + 30

    const sim = this.deps.simManager.getSimTime()
    // an hour on and still not face to face: they are sent for, and give their account
    if (now - c.current!.since >= 60) return this.answer(c, investigator, other, victim)
    const eligibility = this.deps.conversationManager.checkConversationEligibility(investigator, other, sim)
    if (eligibility === 'tooFar') {
      // arrived where they were, or never set out: they have moved on since
      if (investigator.state.pathIndex >= investigator.state.path.length) investigator.moveTo(Math.round(other.state.position.x), Math.round(other.state.position.y))
      return
    }
    if (eligibility === 'busy') {
      // face to face with them: whatever else either was saying can wait
      for (const a of [investigator, other]) {
        const partner = this.find(a.getConversationPartnerId() ?? '')
        if (partner) this.deps.conversationManager.closeConversation(a, partner)
        else a.closeActiveConversation()
      }
      return
    }
    const question = `${victim.state.name} is dead by someone's hand. What did you see, and what have you heard?`
    const started = eligibility === 'active'
      ? this.deps.conversationManager.addTurn(investigator, other, question, sim)
      : this.deps.conversationManager.initiateConversation(investigator, other, question, `the killing of ${victim.state.name}`, sim, true)
    if (!started) return
    this.deps.agentInteraction.handleConversation(investigator, other, question, [c.eventId])
    this.answer(c, investigator, other, victim)
  }

  private answer(c: MurderCase, investigator: Agent, other: Agent, victim: Agent): void {
    this.testimony(c, investigator, other, victim)
    c.asked.push(other.state.id)
    c.current = undefined
    c.lastAsked = this.deps.getAbsoluteMinute()
    this.deps.activeBlocks.delete(investigator.state.id)
  }

  private weigh(c: MurderCase, investigator: Agent, suspectId: string, weight: number): void {
    const suspect = this.find(suspectId)
    // a constable of the same congregation is slow to believe it
    const slow = suspect && weight > 0 && this.shields(c, investigator, suspect) ? 0.6 : 1
    c.evidence[suspectId] = (c.evidence[suspectId] ?? 0) + weight * slow
  }

  // Nobody saw it done, but someone watched two people go through a door and one come out, or was beside the building.
  // It proves nothing, and it is more than hearsay.
  private circumstance(c: MurderCase, witnessId: string, killer: Agent, victim: Agent): { weight: number; text: string } | null {
    const room = victim.state.lastDeath?.room
    if (!room) return null
    const mine = this.deps.agentInteraction.sightings.filter((x) => x.observer === witnessId && x.room === room && x.minute >= c.diedAt - 180)
    const wentIn = (id: string): boolean => mine.some((x) => x.who === id && x.kind === 'enter' && x.minute <= c.diedAt)
    if (wentIn(killer.state.id) && wentIn(victim.state.id)) {
      return { weight: 30, text: 'said they had seen {killer} and {victim} go in together, and only {killer} come out.' }
    }
    if (mine.some((x) => x.who === killer.state.id && x.kind === 'exit' && x.minute >= c.diedAt - 5)) {
      return { weight: 18, text: 'said they were by the door, and saw {killer} come out of it.' }
    }
    if (victim.state.lastDeath?.nearby?.includes(witnessId)) {
      return { weight: 8, text: 'said they had been close by, and had noticed {killer} about the place.' }
    }
    return null
  }

  private testimony(c: MurderCase, investigator: Agent, witness: Agent, victim: Agent): void {
    const killer = this.find(c.killerId)!
    const id = witness.state.id
    let said: string
    if (this.involved(c, id)) {
      said = `${witness.state.name} denied any part in it.`
    } else if (this.witnesses(c).includes(id)) {
      if (this.shields(c, witness, killer)) {
        this.weigh(c, investigator, c.killerId, -10)
        said = `${witness.state.name} was close by, but said they saw nothing, and that ${killer.state.name} is no killer.`
      } else {
        this.weigh(c, investigator, c.killerId, 45)
        for (const m of c.mob) if (m !== c.killerId) this.weigh(c, investigator, m, 20)
        const others = c.mob.filter((m) => m !== c.killerId).map((m) => this.find(m)?.state.name).filter(Boolean)
        said = `${witness.state.name} said they saw ${killer.state.name}${others.length ? ` kill ${victim.state.name}, with ${others.join(' and ')} beside them` : ` kill ${victim.state.name}`}.`
      }
    } else if (this.circumstance(c, id, killer, victim)) {
      const seen = this.circumstance(c, id, killer, victim)!
      if (this.shields(c, witness, killer)) {
        this.weigh(c, investigator, c.killerId, -10)
        said = `${witness.state.name} had seen ${killer.state.name} about, but said there was nothing in it.`
      } else {
        this.weigh(c, investigator, c.killerId, seen.weight)
        said = `${witness.state.name} ${seen.text.replace('{killer}', killer.state.name).replace('{victim}', victim.state.name)}`
      }
    } else {
      // only what has reached their ears
      const heard = [...this.deps.rumours.values()].find((r) => r.status !== 'resolved' && r.heardBy.includes(id) && r.text.includes(victim.state.name) &&
        this.folk().some((s) => s !== victim && r.text.includes(s.state.name)))
      const named = heard && this.folk().find((s) => s !== victim && heard.text.includes(s.state.name))
      if (!named) said = `${witness.state.name} had nothing to tell.`
      else if (this.shields(c, witness, named)) {
        this.weigh(c, investigator, named.state.id, -10)
        said = `${witness.state.name} said the talk against ${named.state.name} was spite, and would hear no more of it.`
      } else {
        this.weigh(c, investigator, named.state.id, 15)
        said = `${witness.state.name} had heard it said that ${named.state.name} did it.`
      }
    }
    this.record(investigator, 'testimony', `Asked about ${victim.state.name}: ${said}`, c, id)
  }

  private strongest(c: MurderCase): [string, number] | undefined {
    return Object.entries(c.evidence).filter(([id]) => this.find(id)?.state.alive).sort((a, b) => b[1] - a[1])[0]
  }

  private conclude(c: MurderCase, investigator: Agent, victim: Agent): void {
    this.deps.activeBlocks.delete(investigator.state.id)
    const best = this.strongest(c)
    const accused = best && best[1] >= ACCUSE_AT ? this.find(best[0]) : undefined
    if (!accused || accused === investigator) {
      const text = `${investigator.state.name} could get nobody to say who killed ${victim.state.name}, and the matter was left there.`
      this.deps.story.queueStoryMoment('murder_inquiry', 'Nobody Saw', text, investigator.state.id, this.record(investigator, 'cold', text, c))
      return this.close(c)
    }
    const text = `${accused.state.name} killed ${victim.state.name}`
    const eventId = this.record(investigator, 'accused', `${investigator.state.name} has named ${accused.state.name} for the killing of ${victim.state.name}, and called for the court.`, c, accused.state.id)
    this.deps.story.queueStoryMoment('murder_inquiry', 'The Constable Names a Killer', `After going from door to door, ${investigator.state.name} has named ${accused.state.name} for the killing of ${victim.state.name} and called the village to sit in judgment.`, investigator.state.id, eventId)

    this.close(c) // the constable is done: the court may sit
    const rumour = this.deps.createRumour(text, 'natural', investigator.state.id, c.eventId, 0.9)
    rumour.courtEligible = true
    rumour.accusedAgentId = accused.state.id
    rumour.protectors = []
    // the constable lays it before everyone; the evidence decides who credits it, the congregation who will not
    for (const a of this.folk()) {
      this.deps.deliverRumour(rumour, a, investigator.state.id, [eventId])
      const belief = rumour.beliefs.find((b) => b.agentId === a.state.id)
      const shield = a !== accused && this.shields(c, a, accused)
      if (shield) rumour.protectors.push(a.state.id)
      if (!belief) continue
      const believes = a !== accused && !shield
      belief.stance = believes ? 'believer' : 'denier'
      belief.confidence = believes ? (this.witnesses(c).includes(a.state.id) ? 1 : Math.min(0.95, 0.4 + best![1] / 150)) : 0
    }
  }

  private close(c: MurderCase): void {
    this.state.open = this.state.open.filter((other) => other !== c)
    this.state.closed.push(c.victimId)
  }
}
