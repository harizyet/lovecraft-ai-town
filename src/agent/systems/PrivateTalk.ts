import { Agent } from '@/agent/Agent'
import { ActionType, BuildingType } from '@/types'
import { isClosedBuilding } from '@/utils/AStarPathfinder'
import { isCosmicCult } from './Endings'
import type { CultSystem } from './CultSystem'
import type { SystemDeps } from './SystemDeps'

// A word in private. A believer draws someone who does not believe into an empty building and tells them what they
// have come to think. A stranger who walks in, if the two are careful, finds them speaking of something else; a
// fellow believer who walks in is welcome to stay, and helps. A careless one is overheard. Leaders do this often and
// well; followers do it too, less often and with less to show for it.
const TALK_MINUTES = { leader: 45, member: 70 }
const GATHER_LIMIT = 150 // minutes to get both of them to the place
const COVER_LIMIT = 40 // minutes of pretending before they part without having said it
const HOST_REST = { leader: 8 * 60, member: 14 * 60 }
const GUEST_REST = 6 * 60
const TRY_CHANCE_PER_HOUR = { leader: 0.25, member: 0.08 }
const CAREFUL_SANITY = 60 // above this a mind is clear enough to change the subject smoothly
const SLIP_SANITY = 35 // below this it hardly tries
const WAKING = { from: 7 * 60, to: 21 * 60 }

type Phase = 'gathering' | 'talking'
interface Session {
  hostId: string
  guestId: string
  siteId: string
  siteName: string
  phase: Phase
  startedAt: number
  lastTick: number
  talked: number
  coverSince: number | null
  covered: number
  seen: Map<string, 'helper' | 'cover' | 'slipped'>
  renewedAt: number
  asked: number
}

export class PrivateTalk {
  private sessions: Session[] = []
  private lastHour = -1
  private restUntil = new Map<string, number>() // villager id -> not before this minute
  private tries = new Map<string, number>() // host+guest -> earlier private words
  // after a sermon: how keen they are to win someone, how careful they will be about it, and how much easier it comes
  private style = new Map<string, { until: number; tryChance: number; careful: number; boost: number }>()

  constructor(private deps: SystemDeps, private cult: CultSystem) {}

  public encourage(id: string, until: number, style: { tryChance: number; careful: number; boost: number }): void {
    this.style.set(id, { until, ...style })
  }

  private styleOf(id: string) {
    const s = this.style.get(id)
    return s && s.until > this.deps.getAbsoluteMinute() ? s : undefined
  }

  public isInTalk(id: string): boolean { return this.sessions.some((s) => s.hostId === id || s.guestId === id) }

  private agent(id: string): Agent | undefined { return this.deps.getAgents().find((a) => a.state.id === id && a.state.alive && !a.state.demon) }

  private roomOf(a: Agent): string | null { return this.deps.agentInteraction.roomOf(a.state.position) }

  private busy(a: Agent): boolean {
    const block = this.deps.activeBlocks.get(a.state.id)
    return this.deps.pendingDecisions.has(a.state.id) || this.isInTalk(a.state.id) || block?.action.action === 'sleep' ||
      !!block?.schemeId || !!block?.propheticTask || !!block?.summonLeaderId || block?.action.action === 'summon'
  }

  public update(): void {
    const now = this.deps.getAbsoluteMinute()
    if (this.deps.isCourtActive()) return
    const hourly = Math.floor(now / 60) !== this.lastHour
    this.lastHour = Math.floor(now / 60)
    this.sessions = this.sessions.filter((s) => this.advance(s, now))
    if (!hourly) return
    const minuteOfDay = now % 1440
    if (minuteOfDay < WAKING.from || minuteOfDay > WAKING.to) return
    for (const host of this.deps.getAgents()) {
      if (!host.state.alive || host.state.demon || host.state.outsider || !isCosmicCult(host.state.cult)) continue
      const kind = host.state.cult!.role === 'leader' || host.state.cult!.role === 'founder' ? 'leader' : 'member'
      if (this.busy(host) || (this.restUntil.get(host.state.id) ?? 0) > now || host.state.sanity < 20) continue
      if (Math.random() > Math.max(TRY_CHANCE_PER_HOUR[kind], this.styleOf(host.state.id)?.tryChance ?? 0)) continue
      const guest = this.pickGuest(host)
      if (guest) this.begin(host, guest, now)
    }
  }

  // Someone the host is fond of, or at least near, who could be won.
  private pickGuest(host: Agent): Agent | undefined {
    const candidates = this.deps.getAgents().filter((g) => g !== host && this.cult.canConfideIn(host, g) && !this.busy(g) &&
      (this.restUntil.get(g.state.id) ?? 0) <= this.deps.getAbsoluteMinute())
    if (!candidates.length) return undefined
    const score = (g: Agent) => (host.state.relationships.find((r) => r.agentId === g.state.id)?.strength ?? 40) - host.distanceTo(g.state) * 0.5 + Math.random() * 25
    return candidates.sort((a, b) => score(b) - score(a))[0]
  }

  // Somewhere with nobody in it: the host's own home if empty, else the nearest empty closed building.
  private site(host: Agent, guest: Agent) {
    const everyone = this.deps.getAgents()
    const empty = this.deps.world.getBuildings().filter((b) => isClosedBuilding(b) && b.type !== BuildingType.TOWN_SQUARE &&
      !this.sessions.some((o) => o.siteId === b.id) &&
      !everyone.some((a) => a.state.alive && a !== host && a !== guest && this.deps.world.getBuildingAt(Math.round(a.state.position.x), Math.round(a.state.position.y))?.id === b.id))
    const home = this.deps.findBuildingOfType(host, 'home')
    return empty.find((b) => b.id === home?.id) ?? [...empty].sort((x, y) =>
      Math.hypot(x.position.x - host.state.position.x, x.position.y - host.state.position.y) - Math.hypot(y.position.x - host.state.position.x, y.position.y - host.state.position.y))[0]
  }

  private begin(host: Agent, guest: Agent, now: number): void {
    const building = this.site(host, guest)
    if (!building) return
    // the guest may not care to be led off alone
    const fondness = guest.state.relationships.find((r) => r.agentId === host.state.id)?.strength ?? 50
    if (Math.random() > 0.45 + fondness / 200 - guest.state.personality.caution * 0.25) {
      this.restUntil.set(host.state.id, now + 3 * 60)
      return
    }
    this.sessions.push({ hostId: host.state.id, guestId: guest.state.id, siteId: building.id, siteName: building.name, phase: 'gathering',
      startedAt: now, lastTick: now, talked: 0, coverSince: null, covered: 0, seen: new Map(), renewedAt: -999, asked: -999 })
    this.deps.startBlock(host, this.hold('move', building.name, `${host.state.name} means to speak to ${guest.state.name} alone`, 30))
    this.deps.startBlock(guest, this.hold('move', building.name, `${host.state.name} asked ${guest.state.name} to come to ${building.name}`, 30))
  }

  private hold(action: string, target: string | null, reasoning: string, durationMinutes: number) {
    return { action, target, reasoning, dialogue: '', emotionalState: 'calm', durationMinutes }
  }

  private end(s: Session, now: number, why: string, rest = true): false {
    const host = this.agent(s.hostId)
    if (host && rest) {
      const kind = host.state.cult?.role === 'leader' || host.state.cult?.role === 'founder' ? 'leader' : 'member'
      this.restUntil.set(s.hostId, now + HOST_REST[kind])
    }
    if (rest) this.restUntil.set(s.guestId, now + GUEST_REST)
    if (host && why) host.addRecentMemory(this.note(host, 'private_talk', why, [s.hostId, s.guestId]))
    return false
  }

  private note(about: Agent, outcome: string, description: string, observers: string[]) {
    return this.deps.eventBus.emit({ type: 'private_talk', agentId: about.state.id, actionType: ActionType.TALK, outcome, description,
      causationIds: [], worldStateDelta: {}, observers })
  }

  // Returns false once the session is over.
  private advance(s: Session, now: number): boolean {
    const host = this.agent(s.hostId)
    const guest = this.agent(s.guestId)
    const dt = Math.max(0, now - s.lastTick)
    s.lastTick = now
    if (!host || !guest || !host.state.cult || !this.cult.canConfideIn(host, guest)) return this.end(s, now, '', false)
    const building = this.deps.world.getBuildings().find((b) => b.id === s.siteId)
    if (!building) return this.end(s, now, '', false)
    const inside = (a: Agent) => this.roomOf(a) === s.siteId

    if (s.phase === 'gathering') {
      if (now - s.startedAt > GATHER_LIMIT) return this.end(s, now, `${host.state.name} never got ${guest.state.name} alone`)
      if (inside(host) && inside(guest)) {
        s.phase = 'talking'
        this.note(host, 'drew_aside', `${host.state.name} drew ${guest.state.name} aside into ${s.siteName}, and shut the door.`, [s.hostId, s.guestId])
        return true
      }
      if (now - s.asked >= 25) {
        s.asked = now
        if (!inside(host)) this.deps.startBlock(host, this.hold('move', s.siteName, `${host.state.name} means to speak to ${guest.state.name} alone`, 30))
        if (!inside(guest)) this.deps.startBlock(guest, this.hold('move', s.siteName, `${host.state.name} asked ${guest.state.name} to come to ${s.siteName}`, 30))
      }
      return true
    }

    // talking
    if (!inside(host) || !inside(guest)) return this.end(s, now, `${host.state.name} and ${guest.state.name} were parted before it was said`)
    const present = this.deps.getAgents().filter((a) => a.state.alive && a !== host && a !== guest && inside(a))
    const helpers: Agent[] = []
    let stranger = false
    for (const who of present) {
      const kin = !!who.state.cult && who.state.cult.id === host.state.cult.id
      if (kin) {
        helpers.push(who)
        if (!s.seen.has(who.state.id)) {
          s.seen.set(who.state.id, 'helper')
          this.note(host, 'joined_in', `${who.state.name}, of ${host.state.cult.name}, came in on ${host.state.name} and ${guest.state.name}, and stayed to speak with them.`, [s.hostId, s.guestId, who.state.id])
        }
        continue
      }
      const before = s.seen.get(who.state.id)
      if (!before) {
        // a stranger comes in: a clear mind changes the subject, a fraying one does not manage it
        const careful = Math.max(0.05, Math.min(0.98, (host.state.sanity >= CAREFUL_SANITY ? 0.9 : host.state.sanity >= SLIP_SANITY ? 0.6 : 0.25) + (this.styleOf(host.state.id)?.careful ?? 0)))
        if (Math.random() < careful) {
          s.seen.set(who.state.id, 'cover')
          this.note(host, 'acted_natural', `${host.state.name} and ${guest.state.name} fell quiet when ${who.state.name} came in, and spoke of the weather and the price of grain.`, [s.hostId, s.guestId, who.state.id])
        } else {
          s.seen.set(who.state.id, 'slipped')
          const heard = this.note(who, 'overheard', `${who.state.name} came in on ${host.state.name} pressing ${guest.state.name} to join "${host.state.cult.name}", and heard enough of it.`, [s.hostId, s.guestId, who.state.id])
          who.addRecentMemory(heard)
          const rumour = this.deps.createRumour(`${host.state.name} has been taking people aside behind closed doors to talk of a secret faith`, 'natural', who.state.id, heard.id, 0.6, undefined, { kind: 'event', description: `${who.state.name} walked in on it` })
          this.deps.registerAgentCreatedRumour(rumour, who, 'invented')
        }
      }
      if (s.seen.get(who.state.id) === 'cover') stranger = true
    }

    if (stranger) {
      s.coverSince ??= now
      s.covered += dt
      if (s.covered > COVER_LIMIT) return this.end(s, now, `${host.state.name} could not say it with ${guest.state.name} and a stranger in the room, and let it go`)
    } else s.coverSince = null

    // keep the two of them where they are, but only while the talk is going on
    if (now - s.renewedAt >= 25) {
      s.renewedAt = now
      for (const a of [host, guest]) this.deps.startBlock(a, this.hold('idle', null, stranger ? 'making small talk' : `${host.state.name} and ${guest.state.name} in private talk`, 30))
    }
    if (!stranger) s.talked += dt
    const need = host.state.cult.role === 'leader' || host.state.cult.role === 'founder' ? TALK_MINUTES.leader : TALK_MINUTES.member
    if (s.talked < need) return true

    const key = `${host.state.id}>${guest.state.id}`
    const earlier = this.tries.get(key) ?? 0
    this.tries.set(key, earlier + 1)
    const joined = Math.random() < this.cult.confideChance(host, guest, helpers.length, earlier, this.styleOf(host.state.id)?.boost ?? 0)
    this.cult.concludeConfiding(host, guest, helpers, joined)
    this.end(s, now, '')
    return false
  }
}
