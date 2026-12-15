import { Agent } from '@/agent/Agent'
import { ActionType, EmotionalState, RelationshipType, Rumour, RomanceFlags } from '@/types'
import { condemnation, exposureOf, isDrawnTo } from '@/utils/Society'
import { SystemDeps } from './SystemDeps'

// Love in a small town, 1920s: courtships, weddings, secret attachments and the gossip they set off.
// Everything is kept to what a village would say aloud: couples are "walking out" or "keeping company",
// and the rumours are plain and discreet. The judging of a couple (who condemns, who is fond, whose
// spouse burns with jealousy) happens when the gossip is heard, in `judge`.
//
// Who a villager is drawn to is private (`orientation`); what the village comes to know is only what is seen.
// Saved with the villagers (`lover`, `marriedTo`) and the rumours (`romance`), so it needs no state of its own.

const HOUR = 60
const DAY = 1440

export class RomanceSystem {
  private lastHour = -1
  private lastDay = -1

  constructor(private deps: SystemDeps) {}

  private folk(): Agent[] {
    return this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider && !a.state.exiled)
  }

  private byId(id: string | undefined): Agent | undefined {
    return id ? this.deps.getAgents().find((a) => a.state.id === id) : undefined
  }

  private bond(from: Agent, toId: string) {
    let r = from.state.relationships.find((x) => x.agentId === toId)
    if (!r) {
      r = { agentId: toId, type: RelationshipType.NEUTRAL, strength: 30, lastInteraction: this.deps.getAbsoluteMinute() }
      from.state.relationships.push(r)
    }
    return r
  }

  private regard(a: Agent, b: Agent): number {
    const ab = a.state.relationships.find((x) => x.agentId === b.state.id)?.strength ?? 0
    const ba = b.state.relationships.find((x) => x.agentId === a.state.id)?.strength ?? 0
    return Math.min(ab, ba)
  }

  private flagsFor(a: Agent, b: Agent): RomanceFlags {
    const married = (p: Agent, q: Agent) => Boolean(p.state.marriedTo && p.state.marriedTo !== q.state.id)
    return {
      adultery: married(a, b) || married(b, a),
      sameSex: (a.state.gender ?? 'male') === (b.state.gender ?? 'male'),
      crossAncestry: (a.state.ancestry ?? 'yankee') !== (b.state.ancestry ?? 'yankee'),
    }
  }

  // A town has a past: when a new one is made, some are already married (and share a name) and a pair are
  // walking out. Nothing is announced; everyone has long known.
  public seed(minute: number): void {
    const folk = this.folk().sort(() => Math.random() - 0.5)
    const free = (a: Agent) => !a.state.marriedTo && !a.state.lover
    const male = (a: Agent) => (a.state.gender ?? 'male') === 'male'
    const pair = (wanted: (a: Agent, b: Agent) => boolean): [Agent, Agent] | undefined => {
      for (const a of folk) for (const b of folk) if (a !== b && free(a) && free(b) && wanted(a, b)) return [a, b]
      return undefined
    }
    const drawn = (a: Agent, b: Agent) => isDrawnTo(a.state, b.state) && isDrawnTo(b.state, a.state)
    const close = (a: Agent, b: Agent, strength: number) => {
      for (const [p, q] of [[a, b], [b, a]]) {
        const r = this.bond(p, q.state.id)
        r.type = RelationshipType.ROMANTIC
        r.strength = strength
      }
    }
    for (let n = 0; n < Math.max(1, Math.round(folk.length / 5)); n++) {
      // marriages of the time are between a man and a woman; not every one is a love match
      const couple = pair((a, b) => male(a) && !male(b) && drawn(a, b)) ?? pair((a, b) => male(a) && !male(b))
      if (!couple) break
      const [husband, wife] = couple
      husband.state.marriedTo = wife.state.id
      wife.state.marriedTo = husband.state.id
      const surname = husband.state.name.split(' ').slice(1).join(' ')
      const given = wife.state.name.split(' ')[0]
      if (surname && !this.deps.getAgents().some((x) => x.state.name === `${given} ${surname}`)) wife.state.name = `${given} ${surname}`
      close(husband, wife, 75 + Math.floor(Math.random() * 15))
    }
    const courting = pair(drawn)
    if (courting) {
      const [a, b] = courting
      a.state.lover = { partnerId: b.state.id, sinceMinute: minute, secret: false }
      b.state.lover = { partnerId: a.state.id, sinceMinute: minute, secret: false }
      close(a, b, 70)
    }
  }

  /** Called every tick; does its work once an hour, and once a day for weddings and partings. */
  public advance(minute: number): void {
    const hour = Math.floor(minute / HOUR)
    if (hour === this.lastHour) return
    this.lastHour = hour
    const folk = this.folk()
    this.sparks(folk, minute)
    this.discoveries(folk, minute)
    const day = Math.floor(minute / DAY)
    if (day !== this.lastDay) {
      this.lastDay = day
      this.daily(folk, minute)
    }
  }

  // ---- falling in love ------------------------------------------------------------------------------------

  private sparks(folk: Agent[], minute: number): void {
    for (let i = 0; i < folk.length; i++) {
      for (let j = i + 1; j < folk.length; j++) {
        const a = folk[i]
        const b = folk[j]
        if (a.state.lover || b.state.lover) continue
        if (a.state.marriedTo === b.state.id) continue
        if (!isDrawnTo(a.state, b.state) || !isDrawnTo(b.state, a.state)) continue
        const regard = this.regard(a, b)
        if (regard < 55) continue
        let chance = 0.0012 +
          ((a.state.personality.friendliness + b.state.personality.friendliness) / 2) * 0.002 +
          ((regard - 55) / 45) * 0.002
        // a married villager's conscience: the stricter, the less likely to stray
        for (const p of [a, b]) {
          if (p.state.marriedTo) chance *= 1 - 0.6 * (p.state.attitudes?.propriety ?? 0.5)
        }
        if (Math.random() < chance) this.begin(a, b, minute)
      }
    }
  }

  private begin(a: Agent, b: Agent, minute: number): void {
    const flags = this.flagsFor(a, b)
    let secretOdds = flags.adultery ? 0.95 : flags.sameSex ? 0.7 : flags.crossAncestry ? 0.45 : 0.08
    // a pair with nothing to fear from the town need hide less
    const strictness = ((a.state.attitudes?.propriety ?? 0.5) + (b.state.attitudes?.propriety ?? 0.5)) / 2
    if (!flags.adultery && strictness < 0.4) secretOdds *= 0.7
    const secret = Math.random() < secretOdds
    for (const [p, q] of [[a, b], [b, a]] as const) {
      p.state.lover = { partnerId: q.state.id, sinceMinute: minute, secret }
      const r = this.bond(p, q.state.id)
      r.type = RelationshipType.ROMANTIC
      r.strength = Math.max(r.strength, 75)
      r.lastInteraction = minute
    }
    const event = this.deps.eventBus.emit({
      type: 'romance',
      agentId: a.state.id,
      actionType: ActionType.TALK,
      targetId: b.state.id,
      outcome: secret ? 'secret' : 'courting',
      description: secret
        ? `${a.state.name} and ${b.state.name} have grown close, and are keeping it to themselves.`
        : `${a.state.name} and ${b.state.name} have taken to walking out together.`,
      causationIds: [],
      worldStateDelta: { ...flags, secret },
      observers: [a.state.id, b.state.id],
    })
    a.addRecentMemory(event)
    b.addRecentMemory(event)
    // an open courtship is seen by someone the same day
    if (!secret) this.gossip(a, b, flags, this.pickWitness(a, b), `${a.state.name} and ${b.state.name} are said to be walking out together.`, 0.6)
  }

  // ---- being found out --------------------------------------------------------------------------------------

  private discoveries(folk: Agent[], minute: number): void {
    for (const a of folk) {
      const l = a.state.lover
      if (!l?.secret || l.exposed) continue
      const b = this.byId(l.partnerId)
      if (!b || a.state.id > b.state.id) continue // each couple once
      if (Math.random() >= 0.012) continue
      const witness = this.pickWitness(a, b)
      if (!witness) continue
      const flags = this.flagsFor(a, b)
      const spouse = this.byId(a.state.marriedTo) ?? this.byId(b.state.marriedTo)
      const text = flags.adultery
        ? `${(a.state.marriedTo ? a : b).state.name}, who is married to ${spouse?.state.name ?? 'another'}, has been seen keeping close company with ${(a.state.marriedTo ? b : a).state.name} at odd hours.`
        : `${a.state.name} and ${b.state.name} have been seen keeping company in a way that has set tongues going.`
      this.gossip(a, b, flags, witness, text, 0.5)
      for (const p of [a, b]) if (p.state.lover) p.state.lover.exposed = true
    }
  }

  private pickWitness(a: Agent, b: Agent): Agent | undefined {
    const others = this.folk().filter((x) => x !== a && x !== b)
    if (others.length === 0) return undefined
    const weights = others.map((x) => 0.2 + x.state.personality.curiosity)
    let r = Math.random() * weights.reduce((s, w) => s + w, 0)
    for (let i = 0; i < others.length; i++) {
      r -= weights[i]
      if (r <= 0) return others[i]
    }
    return others[0]
  }

  private gossip(a: Agent, b: Agent, flags: RomanceFlags, witness: Agent | undefined, text: string, credibility: number): void {
    if (!witness) return
    const event = this.deps.eventBus.emit({
      type: 'romance_seen',
      agentId: witness.state.id,
      actionType: ActionType.IDLE,
      outcome: 'noticed',
      description: `${witness.state.name} noticed something about ${a.state.name} and ${b.state.name}.`,
      causationIds: [],
      worldStateDelta: { aId: a.state.id, bId: b.state.id, ...flags },
      observers: [witness.state.id],
    })
    witness.addRecentMemory(event)
    const rumour = this.deps.createRumour(text, 'natural', witness.state.id, event.id, credibility, undefined, {
      kind: 'event',
      description: 'Something seen between two villagers',
    })
    rumour.romance = { aId: a.state.id, bId: b.state.id, ...flags }
    this.deps.registerAgentCreatedRumour(rumour, witness, 'invented')
    const belief = rumour.beliefs.find((x) => x.agentId === witness.state.id)
    if (belief) {
      belief.stance = 'believer'
      belief.confidence = 0.85
    }
  }

  // ---- the daily round: weddings, partings, widowhood -----------------------------------------------------

  private daily(folk: Agent[], minute: number): void {
    for (const a of folk) {
      if (a.state.marriedTo && !this.byId(a.state.marriedTo)?.state.alive) a.state.marriedTo = undefined
      const l = a.state.lover
      if (l && !this.byId(l.partnerId)?.state.alive) a.state.lover = undefined
    }
    for (const a of folk) {
      const l = a.state.lover
      if (!l) continue
      const b = this.byId(l.partnerId)
      if (!b || a.state.id > b.state.id) continue
      const flags = this.flagsFor(a, b)
      const aged = minute - l.sinceMinute
      // an open couple, both free, may marry (two of one sex cannot, in this town and time)
      if (!l.secret && !a.state.marriedTo && !b.state.marriedTo && !flags.sameSex && aged >= 3 * DAY) {
        if (Math.random() < (flags.crossAncestry ? 0.06 : 0.1)) {
          this.marry(a, b, minute)
          continue
        }
      }
      // not every attachment lasts
      if (aged >= DAY && Math.random() < 0.03) this.part(a, b, minute)
    }
  }

  private marry(a: Agent, b: Agent, minute: number): void {
    a.state.marriedTo = b.state.id
    b.state.marriedTo = a.state.id
    a.state.lover = undefined
    b.state.lover = undefined
    for (const [p, q] of [[a, b], [b, a]] as const) {
      const r = this.bond(p, q.state.id)
      r.strength = Math.min(100, r.strength + 10)
      r.lastInteraction = minute
      p.state.emotionalState = EmotionalState.HAPPY
    }
    const event = this.deps.eventBus.emit({
      type: 'wedding',
      agentId: a.state.id,
      actionType: ActionType.TALK,
      targetId: b.state.id,
      outcome: 'married',
      description: `${a.state.name} and ${b.state.name} were married.`,
      causationIds: [],
      worldStateDelta: { aId: a.state.id, bId: b.state.id },
      observers: this.folk().map((x) => x.state.id),
    })
    a.addRecentMemory(event)
    b.addRecentMemory(event)
  }

  private part(a: Agent, b: Agent, minute: number): void {
    a.state.lover = undefined
    b.state.lover = undefined
    for (const [p, q] of [[a, b], [b, a]] as const) {
      const r = this.bond(p, q.state.id)
      r.type = RelationshipType.FRIEND
      r.strength = Math.max(20, r.strength - 20)
      r.lastInteraction = minute
    }
    const event = this.deps.eventBus.emit({
      type: 'romance_ended',
      agentId: a.state.id,
      actionType: ActionType.IDLE,
      targetId: b.state.id,
      outcome: 'parted',
      description: `${a.state.name} and ${b.state.name} have parted.`,
      causationIds: [],
      worldStateDelta: {},
      observers: [a.state.id, b.state.id],
    })
    a.addRecentMemory(event)
    b.addRecentMemory(event)
  }

  // ---- hearing the gossip -----------------------------------------------------------------------------------

  /**
   * A villager has just heard talk about a couple. Their own morals decide how they take it: the strict
   * condemn and think the worst, the fond think the best, a wronged husband or wife burns, and the pair's
   * standing and the hearer's feeling for them move accordingly. Runs before the hearer's reaction is
   * decided, so the note it leaves on the belief reaches their next decision.
   */
  public judge(rumour: Rumour, hearer: Agent, belief: Rumour['beliefs'][number]): void {
    const r = rumour.romance
    if (!r || belief.extreme || belief.seeded) return
    if (hearer.state.id === r.aId || hearer.state.id === r.bId) return
    const a = this.byId(r.aId)
    const b = this.byId(r.bId)
    if (!a || !b) return
    const exposure = Math.max(exposureOf(a.state.ancestry, this.folk().map((f) => f.state)), exposureOf(b.state.ancestry, this.folk().map((f) => f.state)))
    const judged = condemnation(hearer.state, r, exposure)
    const reasons = judged.reasons
    const fond = [a, b].some((p) => (hearer.state.relationships.find((x) => x.agentId === p.state.id)?.strength ?? 0) >= 60)
    // affection softens judgment: a friend of the pair is slower to condemn them
    const level = fond ? judged.level * 0.65 : judged.level
    const notes: string[] = []
    let confidence = belief.confidence ?? rumour.credibility
    const scandalous = r.adultery || r.sameSex || r.crossAncestry

    const wronged = r.adultery && [a, b].find((p) => p.state.marriedTo === hearer.state.id)
    if (wronged) {
      const other = wronged === a ? b : a
      confidence = Math.max(confidence, 0.8)
      const toSpouse = this.bond(hearer, wronged.state.id)
      toSpouse.strength = Math.max(0, toSpouse.strength - 30)
      if (toSpouse.strength < 30) toSpouse.type = RelationshipType.ENEMY
      const toOther = this.bond(hearer, other.state.id)
      toOther.strength = Math.max(0, toOther.strength - 40)
      toOther.type = RelationshipType.ENEMY
      hearer.state.emotionalState = EmotionalState.ANGRY
      notes.push(`it names your own ${wronged.state.gender === 'female' ? 'wife' : 'husband'}, ${wronged.state.name}, and jealousy burns in you`)
    } else {
      if (level > 0.45) {
        confidence += 0.12 * level
        notes.push(...reasons)
        if (fond) notes.push('though you are fond of one of them')
        for (const p of [a, b]) {
          p.state.reputation = Math.max(0, p.state.reputation - level * 1.5)
          const rel = this.bond(hearer, p.state.id)
          rel.strength = Math.max(0, rel.strength - level * 6)
        }
      } else if (fond && scandalous) {
        confidence -= 0.15
        notes.push('you are fond of one of them and would rather think the best')
        for (const p of [a, b]) this.bond(hearer, p.state.id).strength += 2
      } else if (level < 0.2 && scandalous) {
        notes.push('you see no great harm in it')
      }
    }
    belief.confidence = Math.max(0, Math.min(1, confidence))
    if (notes.length) belief.biasNote = [belief.biasNote, notes.join('; ')].filter(Boolean).join('; ')
  }
}
