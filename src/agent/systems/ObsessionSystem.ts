// The leader's purpose. Once a cult leader has been spoken or whispered to, they want to be spoken to again.
// What would bring the voice back is for the model to decide, in its own words: converting the town, a death,
// a building, a silence, anything. The game only carries out the deeds it names, tells it what came of them,
// and, if the voice does return, lets the leader believe that whatever they did is what worked.
// A god's notice costs sanity: leaders start out unsettled, and the first hearing takes more.
// After that the voice is something like a drug. Once it has been heard, the silence wears the mind down hour
// by hour (withdrawal), and hearing it again brings relief. A life is not given up in the first days of that:
// it takes days of silence, and a mind that has begun to come apart.
// Long silence can also break someone, leader or follower: the model may answer with despair (which a
// friend or a priest can lift, and which can end in suicide), a murderous rage, or turning from the faith.

import { sanityLog } from '@/monitor/sanityLog'
import { Agent } from '@/agent/Agent'
import { ActionType, EmotionalState, RelationshipType, type ObsessionDeed, type VoiceObsession } from '@/types'
import { isCultist, isDevoted, isGripped, isSteadfast, leadsCult, longingWords, OBSESSION_ACTIONS } from '@/utils/Obsession'
import type { ObsessionConclusion } from '@/ai/AIProvider'
import { llmLog } from '@/monitor/llmLog'
import { isClosedBuilding } from '@/utils/AStarPathfinder'
import { BuildingType } from '@/types'
import type { SystemDeps } from './SystemDeps'

// deeds done to someone, which need the doer to be beside them
const AT_SOMEONE = new Set(['talk', 'invite_cult', 'sacrifice', 'attack', 'curse', 'bless', 'heal', 'steal'])
const VIOLENT = new Set(['sacrifice', 'attack', 'destroy', 'steal'])
const DURATION: Record<string, number> = { summon: 60, preach: 45, ritual: 45, build_shrine: 45, pray: 30 }
const DEED_PATIENCE = 6 * 60 // game minutes before an unreachable deed is given up
const RECONSIDER_AFTER = 4 * 60
const RECONSIDER_REGARDLESS = 12 * 60
const FORSAKEN_AFTER = 8 * 60 // of silence, once something has been tried
const DESPAIR_BEFORE_END = 6 * 60 // nobody goes from hope to the end in one step
const WRATH_LASTS = 4 * 60
// a follower is not forsaken, enraged or driven to the end in their first days in a cult: that is for those who have
// waited on it a while. (A leader's own despair is not held back by this.)
const FOLLOWER_FORSAKEN_AFTER = 4 * 24 * 60
const FOLLOWER_END_AFTER = 5 * 24 * 60
// withdrawal: after half a day of silence, two points of sanity every five hours, down to a floor
const WITHDRAWAL_GRACE = 12 * 60
const WITHDRAWAL_LOSS = 2
const WITHDRAWAL_EVERY_HOURS = 5
const WITHDRAWAL_FLOOR = 20
// relief comes only after real silence (and not after a day of being spoken to over and over); a voice that returns within the day is not a relief but a weight:
// from the third hearing in a day each one costs three sanity more than the last. A leader bears about a third of it.
const RELIEF_AFTER = 12 * 60
const OVERLOAD_LOSS = 3
const LEADER_RESILIENCE = 0.35
// a life is given only after this long without the voice. How it is done depends on the mind: a sound one plans it and
// keeps it secret, a fraying one cannot wait and does it where it stands.
const SACRIFICE_AFTER = 3 * 24 * 60
const SACRIFICE_SILENCE = 24 * 60 // and a voice that has spoken within the day needs no blood to be heard
const PLANNED_SANITY = 60
const IMPULSIVE_SANITY = 35

export class ObsessionSystem {
  private lastMinute = -1
  private reflecting = new Set<string>()
  private lastHour = -1

  constructor(private deps: SystemDeps) {}

  // The voice has spoken to this villager.
  public voiceHeard(agent: Agent, deityName: string, words: string): void {
    const said = words.trim().slice(0, 400)
    if (!agent.state.alive || !said) return
    const now = this.deps.getAbsoluteMinute()
    const o = agent.state.voiceObsession
    const recent = (o?.heardAt ?? []).filter((t) => now - t < 24 * 60)
    if (o && o.timesHeard > 0) {
      if (now - o.lastHeardMinute >= RELIEF_AFTER && recent.length < 3) {
        // after a long silence the voice is a relief, and the sanity the silence took comes back in part
        sanityLog.set(agent.state, Math.round(Math.min(100, agent.state.sanity + 20 + Math.random() * 15)), 'voice', `${deityName} spoke again, and the ache eased`)
      } else if (recent.length >= 2) {
        // a voice that does not stop is a mind coming apart. A leader takes it as being chosen, and bears much more of it.
        const raw = OVERLOAD_LOSS * (recent.length - 1)
        const loss = leadsCult(agent.state) ? Math.max(1, Math.round(raw * LEADER_RESILIENCE)) : raw
        sanityLog.set(agent.state, Math.max(0, Math.round(agent.state.sanity - loss)), 'voice', leadsCult(agent.state) ? `${deityName} will not be quiet, and they take it for a sign` : `${deityName} will not be quiet`)
      }
    } else {
      this.unsettle(agent, 8 + Math.random() * 8, `Heard ${deityName} speak`)
    }
    if (!o) {
      agent.state.voiceObsession = { deityName, firstHeardMinute: now, lastHeardMinute: now, words: said, timesHeard: 1, heardAt: [now], longing: 0, conviction: '', deeds: [], history: [], reflectAfterMinute: now + 20 }
      return
    }
    if (o.conviction) {
      this.remember(o, true)
      this.note(agent, 'answered', `The voice has returned to ${agent.state.name}, who is sure it came because of what was done: ${o.conviction}`)
    }
    Object.assign(o, { heardAt: [...(o.heardAt ?? []), now].slice(-12), deityName, lastHeardMinute: now, words: said, timesHeard: o.timesHeard + 1, longing: 0, deeds: [], reflectAfterMinute: now + 20, mood: 'seeking', moodSince: now })
    agent.state.cultDesperation = undefined
  }

  // A mind that has been noticed is worse for it, though not so far gone that it cannot act on it.
  private unsettle(agent: Agent, loss: number, why: string, ceiling = 100): void {
    const sanity = agent.state.sanity
    sanityLog.set(agent.state, Math.round(Math.max(Math.min(sanity, 30), Math.min(sanity - loss, ceiling))), 'voice', why)
  }

  // Sanity gone, a cultist is not lost but given over: whole faith, no doubt, and nothing that would turn them
  // against themselves.
  private devote(agent: Agent): void {
    const s = agent.state
    if (s.devoted || !s.alive || !isCultist(s) || s.sanity > 0) return
    s.devoted = true
    s.relicResolve = true
    s.cultDesperation = undefined
    s.madness = undefined
    s.permanentInsanity = undefined
    s.beliefSystem.faith = 100
    s.emotionalState = EmotionalState.DETERMINED
    if (s.voiceObsession) s.voiceObsession.mood = 'seeking'
    const event = this.deps.eventBus.emit({
      type: 'cult_devotion',
      agentId: s.id,
      actionType: ActionType.PRAY,
      outcome: 'devoted',
      description: `There is nothing left in ${s.name} but ${s.cult!.name}.`,
      causationIds: [],
      worldStateDelta: { cultId: s.cult!.id, cultName: s.cult!.name },
      observers: [s.id],
    })
    agent.addRecentMemory(event)
  }

  public update(): void {
    const now = this.deps.getAbsoluteMinute()
    if (Math.floor(now) === this.lastMinute) return
    this.lastMinute = Math.floor(now)
    if (this.deps.isCourtActive() || this.deps.isPolicyVoteActive()) return
    const hourly = Math.floor(now / 60) !== this.lastHour
    this.lastHour = Math.floor(now / 60)
    for (const agent of this.deps.getAgents()) {
      this.devote(agent)
      if (agent.state.alive && !agent.state.godTouched && leadsCult(agent.state)) {
        agent.state.godTouched = true
        this.unsettle(agent, 10 + Math.random() * 10, 'A cult leader, already marked by the touch of a god', 65)
      }
      if (agent.state.alive && agent.state.cult && agent.state.cultDesperation && !agent.state.voiceObsession && this.seasoned(agent, FOLLOWER_FORSAKEN_AFTER)) this.forsake(agent)
      if (!isGripped(agent.state) || agent.state.madness?.kind === 'catatonia') continue
      const o = agent.state.voiceObsession!
      if (hourly) this.withdraw(agent, o, now)
      if (o.mood === 'despairing' && hourly) this.despair(agent, o)
      if (o.mood === 'wrathful' && now - (o.moodSince ?? now) > WRATH_LASTS) {
        this.note(agent, 'spent', `The rage has gone out of ${agent.state.name}.`)
        o.mood = 'seeking'
        o.deeds = []
      }
      const deed = o.deeds.find((d) => d.status === 'waiting')
      if (deed) this.pursue(agent, o, deed)
      const stillBusy = o.deeds.some((d) => d.status === 'waiting')
      if (now >= o.reflectAfterMinute && (!stillBusy || now >= o.reflectAfterMinute + RECONSIDER_REGARDLESS - RECONSIDER_AFTER)) this.reflect(agent, o)
    }
  }

  // Having heard the voice, the silence is hard: past the first half day the mind gives way a little every few hours,
  // until the voice returns (voiceHeard), a friend reaches them, or there is nothing left but the cult.
  private withdraw(agent: Agent, o: VoiceObsession, now: number): void {
    if (o.timesHeard <= 0 || isDevoted(agent.state) || agent.state.sanity <= WITHDRAWAL_FLOOR) return
    if (now - o.lastHeardMinute < WITHDRAWAL_GRACE) return
    if (Math.floor(now / 60) % WITHDRAWAL_EVERY_HOURS !== 0) return
    sanityLog.set(agent.state, Math.max(WITHDRAWAL_FLOOR, agent.state.sanity - WITHDRAWAL_LOSS), 'voice', `Longing for ${o.deityName}, and the silence`)
  }

  // Whether enough days of silence have passed for a mind to bring itself to give a life.
  public mayGiveALife(agent: Agent, o: VoiceObsession): boolean {
    const now = this.deps.getAbsoluteMinute()
    return now - o.firstHeardMinute >= SACRIFICE_AFTER && now - o.lastHeardMinute >= SACRIFICE_SILENCE
  }

  // How they would go about it. A high sanity makes it premeditated: a private place, the two of them alone, all the
  // patience it takes. A middling one wants that but will not wait long for it. A low one is volatile: it is done at
  // once, wherever they are and whoever is looking.
  private composure(agent: Agent): { secret: boolean; patience: number } {
    const sanity = agent.state.sanity
    if (sanity >= PLANNED_SANITY) return { secret: true, patience: DEED_PATIENCE }
    if (sanity >= IMPULSIVE_SANITY) return { secret: true, patience: 90 }
    return { secret: false, patience: 0 }
  }

  // A cultist whose prayers went unanswered waits on a voice they have never heard.
  private forsake(agent: Agent): void {
    const now = this.deps.getAbsoluteMinute()
    const deityName = agent.state.beliefSystem.deities[0]?.name ?? 'God'
    agent.state.voiceObsession = { deityName, firstHeardMinute: now, lastHeardMinute: now, words: '', timesHeard: 0, longing: 40, conviction: '', deeds: [], history: [], reflectAfterMinute: now + 30 }
  }

  // Despair wears the mind down hour by hour, unless someone near cares enough to reach them.
  private despair(agent: Agent, o: VoiceObsession): void {
    const friend = agent.getNearbyAgents(this.deps.getAgents()).find((other) =>
      other.state.currentJob === 'Priest' || (agent.state.relationships.find((r) => r.agentId === other.state.id)?.strength ?? 50) >= 65)
    if (friend && Math.random() < 0.2) {
      o.mood = 'seeking'
      o.longing = Math.max(0, o.longing - 30)
      agent.state.cultDesperation = undefined
      agent.addRecentMemory(this.note(agent, 'comforted', `${friend.state.name} stayed with ${agent.state.name} and the worst of the despair lifted.`))
      return
    }
    sanityLog.set(agent.state, Math.max(10, agent.state.sanity - 2), 'voice', 'Sunk in despair at its silence')
    agent.state.emotionalState = EmotionalState.GRIEVING
  }

  // Days in the cult, for a follower; a leader is counted as having been there long enough.
  private seasoned(agent: Agent, days: number): boolean {
    if (leadsCult(agent.state)) return true
    return this.deps.getAbsoluteMinute() - (agent.state.cult?.joinedAtMinute ?? -Infinity) >= days
  }

  private forsaken(agent: Agent, o: VoiceObsession): boolean {
    if (!this.seasoned(agent, FOLLOWER_FORSAKEN_AFTER)) return false
    return o.longing >= 40 || Boolean(agent.state.cultDesperation) || (o.conviction !== '' && this.deps.getAbsoluteMinute() - o.lastHeardMinute >= FORSAKEN_AFTER)
  }

  private feelings(agent: Agent, o: VoiceObsession): string[] {
    if (isDevoted(agent.state) || !this.forsaken(agent, o)) return ['seeking']
    const long = o.mood === 'despairing' && this.deps.getAbsoluteMinute() - (o.moodSince ?? 0) >= DESPAIR_BEFORE_END && this.seasoned(agent, FOLLOWER_END_AFTER)
    // the rite is a leader's to begin
    return ['seeking', 'despairing', 'wrathful', ...(leadsCult(agent.state) ? ['summoning'] : []), 'renouncing', ...(long ? ['ending'] : [])]
  }

  // ---- what will bring it back ------------------------------------------------------------------
  private reflect(leader: Agent, o: VoiceObsession): void {
    const feelings = this.feelings(leader, o)
    const id = leader.state.id
    if (this.reflecting.has(id) || !this.deps.aiProvider?.isAvailable() || !this.deps.canStartSharedLLMRequest() || this.deps.story.hasPendingNarrations()) return
    if (this.deps.pendingDecisions.has(id)) return
    // a command in the voice's own words is being interpreted: let that happen first
    if (this.deps.decisionQueue.get(id)?.some((t) => t.type === 'prophecy' || t.type === 'prophetic_task')) return
    const asked = o.lastHeardMinute
    const promise = (async () => {
      const prompt = this.buildPrompt(leader, o, feelings)
      const answer = await this.deps.runLLMRequestWithRetry(id, `${leader.state.name} obsession`, () => this.deps.aiProvider!.concludeObsession(leader.state.name, prompt, feelings), 2)
      // the voice spoke again while they were brooding, or they are no longer what they were
      if (o.lastHeardMinute !== asked || !isGripped(leader.state)) return
      this.adopt(leader, o, answer)
    })()
    this.reflecting.add(id)
    this.deps.beginSharedLLMRequest()
    this.deps.pendingDecisions.set(id, promise)
    this.deps.pendingActivityLabels.set(id, 'brooding over the silence')
    promise
      .catch((error) => {
        if (this.deps.isAgentRefreshCancellation(error)) return
        console.warn(`[Obsession] ${leader.state.name} could not settle on anything; they will brood again.`, error)
        llmLog.fallback(leader.state.name, 'obsession, put off')
        o.reflectAfterMinute = this.deps.getAbsoluteMinute() + 60
      })
      .finally(() => {
        this.reflecting.delete(id)
        if (this.deps.pendingDecisions.get(id) === promise) this.deps.pendingDecisions.delete(id)
        this.deps.pendingActivityLabels.delete(id)
        this.deps.endSharedLLMRequest()
      })
  }

  private adopt(leader: Agent, o: VoiceObsession, answer: ObsessionConclusion): void {
    const now = this.deps.getAbsoluteMinute()
    const first = !o.conviction
    if (o.conviction && o.deeds.length) this.remember(o, false)
    if (!first) o.longing = Math.min(100, o.longing + 20)
    else o.longing = Math.max(o.longing, 20)
    const leads = leadsCult(leader.state)
    const flock = leads ? this.flock(leader) : []
    const was = o.mood ?? 'seeking'
    o.conviction = answer.conviction.replace(/\s+/g, ' ').trim().slice(0, 300).replace(/([^.!?])$/, '$1.')
    // not yet: giving a life takes days of silence and a mind already coming apart
    const deeds = answer.deeds.filter((d) => d.action !== 'sacrifice' || this.mayGiveALife(leader, o))
    if (!deeds.length) deeds.push({ action: 'pray', target: null, by: null, words: '', why: 'To be heard', object: undefined } as typeof answer.deeds[number])
    o.deeds = deeds.slice(0, 3).map((d): ObsessionDeed => {
      const follower = d.by ? this.deps.findAgentByName(d.by, flock) : undefined
      return { action: d.action, target: d.target, by: follower?.state.id ?? leader.state.id, words: d.words.slice(0, 400), object: d.object?.slice(0, 40), why: d.why.slice(0, 160), status: 'waiting' }
    })
    if (answer.feeling === 'summoning') this.prepareSummoning(leader, o, flock)
    o.reflectAfterMinute = now + RECONSIDER_AFTER
    leader.state.lastReasoning = o.conviction

    if (answer.feeling === 'ending') return this.end(leader, o)
    if (answer.feeling === 'renouncing') return this.renounce(leader, o)
    o.mood = answer.feeling as VoiceObsession['mood']
    if (o.mood !== was) o.moodSince = now
    const turned = o.mood !== was && o.mood !== 'seeking'
    const event = turned
      ? this.note(leader, o.mood!, o.mood === 'despairing'
        ? `${leader.state.name} has sunk into despair, believing ${o.deityName} has forsaken them.`
        : o.mood === 'summoning'
        ? `${leader.state.name}, forsaken by ${o.deityName}, has resolved to begin the summoning ritual: ${o.conviction}`
        : `${leader.state.name}'s longing for ${o.deityName} has turned to murderous rage: ${o.conviction}`)
      : this.note(leader, 'conviction', `${leader.state.name} has become convinced of how to make ${o.deityName} speak again: ${o.conviction}`)
    // a leader whose promises keep failing loses some of the flock's faith
    if (leads && !first) {
      for (const member of flock) {
        if (!member.state.cultDesperation && member.state.beliefSystem.faith < 60 && this.seasoned(member, FOLLOWER_FORSAKEN_AFTER) && Math.random() < 0.3) {
          member.state.cultDesperation = { reason: `${leader.state.name}'s promises have not brought ${o.deityName} back`, feltForsakenAtMinute: now, lastConsideredMinute: now }
        }
      }
    }
    if ((first && leads) || turned || o.deeds.some((d) => d.action === 'sacrifice' || d.action === 'summon' || d.action === 'make_relic')) {
      this.tell(leader, o, `${o.mood === 'despairing' ? 'They have fallen into despair.' : o.mood === 'wrathful' ? 'They are in a murderous rage.' : o.mood === 'summoning' ? 'Forsaken, they mean to begin the summoning ritual.' : 'They have concluded:'} ${o.conviction} What they mean to do: ${o.deeds.map((d) => d.why).filter(Boolean).join('; ') || 'nothing'}.`, event.id)
    }
  }

  // Whatever else they chose, the rite is among their deeds; with too few to stand in it, they gather more first.
  private prepareSummoning(leader: Agent, o: VoiceObsession, flock: Agent[]): void {
    const deed = (action: string, why: string): ObsessionDeed => ({ action, target: null, by: leader.state.id, words: '', why, status: 'waiting' })
    const rite = o.deeds.find((d) => d.action === 'summon') ?? deed('summon', 'To call what will answer when my god will not')
    rite.by = leader.state.id
    const others = o.deeds.filter((d) => d.action !== 'summon').slice(0, 2)
    if (flock.length < 2 && !others.some((d) => d.action === 'invite_cult')) {
      const outsider = this.deps.getAgents().find((a) => a.state.alive && !a.state.cult && !a.state.demon && !a.state.outsider)
      others.unshift({ ...deed('invite_cult', 'Three must stand in the rite'), target: outsider?.state.name ?? null })
    }
    o.deeds = [...others.slice(0, 2), rite]
  }

  private tell(agent: Agent, o: VoiceObsession, what: string, eventId: string): void {
    const heard = o.timesHeard > 0 ? `once heard ${o.deityName} say "${o.words}" and longs to hear it again` : `has prayed to ${o.deityName} and never been answered`
    this.deps.story.queueStoryMoment(
      'cult_obsession',
      `${agent.state.name}'s longing`,
      `${agent.state.name}, ${leadsCult(agent.state) ? 'who secretly leads' : 'who secretly belongs to'} ${agent.state.cult?.name ?? 'a cult'}, ${heard}. ${what}`,
      agent.state.id,
      eventId
    )
  }

  private end(agent: Agent, o: VoiceObsession): void {
    o.deeds = []
    const description = `${agent.state.name}, believing ${o.deityName} had forsaken them, took their own life.`
    this.tell(agent, o, 'Believing themselves forsaken, they took their own life. Tell it with restraint and do not describe the manner of the death.', `obsession_end_${agent.state.id}`)
    this.deps.activeBlocks.delete(agent.state.id)
    this.deps.agentInteraction.handleSuicide(agent, this.deps.getAgents(), description)
  }

  private renounce(agent: Agent, o: VoiceObsession): void {
    const cult = agent.state.cult!
    const led = leadsCult(agent.state)
    o.deeds = []
    o.mood = 'seeking'
    const event = this.note(agent, 'renounced', led
      ? `${agent.state.name} has turned from ${o.deityName} and broken up ${cult.name}: ${o.conviction}`
      : `${agent.state.name} has turned from ${o.deityName} and left ${cult.name}: ${o.conviction}`)
    this.tell(agent, o, `They have renounced it all: ${o.conviction}`, event.id)
    if (led) this.deps.disbandCult(cult.id, cult.name)
    else this.deps.renounceCult(agent)
    agent.state.cultDesperation = undefined
  }

  private buildPrompt(leader: Agent, o: VoiceObsession, feelings: string[]): string {
    const s = leader.state
    const now = this.deps.getAbsoluteMinute()
    const flock = this.flock(leader)
    const feels = (id: string): number => Math.round(s.relationships.find((r) => r.agentId === id)?.strength ?? 50)
    const others = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && a.state.id !== s.id && a.state.cult?.id !== s.cult!.id)
    const places = Array.from(this.deps.world.buildings.values(), (b) => b.name)
    const latest = o.conviction && o.deeds.length ? [{ conviction: o.conviction, tried: this.tried(o), answered: false }] : []
    const past = [...o.history, ...latest].map((h) => `- You believed: ${h.conviction} You did: ${h.tried.join('; ') || 'nothing that could be done'}. ${h.answered ? 'THE VOICE CAME BACK.' : 'The voice stayed silent.'}`).join('\n')
    return `You are ${s.name}, ${s.currentJob ?? 'a villager'}, secretly ${leadsCult(s) ? 'the leader' : 'a member'} of "${s.cult!.name}" in a small 1920s New England hill village.
Sanity ${Math.round(s.sanity)}/100${s.sanity >= PLANNED_SANITY ? ' (your mind is clear: anything you do, you can plan and keep to yourself)' : s.sanity < IMPULSIVE_SANITY ? ' (your mind is fraying: you act on impulse, and do not care who sees)' : ''}. Faith ${Math.round(s.beliefSystem.faith)}/100. Personality: aggression ${s.personality.aggression.toFixed(1)}, friendliness ${s.personality.friendliness.toFixed(1)}, caution ${s.personality.caution.toFixed(1)}, ambition ${s.personality.ambition.toFixed(1)}, creativity ${s.personality.creativity.toFixed(1)}.

${o.timesHeard > 0
  ? `${o.deityName} spoke to you ${Math.max(0, Math.round((now - o.lastHeardMinute) / 60))} hours ago, ${o.timesHeard === 1 ? 'the only time it ever has' : `one of ${o.timesHeard} times`}. The last words were: "${o.words}"\nYou want, more than anything, to be spoken to again: ${longingWords(o.longing)}.`
  : `${o.deityName} has never spoken to you. ${s.cultDesperation?.reason ?? 'Your prayers go unanswered'}. You want, more than anything, to be answered.`}${o.mood === 'despairing' ? '\nYou have been sunk in despair.' : ''}
${past ? `\nWhat you have already tried:\n${past}\n` : ''}
${leadsCult(s) ? 'Your followers' : 'Your fellows in the cult'}: ${flock.map((a) => `${a.state.name} (faith ${Math.round(a.state.beliefSystem.faith)})`).join(', ') || 'none yet'}
Others in the village: ${others.map((a) => `${a.state.name} (${a.state.currentJob ?? 'no job'}, ${a.state.beliefSystem.religiousStance}, your regard ${feels(a.state.id)}/100)`).join(', ')}
Places: ${places.join(', ')}

Decide for yourself why it is silent and what would make it speak to you again. Nobody will tell you: reason as this particular person would, from its words, your nature and what has or has not worked. It may be anything at all, gentle or terrible, patient or desperate, plain or very strange. Do not repeat a belief the silence has already disproved without changing it.
"feeling" is how this has left you: ${feelings.join(', ')}.${feelings.length > 1 ? ' You may be forsaken now; answer as this person truly would. despairing = hollow, hopeless, withdrawn (deeds such as cry, rest, pray, or none). summoning (leaders only) = if your god will not speak, begin the summoning ritual and call something that will come (include a summon deed; you need two of your people with you, so recruit first if you have fewer; a life given just before will bring them to the rite at once). wrathful = a murderous rampage (deeds are attack or destroy; name who). renouncing = you turn from it and leave the faith (no deeds).' : ''}${feelings.includes('ending') ? ' ending = you cannot go on living (no deeds).' : ''}

Then name one to three deeds toward it, in order. Each deed is one of: ${OBSESSION_ACTIONS.filter((a) => a !== 'sacrifice' || this.mayGiveALife(leader, o)).join(', ')}.
spread = put a story of your own making about into the village (words = the story). sacrifice = a life is given; target is who, and it may be yourself. preach, ritual, pray = your rite. invite_cult = draw one outsider in. make_relic = make a thing to carry the voice: a diary, a carving, a stitched hide (object = what it is; words = what you set down in it, in your own fevered hand, as strange and broken as your mind now is; target = a place to leave it, or null). It stays only scrawling unless your god blesses it. build_shrine needs no target. summon needs a place as target and three of your people.
"by" is yourself (leave it null)${leadsCult(s) ? ' or the name of a follower you order to do it' : ''}. "words" is what is said aloud while doing it, or the story to spread. "why" is one short line on what this deed is for.`
  }

  // ---- carrying it out --------------------------------------------------------------------------
  private pursue(leader: Agent, o: VoiceObsession, deed: ObsessionDeed): void {
    const now = this.deps.getAbsoluteMinute()
    const actor = this.deps.getAgents().find((a) => a.state.id === deed.by)
    if (!actor?.state.alive) return this.finish(deed, 'failed', 'the one meant to do it was gone')
    deed.since ??= now
    if (now - deed.since > DEED_PATIENCE) return this.finish(deed, 'failed', 'it could not be brought about')
    const id = actor.state.id
    const block = this.deps.activeBlocks.get(id)
    // wait out sleep, rites already under way, and whatever they were sent to do last
    if (this.deps.pendingDecisions.has(id) || block?.action.action === 'sleep' || block?.action.action === 'summon' || block?.schemeId || block?.propheticTask || block?.summonLeaderId) return
    if (deed.busyUntil && now < deed.busyUntil) return

    if (actor !== leader && !deed.accepted) {
      const faith = actor.state.beliefSystem.faith / 100
      const willing = (isSteadfast(actor.state) ? 0.45 : 0.25) + faith * 0.55 - (VIOLENT.has(deed.action) ? actor.state.personality.caution * 0.5 : 0)
      if (Math.random() >= willing) {
        actor.addRecentMemory(this.note(actor, 'refused', `${actor.state.name} would not do what ${leader.state.name} asked: ${deed.why}`))
        leader.addRecentMemory(this.note(leader, 'refused', `${actor.state.name} refused ${leader.state.name}: ${deed.why}`))
        return this.finish(deed, 'failed', `${actor.state.name} refused`)
      }
      deed.accepted = true
    }

    if (deed.action === 'spread') {
      const text = deed.words.trim() || deed.why
      const event = this.note(actor, 'story', `${actor.state.name} set a story going: ${text}`)
      const rumour = this.deps.createRumour(text, 'natural', id, event.id, 0.55, undefined, { kind: 'event', description: `${actor.state.name} began telling it` })
      // what a cult member says of their own cult's plans is a story, not a charge: no one is tried on it
      if (actor.state.cult) rumour.notAccusation = true
      this.deps.registerAgentCreatedRumour(rumour, actor, 'invented')
      return this.finish(deed, 'done', 'the story is out')
    }

    if (deed.action === 'make_relic') {
      // goes to the place first, if one is named
      const place = deed.target ? this.deps.resolveTarget(deed.target) : null
      if (place && Math.hypot(actor.state.position.x - place.x, actor.state.position.y - place.y) > 3) {
        deed.busyUntil = now + 20
        this.deps.startBlock(actor, this.order('move', deed.target, deed, '', 20))
        return
      }
      const day = Math.floor(now / 1440)
      if (o.lastRelicDay !== undefined && day - o.lastRelicDay < 2) return this.finish(deed, 'failed', 'there was nothing left worth making it from')
      o.lastRelicDay = day
      this.deps.createVoiceRelic(actor, deed.words.trim() || o.words || o.conviction, o.deityName, o.timesHeard > 0, deed.object)
      return this.finish(deed, 'done', 'made, and waiting for a blessing')
    }

    let target = deed.target
    if (AT_SOMEONE.has(deed.action)) {
      const found = deed.target ? this.deps.findAgentByName(deed.target, this.deps.getAgents()) : undefined
      if (found && !found.state.alive && deed.action === 'attack' && deed.busyUntil) return this.finish(deed, 'done', `${found.state.name} was killed`)
      if (!found?.state.alive) return this.finish(deed, 'failed', `${deed.target ?? 'no one'} could not be found`)
      target = found.state.name
      if (found !== actor && actor.distanceTo(found.state) > 3) {
        deed.busyUntil = now + 20
        this.deps.startBlock(actor, this.order('move', target, deed, '', 20))
        return
      }
      if (deed.action === 'sacrifice') {
        // in secret: with no third person who could see, so a private building, the two of them alone
        const everyone = this.deps.getAgents()
        const seen = this.deps.agentInteraction.witnessesAt(actor.state.position, everyone).some((a) => a !== actor && a !== found)
        const manner = this.composure(actor)
        if (seen && manner.secret) {
          deed.tried = deed.tried ?? now
          if (now - deed.tried > manner.patience) return this.finish(deed, 'failed', 'there was never a moment alone with them')
          const site = deed.site ? this.deps.world.getBuildings().find((b) => b.name === deed.site) : this.privateSite(actor, found)
          if (site) {
            deed.site = site.name
            this.deps.startBlock(actor, this.order('move', site.name, deed, '', 20))
            // the one to be given is asked to come
            if (found !== actor && found.state.alive) {
              this.deps.startBlock(found, { action: 'move', target: site.name, reasoning: `${actor.state.name} asked ${found.state.name} to come to ${site.name}`, dialogue: '', emotionalState: 'neutral', durationMinutes: 20 })
            }
          }
          deed.busyUntil = now + 15
          return
        }
        const day = Math.floor(now / 1440)
        if (o.lastSacrificeDay === day) return // one life a day is as much as anyone can bring themselves to
        o.lastSacrificeDay = day
        // a clear mind may use the death: someone they have no love for is made to look like the one who did it
        const scapegoat = this.composure(actor).secret && actor.state.sanity >= PLANNED_SANITY && Math.random() < 0.5
          ? actor.state.relationships.filter((r) => r.type === RelationshipType.ENEMY && r.agentId !== found.state.id)
              .map((r) => this.deps.getAgents().find((a) => a.state.id === r.agentId)).find((a) => a?.state.alive && !a.state.demon && a.state.cult?.id !== actor.state.cult?.id)
          : undefined
        if (scapegoat) this.deps.agentInteraction.frame(found.state.id, scapegoat.state.id)
        const result = this.deps.agentInteraction.handleCultSacrifice(actor, found, this.deps.getAgents(), `to make ${o.deityName} speak again`)
        if (result.eventId) this.deps.fulfillCultRequests(actor.state.cult?.id ?? '', (r) => r.kind === 'leader_power', result.eventId)
        return this.finish(deed, result.died ? 'done' : 'failed', result.died ? `${found.state.name} was given` : 'the offering lived')
      }
    }

    // a rampage does not stop at one blow
    if (o.mood === 'wrathful' && deed.action === 'attack') {
      const victim = this.deps.findAgentByName(target ?? '', this.deps.getAgents())
      if (victim?.state.alive) {
        deed.busyUntil = now + 5
        this.deps.startBlock(actor, this.order('attack', target, deed, deed.words, 5))
        if (!victim.state.alive) this.finish(deed, 'done', `${victim.state.name} was killed`)
        return
      }
    }

    // the rite waits until there are three to stand in it
    if (deed.action === 'summon' && this.flock(leader).length < 2) return

    const minutes = DURATION[deed.action] ?? 20
    deed.busyUntil = now + minutes
    this.deps.startBlock(actor, this.order(deed.action, target, deed, deed.words, minutes))
    if (deed.action === 'summon') {
      // the schedule system turns it into an ordinary rite if it cannot be held
      const began = this.deps.activeBlocks.get(actor.state.id)?.action.action === 'summon'
      return this.finish(deed, began ? 'done' : 'failed', began ? 'the summoning has begun' : 'it could not be held')
    }
    this.finish(deed, 'done', 'done')
  }

  // Somewhere with nobody in it: the cult's own shrine or the actor's home if empty, else the nearest empty closed building.
  private privateSite(actor: Agent, victim: Agent) {
    const everyone = this.deps.getAgents()
    const empty = this.deps.world.getBuildings().filter((b) => isClosedBuilding(b) && b.type !== BuildingType.TOWN_SQUARE &&
      !everyone.some((a) => a.state.alive && a !== actor && a !== victim && this.deps.world.getBuildingAt(Math.round(a.state.position.x), Math.round(a.state.position.y))?.id === b.id))
    const home = this.deps.findBuildingOfType(actor, 'home')
    return empty.find((b) => b.id === home?.id) ?? [...empty].sort((x, y) =>
      Math.hypot(x.position.x - actor.state.position.x, x.position.y - actor.state.position.y) - Math.hypot(y.position.x - actor.state.position.x, y.position.y - actor.state.position.y))[0]
  }

  private order(action: string, target: string | null, deed: ObsessionDeed, dialogue: string, durationMinutes: number) {
    return { action, target, reasoning: deed.why || 'So that the voice will return', dialogue, emotionalState: 'determined', durationMinutes }
  }

  private finish(deed: ObsessionDeed, status: 'done' | 'failed', outcome: string): void {
    deed.status = status
    deed.outcome = outcome
  }

  private remember(o: VoiceObsession, answered: boolean): void {
    o.history = [...o.history, { minute: this.deps.getAbsoluteMinute(), conviction: o.conviction, tried: this.tried(o), answered }].slice(-6)
  }

  private tried(o: VoiceObsession): string[] {
    return o.deeds.filter((d) => d.status !== 'waiting').map((d) => `${d.action}${d.target ? ` ${d.target}` : ''} (${d.outcome})`)
  }

  private flock(leader: Agent): Agent[] {
    return this.deps.getAgents().filter((a) => a.state.alive && a.state.id !== leader.state.id && a.state.cult?.id === leader.state.cult?.id)
  }

  private note(agent: Agent, outcome: string, description: string) {
    const event = this.deps.eventBus.emit({
      type: 'obsession',
      agentId: agent.state.id,
      actionType: ActionType.PRAY,
      outcome,
      description,
      causationIds: [],
      worldStateDelta: {},
      observers: [agent.state.id],
    })
    agent.addRecentMemory(event)
    return event
  }
}
