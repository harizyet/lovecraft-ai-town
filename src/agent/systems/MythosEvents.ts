import { sanityLog } from '@/monitor/sanityLog'
import { Agent } from '@/agent/Agent'
import { ActionType, ALL_JOBS, BuildingType, RelationshipType, TileType, WeatherCondition } from '@/types'
import type { NarrativeEvent } from './NarrativeSystem'
import type { RumourSystem } from './RumourSystem'
import { SystemDeps } from './SystemDeps'

// The Mythos events: world events with an older, stranger source. Each is borrowed from a figure of
// the Mythos and built from systems the village already has, so they arrive on their own, drive the
// story in a particular direction, and need no hand from the player.
//
//   shared_dreams  (Cthulhu)        every sleeper dreams the same dream; mass conversion if unanswered
//   the_stranger   (Nyarlathotep)   a charming visitor sows distrust until the village comes apart
//   the_gate       (Yog-Sothoth)    space and time slip: villagers are found elsewhere, hours are lost
//   the_colour     (Colour)         something fallen on a farm: a spreading, sickening decay
//   wrong_mind     (Yith)           a villager's mind is swapped for a few days, then returned
//   tide_pact      (Dagon)          abundance from the sea, and the slow change that is its price

export type MythosKind = 'shared_dreams' | 'the_stranger' | 'the_gate' | 'the_colour' | 'wrong_mind' | 'tide_pact'
export const MYTHOS_KINDS: readonly MythosKind[] = ['shared_dreams', 'the_stranger', 'the_gate', 'the_colour', 'wrong_mind', 'tide_pact']
export const isMythos = (kind: string): kind is MythosKind => (MYTHOS_KINDS as readonly string[]).includes(kind)

// How the village's answer actually turns out. The cosmos does not negotiate: whatever the assembly
// votes, the real outcome is rolled apart from it, and the village only learns it some hours later.
//   helps       the measure works (for the few events where anything can)
//   futile      the measure changes nothing
//   backfire    the measure makes it worse
//   twist       something stranger than either happens instead
//   unanswered  nobody answered at all (the vote was refused, or the village never met)
export type Fate = 'helps' | 'futile' | 'backfire' | 'twist' | 'unanswered'

// noVote: the chance that the assembly is never even asked (nobody knows what to put to a vote).
// The rest: the odds of each fate when the village does vote to act.
const FATES: Record<MythosKind, { noVote: number; helps: number; futile: number; backfire: number; twist: number }> = {
  shared_dreams: { noVote: 0.3, helps: 0.2, futile: 0.4, backfire: 0.4, twist: 0 },
  the_stranger: { noVote: 0.1, helps: 0.2, futile: 0.35, backfire: 0.25, twist: 0.2 },
  the_gate: { noVote: 1, helps: 0.1, futile: 0.5, backfire: 0.4, twist: 0 },
  the_colour: { noVote: 0.25, helps: 0.15, futile: 0.4, backfire: 0.45, twist: 0 },
  wrong_mind: { noVote: 0.15, helps: 0.25, futile: 0.25, backfire: 0, twist: 0.5 },
  tide_pact: { noVote: 0, helps: 0, futile: 0, backfire: 0, twist: 0 }, // accepting or refusing, the sea takes its due
}

export interface MythosData {
  site?: { x: number; y: number }
  startedMinute?: number
  expelled?: boolean // the_stranger: driven out
  vigil?: boolean // shared_dreams: the village kept watch together
  victimId?: string // wrong_mind
  victimIds?: string[] // wrong_mind: everyone the mind has worn so far
  louder?: boolean // shared_dreams: the vigil made the dreaming worse
  widened?: boolean // the_gate: the fence only made the opening wider
  boost?: number // the_colour: extra reach from the ash of the burning
  imposeAtMinute?: number // tide_pact: when the sea takes its tithe after being refused
  warpedAt?: Record<string, number> // the_gate: agent id -> minute last moved
}

export interface MythosHost {
  setVoteBias(camp: 'gentry' | 'commons', stance: 'support' | 'oppose', untilDay: number): void
  worsen(victim: Agent, other: Agent, amount: number): void
  signPact(day: number): void
}

const DREAM_TEXT = 'a drowned city of green stone beneath a black sea, something vast turning in its sleep, and a voice that said: come home.'
const SLEEPER = 'the Sleeper beneath the sea'
const STRANGER_RUMOURS = [
  '{v} was seen walking by night with the tall stranger in the black coat.',
  '{v} has been taking the stranger\'s money, and nobody knows for what.',
  '{v} told the stranger something about the village that should never have been told.',
]
const FIRST_NAMES_FOR_STRANGER = ['the Stranger in the black coat']

export class MythosEvents {
  constructor(private deps: SystemDeps, private rumours: RumourSystem, private host: MythosHost) {}

  // ---- helpers --------------------------------------------------------------------------

  private living(): Agent[] {
    return this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon)
  }

  private pick<T>(items: T[]): T | undefined {
    return items.length ? items[Math.floor(Math.random() * items.length)] : undefined
  }

  private emit(outcome: string, description: string, observers: Agent[] = this.living()) {
    const logged = this.deps.eventBus.emit({
      type: 'world_event',
      agentId: 'world',
      actionType: ActionType.IDLE,
      outcome,
      description,
      causationIds: [],
      worldStateDelta: {},
      observers: observers.map((a) => a.state.id),
    })
    for (const a of observers) a.addRecentMemory(logged)
    return logged
  }

  private randomOpenTile(awayFrom?: { x: number; y: number; min: number }): { x: number; y: number } | null {
    const w = this.deps.world
    for (let i = 0; i < 300; i++) {
      const x = 2 + Math.floor(Math.random() * (w.width - 4))
      const y = 2 + Math.floor(Math.random() * (w.height - 4))
      if (!w.isWalkable(x, y) || w.getBuildingAt(x, y)) continue
      if (awayFrom && Math.hypot(x - awayFrom.x, y - awayFrom.y) < awayFrom.min) continue
      return { x, y }
    }
    return null
  }

  private hoursSince(e: NarrativeEvent): number {
    return Math.max(0, (this.deps.getAbsoluteMinute() - (e.data?.startedMinute ?? this.deps.getAbsoluteMinute())) / 60)
  }

  // How strongly an event is being resisted: 1 = unanswered, lower once the village has answered it.
  private pressure(e: NarrativeEvent): number {
    if (e.status === 'voting') return 0.7
    if (e.fate === 'helps') return 0.25
    if (e.fate === 'backfire') return 1.4
    return 1 // futile, unanswered or twisted: the measure made no difference
  }

  public rollNoVote(kind: MythosKind): boolean {
    return Math.random() < FATES[kind].noVote
  }

  private rollFate(kind: MythosKind): Fate {
    const f = FATES[kind]
    let r = Math.random()
    for (const fate of ['helps', 'futile', 'backfire', 'twist'] as const) {
      r -= f[fate]
      if (r < 0) return fate
    }
    return 'futile'
  }

  private camp(a: Agent): 'gentry' | 'commons' | undefined {
    const id = a.state.politicalCamp?.id
    return id === 'gentry' || id === 'commons' ? id : undefined
  }

  // ---- lifecycle ------------------------------------------------------------------------

  public begin(e: NarrativeEvent): void {
    e.data = { ...e.data, startedMinute: this.deps.getAbsoluteMinute() }
    switch (e.kind) {
      case 'shared_dreams': this.plantDreams(e); break
      case 'the_stranger':
        this.emit('stranger_arrives', `${FIRST_NAMES_FOR_STRANGER[0][0].toUpperCase()}${FIRST_NAMES_FOR_STRANGER[0].slice(1)} has come to the village, soft-spoken and generous, and asks after everyone's troubles.`)
        break
      case 'the_gate': {
        const site = this.randomOpenTile()
        if (site) {
          e.data.site = site
          this.deps.setCorruptionAnomaly(e.id, site.x, site.y, 3, 0.4, 'the Gate')
        }
        break
      }
      case 'the_colour': {
        const farm = Array.from(this.deps.world.buildings.values()).find((b) => b.type === BuildingType.FARM)
        const site = farm
          ? { x: Math.round(farm.position.x + farm.size.x / 2), y: Math.round(farm.position.y + farm.size.y / 2) }
          : this.randomOpenTile()
        if (site) {
          e.data.site = site
          this.deps.setCorruptionAnomaly(e.id, site.x, site.y, 2, 0.9, 'the Colour')
          this.emit('colour_falls', 'Something fell from the sky in the night and lies in the field, giving off a light that has no name.')
        }
        break
      }
      case 'wrong_mind': this.displace(e); break
      case 'tide_pact': break // the pact itself is made (or refused) by the vote
    }
  }

  // The assembly has voted (or never met). What it decided is `passed`; what actually happens is the fate.
  public resolve(e: NarrativeEvent, passed: boolean): Fate {
    const day = this.deps.getCurrentDay()
    const now = this.deps.getAbsoluteMinute()
    const fate: Fate = e.kind === 'tide_pact'
      ? (passed ? 'helps' : 'twist')
      : passed ? this.rollFate(e.kind as MythosKind) : 'unanswered'
    e.fate = fate
    // the village believes its answer worked until it finds out otherwise
    e.revealAtMinute = now + (3 + Math.random() * 5) * 60
    switch (e.kind) {
      case 'shared_dreams':
        e.data = { ...e.data, vigil: fate === 'helps', louder: fate === 'backfire' || fate === 'twist' }
        break
      case 'the_stranger':
        e.data = { ...e.data, expelled: fate === 'helps' }
        if (fate === 'helps') {
          e.endsDay = Math.min(e.endsDay, day + 1)
          this.emit('stranger_expelled', 'The village turned the stranger out. Some say he laughed as he went, and that his footprints stopped at the edge of the road.')
        } else if (passed) {
          // he agrees, with a smile, and the village goes to bed believing it is done
          this.emit('stranger_expelled', 'The village turned the stranger out. He bowed, thanked them for their hospitality, and was seen walking off down the road.')
        }
        break
      case 'wrong_mind': {
        const victim = this.deps.getAgents().find((a) => a.state.id === e.data?.victimId)
        if (!victim) break
        if (fate === 'helps') {
          e.endsDay = Math.min(e.endsDay, day + 2)
          victim.state.health = Math.min(100, victim.state.health + 15)
          this.emit('wrong_mind_watched', `${victim.state.name} is being watched over and cared for, and speaks to no-one of what they remember.`)
        } else if (passed) {
          this.emit('wrong_mind_watched', `${victim.state.name} is being watched over and cared for, and speaks to no-one of what they remember.`)
        } else {
          this.sowWrongMindRumour(victim)
        }
        break
      }
      case 'tide_pact':
        if (passed) {
          this.host.signPact(day)
          this.transformOne(true)
        } else {
          // refusing changes nothing but the plenty: the sea does not take no
          e.data = { ...e.data, imposeAtMinute: now + 36 * 60 }
        }
        break
      default: break
    }
    return fate
  }

  private sowWrongMindRumour(victim: Agent): void {
    const text = `${victim.state.name} is not ${victim.state.name} any longer: something else is wearing their face.`
    const rumour = this.rumours.createRumour(text, 'invented', undefined, undefined, 0.65)
    for (const hearer of this.living().filter((a) => a !== victim).sort(() => Math.random() - 0.5).slice(0, 3)) {
      this.rumours.deliverRumour(rumour, hearer, 'world', [])
    }
    victim.state.reputation = Math.max(0, victim.state.reputation - 10)
  }

  // Some hours after the vote the village finds out what its answer was worth.
  private reveal(e: NarrativeEvent): void {
    e.revealed = true
    const fate = e.fate
    switch (e.kind) {
      case 'shared_dreams':
        if (fate === 'futile') this.emit('answer_futile', 'The vigil was kept, the whole village asleep in the church side by side, and every one of them dreamed it again.')
        else if (e.data?.louder) {
          this.emit('answer_backfired', 'Together in one room, the dreamers dreamed louder. Several woke screaming the same word, and none will say what it was.')
          for (const a of this.living()) if (!a.state.permanentInsanity) sanityLog.set(a.state, Math.max(25, a.state.sanity - 6), 'world', 'The shared dream grew louder in the church')
        }
        break
      case 'the_stranger': {
        const target = this.living().reduce<Agent | undefined>((best, a) => (!best || a.state.reputation > best.state.reputation ? a : best), undefined)
        if (fate === 'futile') {
          this.emit('answer_futile', 'The stranger was shown the road and watched to the hill. He was at the inn this morning, shaving, as though he had never left.')
        } else if (fate === 'backfire' && target) {
          this.emit('answer_backfired', `The stranger has not forgotten who spoke against him. ${target.state.name} has had cause to regret it already.`)
          target.state.reputation = Math.max(0, target.state.reputation - 20)
          const folk = this.living().filter((a) => a !== target)
          for (const a of folk) this.host.worsen(a, target, 12)
          const rumour = this.rumours.createRumour(`${target.state.name} has been seen doing things at night that nobody will describe.`, 'invented', undefined, undefined, 0.6)
          for (const hearer of folk.sort(() => Math.random() - 0.5).slice(0, 3)) this.rumours.deliverRumour(rumour, hearer, 'world', [])
        } else if (fate === 'twist' && target) {
          // he is gone, and a villager has his smile and his voice
          this.emit('answer_twisted', `The stranger is gone for good, the village says. But ${target.state.name} has begun to speak in his soft voice, and to know what you most want to hear.`)
          target.state.personality.aggression = Math.min(1, target.state.personality.aggression + 0.4)
          target.state.personality.friendliness = Math.max(0, target.state.personality.friendliness - 0.4)
          for (const r of target.state.relationships) r.strength = Math.max(0, r.strength - 20)
          e.data = { ...e.data, expelled: false }
        }
        break
      }
      case 'the_gate':
        if (fate === 'futile') this.emit('answer_futile', 'The place was fenced and marked, and the next morning another villager was found miles from where they had been.')
        else if (fate === 'backfire') {
          this.emit('answer_backfired', 'The fence was the threshold the place had waited for. The open ground has doubled, and the posts lean inwards.')
          e.data = { ...e.data, widened: true }
          const site = e.data?.site
          if (site) this.deps.setCorruptionAnomaly(e.id, site.x, site.y, 6, 0.7, 'the Gate')
        }
        break
      case 'the_colour':
        if (fate === 'futile') this.emit('answer_futile', 'The harvest was burned and the farm fenced, and the flames burned the wrong colour. The ground is just as it was.')
        else if (fate === 'backfire') {
          this.emit('answer_backfired', 'The ash lifted on the wind and settled on the neighbouring fields, and wherever it fell the grass has turned the colour of the stone.')
          e.data = { ...e.data, boost: 3 }
        }
        break
      case 'wrong_mind': {
        if (fate === 'twist') {
          // the mind has moved on to one of those who were watching it
          const victim = this.deps.getAgents().find((a) => a.state.id === e.data?.victimId)
          if (victim) {
            const watchers = this.living().filter((a) => a !== victim && !a.state.displaced && !a.state.cult && !a.state.permanentInsanity && Math.hypot(a.state.position.x - victim.state.position.x, a.state.position.y - victim.state.position.y) < 14)
            const next = this.pick(watchers) ?? this.pick(this.living().filter((a) => a !== victim && !a.state.displaced && !a.state.permanentInsanity))
            this.restore(victim)
            if (next) {
              this.displaceAgent(e, next)
              this.emit('answer_twisted', `${victim.state.name} woke themselves again, weeping, and could not say where they had been. By evening ${next.state.name}, who had sat by their bed all night, did not know their own name.`)
            }
          }
        } else if (fate === 'futile') {
          this.emit('answer_futile', 'They kept the afflicted at the clinic and watched them day and night. It made no difference; they are as far away as ever.')
        }
        break
      }
      default: break
    }
  }

  public hourly(e: NarrativeEvent, hour: number): void {
    const now = this.deps.getAbsoluteMinute()
    if (e.fate && !e.revealed && e.fate !== 'helps' && e.fate !== 'unanswered' && e.revealAtMinute !== undefined && now >= e.revealAtMinute) this.reveal(e)
    const p = this.pressure(e) * (e.data?.widened ? 1.8 : 1)
    switch (e.kind) {
      case 'shared_dreams':
        if (hour === 2) this.plantDreams(e) // the dream comes again every night
        break
      case 'the_stranger':
        if (hour >= 9 && hour <= 21 && Math.random() < 0.4 * p) this.strangerActs()
        break
      case 'the_gate':
        if (Math.random() < 0.5 * p) this.displaceSomeone(e)
        if (Math.random() < 0.12 * p) {
          const weather = this.pick<WeatherCondition>(['clear', 'cloudy', 'rain', 'storm'])
          if (weather) this.deps.simManager.setWeatherByDivineIntervention(weather)
        }
        break
      case 'the_colour':
        this.spreadColour(e)
        break
      case 'tide_pact':
        if (e.data?.imposeAtMinute !== undefined && now >= e.data.imposeAtMinute) {
          e.data.imposeAtMinute = undefined
          this.host.signPact(this.deps.getCurrentDay())
          const logged = this.emit('tide_imposed', 'The village refused, and it made no difference. At dawn the nets were full of drowned things, and the first villager walked into the surf and came back changed. The sea does not take no.')
          this.transformOne(true)
          this.deps.story.queueStoryMoment('world_event', 'The Sea Takes No', 'The village voted to refuse the sea\'s bargain. The sea took its price regardless, and none of the abundance it had offered came with it.', 'narrative', logged.id)
        }
        break
      default: break
    }
  }

  public end(e: NarrativeEvent): void {
    switch (e.kind) {
      case 'shared_dreams':
        if (e.data?.vigil) {
          for (const a of this.living()) if (!a.state.permanentInsanity) sanityLog.set(a.state, Math.min(100, a.state.sanity + 8), 'world', 'The dreaming stopped and they slept')
          this.emit('dream_ends', 'The dreaming stops. The village slept, for once, until morning.')
        } else this.convertDreamers(e.data?.louder ? 0.6 : 0.4)
        break
      case 'the_stranger':
        if (!e.data?.expelled) this.collapse()
        else for (const a of this.living()) a.state.needs.social = Math.min(100, a.state.needs.social + 10)
        break
      case 'the_gate':
      case 'the_colour':
        this.deps.clearCorruptionAnomaly(e.id)
        break
      case 'wrong_mind':
        for (const id of e.data?.victimIds ?? [e.data?.victimId]) {
          const victim = this.deps.getAgents().find((a) => a.state.id === id)
          if (victim) this.restore(victim)
        }
        break
      default: break
    }
  }

  // ---- Cthulhu: the same dream ----------------------------------------------------------

  private plantDreams(e: NarrativeEvent): void {
    let count = 0
    for (const a of this.living()) {
      if (a.state.cult || a.state.permanentInsanity) continue
      const haunted = a.state.sanity < 65 || e.outcome === 'rejected'
      a.state.dream = { plantedBy: 'spontaneous', deityName: SLEEPER, biasText: DREAM_TEXT, isNightmare: haunted, plantedAtMinute: this.deps.getAbsoluteMinute() }
      sanityLog.set(a.state, Math.max(25, a.state.sanity - 3), 'nightmare', 'The same dream as their neighbours')
      a.state.lastReasoning = `I dreamed of ${DREAM_TEXT} I woke knowing the others had dreamed it too.`
      count++
    }
    if (count) this.emit('shared_dream', `The whole village dreamed the same dream last night: ${DREAM_TEXT}`)
  }

  private convertDreamers(share = 0.4): void {
    const eligible = this.living().filter((a) =>
      !a.state.cult && a.state.beliefSystem.religiousStance !== 'atheist' && !a.state.permanentInsanity && a.state.sanity < 75)
    if (!eligible.length) return
    const converts = eligible.sort((a, b) => a.state.sanity - b.state.sanity).slice(0, Math.max(1, Math.ceil(eligible.length * share)))
    let cult = this.deps.getAgents().find((a) => a.state.alive && a.state.cult && !a.state.cult.id.startsWith('cult_christian_') && (a.state.cult.role === 'leader' || a.state.cult.role === 'founder'))?.state.cult
    const now = this.deps.getAbsoluteMinute()
    converts.forEach((a, i) => {
      if (!cult) {
        cult = { id: `cult_dream_${Math.round(now)}`, name: 'The Congregation of the Sleeper', role: 'leader', joinedAtMinute: now, joinMethod: 'devotion' }
        a.state.cult = { ...cult }
      } else {
        a.state.cult = { id: cult.id, name: cult.name, role: i === 0 && cult.role === 'leader' && cult.id.startsWith('cult_dream_') ? 'leader' : 'member', joinedAtMinute: now, joinMethod: 'devotion' }
      }
      a.state.beliefSystem.religiousStance = 'believer'
      a.state.beliefSystem.faith = Math.max(60, a.state.beliefSystem.faith)
    })
    const names = converts.map((a) => a.state.name).join(', ')
    const logged = this.emit('mass_conversion', `Unanswered, the dream did its work: ${names} have woken as believers, and speak of the Sleeper as one speaks of a master.`)
    this.deps.story.queueStoryMoment('world_event', 'The Dreamers Wake', `The whole village dreamed the same dream, and the village did nothing. ${names} woke changed, devoted to what they saw.`, 'narrative', logged.id)
  }

  // ---- Nyarlathotep: the stranger -------------------------------------------------------

  private strangerActs(): void {
    const folk = this.living().filter((a) => !a.state.permanentInsanity)
    if (folk.length < 3) return
    const roll = Math.random()
    if (roll < 0.4) {
      // a whisper: a rumour about one villager, told to two others
      const victim = this.pick(folk)!
      const text = this.pick(STRANGER_RUMOURS)!.replace('{v}', victim.state.name)
      const rumour = this.rumours.createRumour(text, 'invented', undefined, undefined, 0.55)
      for (const hearer of folk.filter((a) => a !== victim).sort(() => Math.random() - 0.5).slice(0, 2)) {
        this.rumours.deliverRumour(rumour, hearer, 'world', [])
      }
      victim.state.reputation = Math.max(0, victim.state.reputation - 4)
      this.emit('stranger_whispers', `The stranger had a quiet word with a few villagers: "${text}"`)
    } else if (roll < 0.7) {
      // a quarrel between two villagers who cannot say how it started
      const a = this.pick(folk)!
      const b = this.pick(folk.filter((x) => x !== a))!
      this.host.worsen(a, b, 14)
      this.host.worsen(b, a, 14)
      this.emit('stranger_quarrel', `${a.state.name} and ${b.state.name} quarrelled bitterly. Neither can say, afterwards, what it was about, only that the stranger had been kind to them both that morning.`, [a, b])
    } else {
      // a bloc: one camp is persuaded to oppose whatever the other wants
      const camp: 'gentry' | 'commons' = Math.random() < 0.5 ? 'gentry' : 'commons'
      this.host.setVoteBias(camp, 'oppose', this.deps.getCurrentDay() + 2)
      this.emit('stranger_bloc', `The stranger has been sitting with ${camp === 'gentry' ? 'the Gentry' : 'the Commons'} and listening, and they now speak with one voice against the other side.`)
    }
  }

  private collapse(): void {
    const folk = this.living()
    for (const a of folk) {
      const mine = this.camp(a)
      for (const r of a.state.relationships) {
        const other = folk.find((x) => x.state.id === r.agentId)
        if (other && mine && this.camp(other) && this.camp(other) !== mine) {
          r.strength = Math.max(0, r.strength - 12)
          if (r.strength < 30) r.type = RelationshipType.ENEMY
        }
      }
      a.state.needs.social = Math.max(0, a.state.needs.social - 20)
    }
    const respected = folk.reduce<Agent | undefined>((best, a) => (!best || a.state.reputation > best.state.reputation ? a : best), undefined)
    if (respected) respected.state.reputation = Math.max(0, respected.state.reputation - 10)
    const logged = this.emit('stranger_collapse', 'The stranger is gone. In his wake the Gentry and the Commons will no longer share a table, and nobody can remember who said what first.')
    this.deps.story.queueStoryMoment('world_event', 'What the Stranger Left', 'A charming visitor sowed rumours and quarrels in the village and left it divided: old friendships between the camps lie broken and the most respected villager has lost standing.', 'narrative', logged.id)
  }

  // ---- Yog-Sothoth: the gate ------------------------------------------------------------

  private displaceSomeone(e: NarrativeEvent): void {
    const now = this.deps.getAbsoluteMinute()
    const warped = (e.data!.warpedAt ??= {})
    const candidates = this.living().filter((a) => !a.state.demon && now - (warped[a.state.id] ?? -9999) > 180)
    const a = this.pick(candidates)
    if (!a) return
    const dest = this.randomOpenTile({ x: a.state.position.x, y: a.state.position.y, min: 10 })
    if (!dest) return
    warped[a.state.id] = now
    a.state.position.x = dest.x
    a.state.position.y = dest.y
    a.state.path = []
    a.state.pathIndex = 0
    a.state.warpCount = (a.state.warpCount ?? 0) + 1
    a.state.needs.hunger = Math.min(100, a.state.needs.hunger + 12)
    a.state.needs.energy = Math.max(0, a.state.needs.energy - 12)
    sanityLog.set(a.state, Math.max(25, a.state.sanity - 3), 'world', 'Found themselves somewhere they had not walked to')
    this.emit('gate_displacement', `${a.state.name} was somewhere else a moment ago. Now they are standing in a place they did not walk to, hours older, with no memory of the road.`, [a])
  }

  // ---- the Colour out of space ----------------------------------------------------------

  private spreadColour(e: NarrativeEvent): void {
    const site = e.data?.site
    if (!site) return
    const hours = this.hoursSince(e)
    const rate = e.fate === 'helps' ? 0.5 : e.fate === 'backfire' ? 1.8 : e.fate === 'unanswered' ? 1.5 : 1
    const radius = Math.min(11, 2 + hours * 0.4 * rate + (e.data?.boost ?? 0))
    this.deps.setCorruptionAnomaly(e.id, site.x, site.y, radius, 0.9, 'the Colour')
    for (const a of this.living()) {
      if (Math.hypot(a.state.position.x - site.x, a.state.position.y - site.y) > radius + 1) continue
      a.state.health = Math.max(1, a.state.health - 3)
      sanityLog.set(a.state, Math.max(25, a.state.sanity - 2), 'world', 'Lingered near the colour from the sky')
      a.state.needs.energy = Math.max(0, a.state.needs.energy - 4)
    }
  }

  // ---- Yith: the wrong mind -------------------------------------------------------------

  private displace(e: NarrativeEvent): void {
    const pool = this.living().filter((a) => !a.state.cult && !a.state.permanentInsanity && !a.state.displaced && a.state.currentJob !== 'Prophet')
    const victim = this.pick(pool)
    if (!victim) return
    this.displaceAgent(e, victim)
  }

  // Put another mind in this villager's place (also used when the mind jumps to someone new).
  private displaceAgent(e: NarrativeEvent, victim: Agent): void {
    const s = victim.state
    s.displaced = {
      sinceMinute: this.deps.getAbsoluteMinute(),
      untilDay: e.endsDay,
      originalJob: s.currentJob,
      originalPersonality: { curiosity: s.personality.curiosity, caution: s.personality.caution, friendliness: s.personality.friendliness },
      originalRelationships: s.relationships.map((r) => ({ ...r })),
    }
    e.data = { ...e.data, victimId: e.data?.victimId ?? s.id, victimIds: [...(e.data?.victimIds ?? []), s.id] }
    // a different life, and nobody is remembered
    s.memory.recent = []
    for (const r of s.relationships) { r.strength = 8; r.type = RelationshipType.NEUTRAL }
    const others = ALL_JOBS.filter((j) => j !== s.currentJob && j !== 'Priest')
    s.currentJob = this.pick([...others]) ?? s.currentJob
    s.personality.curiosity = Math.min(1, s.personality.curiosity + 0.4)
    s.personality.caution = Math.max(0, s.personality.caution - 0.3)
    s.personality.friendliness = Math.max(0, s.personality.friendliness - 0.2)
    const logged = this.emit('wrong_mind', `${s.name} woke a stranger to themselves. They do not know the faces of their neighbours, they hold a pen like a tool they have never seen, and they ask which year this is.`, [victim])
    // the neighbours notice something is wrong
    const rumour = this.rumours.createRumour(`${s.name} has not been themselves since the night before last: they speak oddly and do not know their own friends.`, 'invented', undefined, logged.id, 0.5)
    for (const hearer of this.living().filter((a) => a !== victim).sort(() => Math.random() - 0.5).slice(0, 2)) {
      this.rumours.deliverRumour(rumour, hearer, 'world', [logged.id])
    }
  }

  public restore(victim: Agent): void {
    const d = victim.state.displaced
    if (!d) return
    const s = victim.state
    s.currentJob = d.originalJob
    s.personality.curiosity = d.originalPersonality.curiosity
    s.personality.caution = d.originalPersonality.caution
    s.personality.friendliness = d.originalPersonality.friendliness
    s.relationships = d.originalRelationships
    s.displaced = undefined
    sanityLog.set(s, Math.max(25, s.sanity - 5), 'world', 'Came back to themselves with time missing')
    s.memory.recent = []
    const logged = this.emit('wrong_mind_ends', `${s.name} is themselves again, and remembers nothing of the days between, only a dream of vast halls and endless books.`, [victim])
    this.deps.story.queueStoryMoment('world_event', 'The Mind Returned', `${s.name} spent days as someone else entirely, then woke as themselves with the days gone from them, only a dream of vast halls full of books.`, s.id, logged.id)
  }

  // Called daily: anyone still displaced after their time (for instance across a reload) is given back.
  public releaseOverdue(day: number): void {
    for (const a of this.living()) if (a.state.displaced && day >= a.state.displaced.untilDay) this.restore(a)
  }

  // ---- Dagon: the tide's bargain --------------------------------------------------------

  /** Make one more villager change. Returns false if there is nobody left to change. */
  public transformOne(first = false): boolean {
    const pool = this.living().filter((a) => !a.state.transformation && !a.state.permanentInsanity)
    // the faithless and the fisher-folk go first; the devout hold out longest
    const victim = pool.sort((a, b) => a.state.beliefSystem.faith - b.state.beliefSystem.faith + (Math.random() - 0.5) * 30)[0]
    if (!victim) return false
    const now = this.deps.getAbsoluteMinute()
    victim.state.transformation = { stage: 1, sinceMinute: now, stageSinceMinute: now }
    const logged = this.emit('tide_change', `${victim.state.name} has begun to change: their skin is cold and damp, their eyes have a wide, unblinking look, and they stand too long at the water's edge.`, [victim])
    if (first) this.deps.story.queueStoryMoment('world_event', 'The Price of the Tide', `The village signed the sea's bargain and the nets have never been so full. ${victim.state.name} is the first to be changed by it.`, victim.state.id, logged.id)
    return true
  }

  /** Hourly progress of everyone the tide has touched. */
  public progressTransformations(hour: number): void {
    const now = this.deps.getAbsoluteMinute()
    for (const a of this.living()) {
      const t = a.state.transformation
      if (!t) continue
      const hoursInStage = (now - t.stageSinceMinute) / 60
      if (t.stage === 1 && hoursInStage >= 20) {
        t.stage = 2
        t.stageSinceMinute = now
        const logged = this.emit('tide_change', `${a.state.name} has grown gills of a sort at the throat, and the neighbours have stopped meeting their eyes.`, [a])
        const rumour = this.rumours.createRumour(`${a.state.name} has taken on a strange, fishlike look and is drawn to the water.`, 'invented', undefined, logged.id, 0.6)
        for (const hearer of this.living().filter((x) => x !== a).sort(() => Math.random() - 0.5).slice(0, 2)) this.rumours.deliverRumour(rumour, hearer, 'world', [logged.id])
      } else if (t.stage === 2 && hoursInStage >= 40) {
        t.stage = 3
        t.stageSinceMinute = now
        this.emit('tide_change', `${a.state.name} is no longer quite a person. They walk with a rolling gait and hum a tune from no human song.`, [a])
      }
      // in the dead of night the changed are drawn down to the water
      if (t.stage >= 2 && hour >= 0 && hour < 5 && Math.random() < 0.15) {
        const shore = this.nearestShore(a.state.position.x, a.state.position.y)
        if (shore) a.moveTo(shore.x, shore.y)
      }
    }
  }

  private nearestShore(x: number, y: number): { x: number; y: number } | null {
    const w = this.deps.world
    let best: { x: number; y: number } | null = null
    let bestD = Infinity
    for (let ty = 0; ty < w.height; ty++) {
      for (let tx = 0; tx < w.width; tx++) {
        if (w.getTile(tx, ty)?.type !== TileType.WATER) continue
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (!w.isWalkable(tx + dx, ty + dy)) continue
          const d = Math.hypot(tx + dx - x, ty + dy - y)
          if (d < bestD) { bestD = d; best = { x: tx + dx, y: ty + dy } }
        }
      }
    }
    return best
  }
}
