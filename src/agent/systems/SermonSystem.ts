import { Agent } from '@/agent/Agent'
import { ActionType, BuildingType, RelationshipType } from '@/types'
import { isClosedBuilding } from '@/utils/AStarPathfinder'
import { isCosmicCult } from './Endings'
import type { CultSystem } from './CultSystem'
import type { PrivateTalk } from './PrivateTalk'
import type { SystemDeps } from './SystemDeps'

// A leader calls the faithful to the cult's own place, away from other eyes, and speaks to them. What the leader
// speaks of is theirs to choose, unless a voice (or the player) leans on them to speak of one thing:
//   recruit  draw the unbelievers in, boldly: every follower sent out to win someone, quicker and less careful
//   secret   pass the word on quietly: followers win people one by one in private, and are told to keep their counsel
//   scheme   plan the fall of the cult's enemies: a name is chosen, and everyone in the room is set against it
export type SermonKind = 'recruit' | 'secret' | 'scheme'
export const SERMON_KINDS: SermonKind[] = ['recruit', 'secret', 'scheme']
export const SERMON_LABEL: Record<SermonKind, string> = { recruit: 'Win over the unbelievers', secret: 'Spread the word in secret', scheme: 'Plan the fall of their enemies' }

const SERMON_EVERY = 2 * 1440 // a leader's own habit
const DIRECTED_REST = 12 * 60
const GATHER_LIMIT = 180
const SPEAK_MINUTES = 40
const COVER_LIMIT = 45
const EVENING = { from: 17 * 60, to: 22 * 60 }
const FOLLOW = 0.7 // how readily a leader does what a voice presses on them; the more faith, the likelier

interface Gathering {
  cultId: string
  leaderId: string
  kind: SermonKind
  directed: boolean
  siteId: string
  siteName: string
  startedAt: number
  lastTick: number
  asked: number
  heldFor: number
  renewedAt: number
  covered: number
  speaking: boolean
  summoned: Set<string>
  seen: Map<string, 'cover' | 'slipped'>
}

export class SermonSystem {
  private gatherings: Gathering[] = []
  private lastHour = -1
  private nextAt = new Map<string, number>() // cult id -> not before this minute
  private placeOf = new Map<string, string>() // cult id -> the building it settled on
  private pressed = new Map<string, SermonKind>() // leader id -> what they have been urged to speak of

  constructor(private deps: SystemDeps, private cult: CultSystem, private talks: PrivateTalk) {}

  // The player or a voice leans on a leader. Returns what to tell them.
  public direct(leaderId: string, kind: SermonKind): { ok: boolean; message: string } {
    const leader = this.deps.getAgents().find((a) => a.state.id === leaderId && a.state.alive && !a.state.demon)
    if (!leader) return { ok: false, message: 'There is no one there to speak.' }
    const cult = leader.state.cult
    if (!cult || !isCosmicCult(cult) || (cult.role !== 'leader' && cult.role !== 'founder')) return { ok: false, message: `${leader.state.name} leads no cult.` }
    this.pressed.set(leaderId, kind)
    this.nextAt.set(cult.id, Math.min(this.nextAt.get(cult.id) ?? 0, this.deps.getAbsoluteMinute()))
    const note = this.deps.eventBus.emit({
      type: 'sermon_urged', agentId: leaderId, actionType: ActionType.PRAY, outcome: kind,
      description: `${leader.state.name} felt a certain urge to speak to the faithful: ${SERMON_LABEL[kind].toLowerCase()}.`,
      causationIds: [], worldStateDelta: { kind }, observers: [leaderId],
    })
    leader.addRecentMemory(note)
    return { ok: true, message: `${leader.state.name} will be moved to give a sermon on: ${SERMON_LABEL[kind].toLowerCase()}.` }
  }

  private agent(id: string): Agent | undefined { return this.deps.getAgents().find((a) => a.state.id === id && a.state.alive && !a.state.demon) }

  private busy(a: Agent): boolean {
    const block = this.deps.activeBlocks.get(a.state.id)
    return this.deps.pendingDecisions.has(a.state.id) || this.talks.isInTalk(a.state.id) || block?.action.action === 'sleep' ||
      !!block?.schemeId || !!block?.propheticTask || !!block?.summonLeaderId || block?.action.action === 'summon'
  }

  private hold(action: string, target: string | null, reasoning: string, durationMinutes: number) {
    return { action, target, reasoning, dialogue: '', emotionalState: 'calm', durationMinutes }
  }

  private at(g: Gathering, a: Agent): boolean {
    const b = this.deps.world.getBuildings().find((x) => x.id === g.siteId)
    if (!b) return false
    const room = this.deps.agentInteraction.roomOf(a.state.position)
    return room ? room === g.siteId : Math.hypot(a.state.position.x - b.position.x, a.state.position.y - b.position.y) <= 4
  }

  // The cult's own place: its shrine if it has raised one, else somewhere it has used before, else an empty closed
  // building near the leader (their own home first).
  private place(leader: Agent) {
    const cultId = leader.state.cult!.id
    const buildings = this.deps.world.getBuildings()
    const shrine = this.deps.findCultShrine(cultId)
    if (shrine) return shrine
    const known = buildings.find((b) => b.id === this.placeOf.get(cultId))
    if (known) return known
    const everyone = this.deps.getAgents()
    const empty = buildings.filter((b) => isClosedBuilding(b) && b.type !== BuildingType.TOWN_SQUARE && b.type !== BuildingType.CHURCH &&
      !everyone.some((a) => a.state.alive && a !== leader && this.deps.world.getBuildingAt(Math.round(a.state.position.x), Math.round(a.state.position.y))?.id === b.id))
    const home = this.deps.findBuildingOfType(leader, 'home')
    const chosen = empty.find((b) => b.id === home?.id) ?? [...empty].sort((x, y) =>
      Math.hypot(x.position.x - leader.state.position.x, x.position.y - leader.state.position.y) - Math.hypot(y.position.x - leader.state.position.x, y.position.y - leader.state.position.y))[0]
    if (chosen) this.placeOf.set(cultId, chosen.id)
    return chosen
  }

  private enemyOf(leader: Agent, cultId: string): Agent | undefined {
    const living = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider && a !== leader && a.state.cult?.id !== cultId)
    const hated = living.filter((a) => leader.state.grudges.includes(a.state.id) ||
      leader.state.relationships.some((r) => r.agentId === a.state.id && r.type === RelationshipType.ENEMY && r.strength < 35))
    // whoever hunts cults is a natural enemy
    const hunter = living.find((a) => a.state.antiCultGroup || a.state.outsider || a.state.currentJob === 'Investigator')
    return hated[0] ?? hunter ?? living.find((a) => a.state.politicalCamp && a.state.politicalCamp !== leader.state.politicalCamp)
  }

  private chooseKind(leader: Agent): SermonKind {
    const pressed = this.pressed.get(leader.state.id)
    if (pressed) {
      // a leader who has faith does what the voice presses; one who does not, speaks as they would have
      if (Math.random() < FOLLOW * (0.5 + leader.state.beliefSystem.faith / 200)) return pressed
    }
    const r = Math.random()
    return r < 0.45 ? 'recruit' : r < 0.8 ? 'secret' : 'scheme'
  }

  public update(): void {
    const now = this.deps.getAbsoluteMinute()
    if (this.deps.isCourtActive()) return
    const hourly = Math.floor(now / 60) !== this.lastHour
    this.lastHour = Math.floor(now / 60)
    this.gatherings = this.gatherings.filter((g) => this.advance(g, now))
    if (!hourly) return
    const minuteOfDay = now % 1440
    for (const leader of this.deps.getAgents()) {
      const cult = leader.state.cult
      if (!leader.state.alive || leader.state.demon || leader.state.outsider || !cult || !isCosmicCult(cult) || (cult.role !== 'leader' && cult.role !== 'founder')) continue
      if (this.gatherings.some((g) => g.cultId === cult.id) || this.busy(leader) || leader.state.sanity < 15) continue
      const pressed = this.pressed.has(leader.state.id)
      if ((this.nextAt.get(cult.id) ?? 0) > now) continue
      if (!pressed && (minuteOfDay < EVENING.from || minuteOfDay > EVENING.to)) continue
      const followers = this.deps.getAgents().filter((a) => a !== leader && a.state.alive && !a.state.demon && a.state.cult?.id === cult.id)
      if (!followers.length) continue
      if (!pressed && Math.random() > 0.3) continue
      const site = this.place(leader)
      if (!site) continue
      const kind = this.chooseKind(leader)
      this.pressed.delete(leader.state.id)
      this.gatherings.push({ cultId: cult.id, leaderId: leader.state.id, kind, directed: pressed, siteId: site.id, siteName: site.name,
        startedAt: now, lastTick: now, asked: -999, heldFor: 0, renewedAt: -999, covered: 0, speaking: false, summoned: new Set(), seen: new Map() })
      this.deps.startBlock(leader, this.hold('move', site.name, `${leader.state.name} means to speak to the faithful at ${site.name}`, 30))
      for (const f of followers) {
        if (this.busy(f)) continue
        if (Math.random() > 0.45 + f.state.beliefSystem.faith / 200) continue
        this.gatherings[this.gatherings.length - 1].summoned.add(f.state.id)
        this.deps.startBlock(f, this.hold('move', site.name, `${leader.state.name} sent word that the faithful should come to ${site.name}`, 30))
      }
    }
  }

  private end(g: Gathering, now: number, rested = true): false {
    this.nextAt.set(g.cultId, now + (!rested ? 6 * 60 : g.directed ? DIRECTED_REST : SERMON_EVERY))
    return false
  }

  private advance(g: Gathering, now: number): boolean {
    const leader = this.agent(g.leaderId)
    const dt = Math.max(0, now - g.lastTick)
    g.lastTick = now
    if (!leader?.state.cult || leader.state.cult.id !== g.cultId) return this.end(g, now, false)
    const members = [...g.summoned].map((id) => this.agent(id)).filter((a): a is Agent => !!a && a.state.cult?.id === g.cultId)

    if (!g.speaking) {
      if (now - g.startedAt > GATHER_LIMIT) return this.end(g, now, false)
      const here = members.filter((m) => this.at(g, m))
      if (this.at(g, leader) && (here.length >= 1)) g.speaking = true
      else {
        if (now - g.asked >= 25) {
          g.asked = now
          if (!this.at(g, leader)) this.deps.startBlock(leader, this.hold('move', g.siteName, `${leader.state.name} means to speak to the faithful at ${g.siteName}`, 30))
          for (const m of members) if (!this.at(g, m) && !this.talks.isInTalk(m.state.id)) this.deps.startBlock(m, this.hold('move', g.siteName, `${leader.state.name} sent word that the faithful should come to ${g.siteName}`, 30))
        }
        return true
      }
    }

    const present = members.filter((m) => this.at(g, m))
    // anyone else who could see or hear
    const witnesses = this.deps.agentInteraction.witnessesAt(leader.state.position, this.deps.getAgents()).filter((a) =>
      a !== leader && a.state.alive && !a.state.demon && a.state.cult?.id !== g.cultId)
    let stranger = false
    for (const who of witnesses) {
      const before = g.seen.get(who.state.id)
      if (!before) {
        const careful = leader.state.sanity >= 60 ? 0.9 : leader.state.sanity >= 35 ? 0.6 : 0.25
        if (Math.random() < careful) {
          g.seen.set(who.state.id, 'cover')
          this.deps.eventBus.emit({ type: 'sermon', agentId: leader.state.id, actionType: ActionType.TALK, outcome: 'acted_natural',
            description: `${leader.state.name} and the others at ${g.siteName} turned to talk of the harvest when ${who.state.name} looked in.`,
            causationIds: [], worldStateDelta: {}, observers: [leader.state.id, who.state.id, ...present.map((m) => m.state.id)] })
        } else {
          g.seen.set(who.state.id, 'slipped')
          const heard = this.deps.eventBus.emit({ type: 'sermon', agentId: who.state.id, actionType: ActionType.TALK, outcome: 'overheard',
            description: `${who.state.name} came upon ${leader.state.name} speaking to a gathering at ${g.siteName}, and heard enough of it to be afraid.`,
            causationIds: [], worldStateDelta: {}, observers: [who.state.id, leader.state.id, ...present.map((m) => m.state.id)] })
          who.addRecentMemory(heard)
          const rumour = this.deps.createRumour(`${leader.state.name} was seen preaching to a secret gathering at ${g.siteName}`, 'natural', who.state.id, heard.id, 0.6, undefined, { kind: 'event', description: `${who.state.name} came upon it` })
          this.deps.registerAgentCreatedRumour(rumour, who, 'invented')
        }
      }
      if (g.seen.get(who.state.id) === 'cover') stranger = true
    }
    if (stranger) {
      g.covered += dt
      if (g.covered > COVER_LIMIT) return this.end(g, now, false)
    } else if (present.length > 0) g.heldFor += dt
    else if (now - g.startedAt > GATHER_LIMIT) return this.end(g, now, false)

    if (now - g.renewedAt >= 20) {
      g.renewedAt = now
      for (const a of [leader, ...present]) this.deps.startBlock(a, this.hold('idle', null, a === leader ? `${leader.state.name} speaking to the faithful` : `${a.state.name} listening to ${leader.state.name}`, 30))
    }
    if (g.heldFor < SPEAK_MINUTES || present.length === 0) return true

    this.deliver(g, leader, present, now)
    return this.end(g, now)
  }

  private deliver(g: Gathering, leader: Agent, heard: Agent[], now: number): void {
    const cult = leader.state.cult!
    const names = heard.map((h) => h.state.name)
    const creed = leader.state.creed?.belief ? ` "${leader.state.creed.belief}"` : ''
    let text = ''
    const until = now + 36 * 60
    if (g.kind === 'recruit') {
      text = `${leader.state.name} told those gathered at ${g.siteName} to go out and win the unbelievers for ${cult.name}, and not to be shy of it.${creed}`
      for (const h of heard) this.talks.encourage(h.state.id, until, { tryChance: 0.35, careful: -0.2, boost: 0.1 })
      this.talks.encourage(leader.state.id, until, { tryChance: 0.5, careful: -0.2, boost: 0.1 })
    } else if (g.kind === 'secret') {
      text = `${leader.state.name} told those gathered at ${g.siteName} to pass the word on quietly, to one soul at a time and behind a closed door, and never to speak of it before the unbelieving.${creed}`
      for (const h of heard) this.talks.encourage(h.state.id, until, { tryChance: 0.22, careful: 0.1, boost: 0 })
      this.talks.encourage(leader.state.id, until, { tryChance: 0.4, careful: 0.1, boost: 0 })
    } else {
      const enemy = this.enemyOf(leader, cult.id)
      if (enemy) {
        text = `${leader.state.name} named ${enemy.state.name} to those gathered at ${g.siteName} as the one who stands in the way of ${cult.name}, and asked them to make an end of that.${creed}`
        for (const h of [leader, ...heard]) {
          if (!h.state.grudges.includes(enemy.state.id)) h.state.grudges.push(enemy.state.id)
          const rel = h.state.relationships.find((r) => r.agentId === enemy.state.id)
          if (rel) rel.strength = Math.max(0, rel.strength - 25)
        }
        names.push(`(against ${enemy.state.name})`)
      } else text = `${leader.state.name} spoke at ${g.siteName} of the enemies of ${cult.name}, but could name no one.${creed}`
    }
    const event = this.deps.eventBus.emit({
      type: 'sermon', agentId: leader.state.id, actionType: ActionType.PREACH, outcome: g.kind,
      description: `${text} ${heard.length} listened${names.length ? `: ${names.join(', ')}` : ''}.`,
      causationIds: [], worldStateDelta: { cultId: cult.id, kind: g.kind, directed: g.directed, heard: heard.length },
      observers: [leader.state.id, ...heard.map((h) => h.state.id)],
    })
    for (const a of [leader, ...heard]) {
      a.addRecentMemory(event)
      a.state.beliefSystem.faith = Math.min(100, a.state.beliefSystem.faith + 3)
      a.state.sanity = Math.min(100, a.state.sanity + 2) // being among the like-minded steadies them
    }
  }
}
