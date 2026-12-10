import type { AgentState, PoliticalCampId, RomanceFlags } from '@/types'
import { classifyCourtEligibility, isCultRelatedRumour } from '@/utils/RumourRules'
import { prejudiceOf } from '@/utils/Society'

// How a villager's loyalties (political camp, cult, church, anti-cult group) colour what they make of a
// rumour, and how they bend it when they pass it on. Pure functions: RumourSystem supplies the people.

type Loyal = Pick<AgentState, 'politicalCamp' | 'cult' | 'antiCultGroup'> & Partial<Pick<AgentState, 'ancestry' | 'attitudes' | 'beliefSystem'>>

export interface Alignment {
  camp?: PoliticalCampId
  // a genuine, hidden cult (an 'associate' is only bribed, and the Church of Christ is not a cult in this sense)
  cultId?: string
  cultName?: string
  church: boolean
  antiCult: boolean
}

export function alignmentOf(state: Loyal): Alignment {
  const cult = state.cult
  const church = Boolean(cult && cult.id.startsWith('cult_christian_'))
  const covert = cult && cult.role !== 'associate' && !church ? cult : undefined
  return {
    camp: state.politicalCamp?.id,
    cultId: covert?.id,
    cultName: covert?.name,
    church,
    antiCult: Boolean(state.antiCultGroup),
  }
}

const DAMAGING_CLAIM = /\b(?:cover(?:ing|ed)?\s+up|hiding|keeping\s+a\s+serious\s+problem\s+quiet|scandal|suspicious|unusual\s+activity|disappear(?:ed|ing|ances?)?|missing|selling|secrets?)\b/i

// A claim that would harm its subject if believed.
export function isDamagingClaim(text: string): boolean {
  return classifyCourtEligibility(text) || DAMAGING_CLAIM.test(text)
}

const CAMP_LABEL: Record<PoliticalCampId, string> = { gentry: 'the Gentry', commons: 'the Commons' }

export interface BeliefShift {
  delta: number
  note: string
}

// How far loyalties push the recipient's confidence in a rumour they have just heard. Positive: readier to
// believe it; negative: readier to dismiss it. Capped so that loyalty leans on belief without deciding it.
export function factionBeliefShift(
  recipient: Loyal,
  source: Loyal | undefined,
  subject: Loyal | undefined,
  text: string,
  // how exposed the subject's background is in this village (see Society.exposureOf)
  exposure = 0.5
): BeliefShift {
  const me = alignmentOf(recipient)
  const damaging = isDamagingClaim(text)
  const cultTalk = isCultRelatedRumour(text)
  let delta = 0
  const notes: string[] = []

  if (subject && damaging) {
    const them = alignmentOf(subject)
    if (me.camp && them.camp) {
      if (me.camp === them.camp) {
        delta -= 0.14
        notes.push(`it is about one of your own camp, ${CAMP_LABEL[me.camp]}, and you are slow to think ill of them`)
      } else {
        delta += 0.12
        notes.push(`it is about someone of ${CAMP_LABEL[them.camp]}, your camp's rival, and it is easy to believe the worst of them`)
      }
    }
    if (me.cultId && them.cultId) {
      if (me.cultId === them.cultId) {
        delta -= 0.25
        notes.push('it accuses a fellow member of your hidden cult, and you know better than to credit it (or must seem to)')
      } else {
        delta += 0.1
        notes.push('it touches a rival cult, and you are glad to hear ill of it')
      }
    }
  }

  // Distrust of the unlike: a prejudiced villager is readier to believe ill of someone of another background,
  // and the fewer of that background there are in the village, the less anyone stands up for them.
  if (subject && damaging && recipient.attitudes && subject.ancestry && recipient.ancestry && subject.ancestry !== recipient.ancestry) {
    const p = prejudiceOf({ attitudes: recipient.attitudes, beliefSystem: recipient.beliefSystem! })
    if (p > 0.35) {
      delta += (p - 0.35) * 0.3 * (0.6 + 0.4 * exposure)
      notes.push('you are quick to think ill of someone who is not of your own sort')
    }
  }
  if (source && recipient.attitudes && source.ancestry && recipient.ancestry && source.ancestry !== recipient.ancestry) {
    const p = prejudiceOf({ attitudes: recipient.attitudes, beliefSystem: recipient.beliefSystem! })
    if (p > 0.5) {
      delta -= (p - 0.5) * 0.15
      notes.push('you do not much trust what you hear from outside your own circle')
    }
  }

  if (cultTalk) {
    if (me.cultId) {
      delta -= 0.18
      notes.push('talk of cults is a danger to you, so you wave it away')
    } else if (me.antiCult) {
      delta += 0.18
      notes.push('you are sworn against the cults and expect the worst')
    } else if (me.church) {
      delta += 0.1
      notes.push('your faith makes you quick to credit tales of heresy')
    }
  }

  if (source) {
    const from = alignmentOf(source)
    if (me.camp && from.camp) {
      if (me.camp === from.camp) {
        delta += 0.06
        notes.push(`it comes from your own camp, ${CAMP_LABEL[me.camp]}`)
      } else {
        delta -= 0.08
        notes.push(`it comes from ${CAMP_LABEL[from.camp]}, whom your camp distrusts`)
      }
    }
    if (me.cultId && from.cultId === me.cultId) {
      delta += 0.08
      notes.push('it comes from one of your own')
    }
  }

  delta = Math.max(-0.3, Math.min(0.3, delta))
  return { delta, note: notes.join('; ') }
}

export interface FactionSpin {
  mode: 'escalate' | 'soften'
  motive: string // why they bend it, for the provenance trail
  addition: string // the sentence they tack on
}

function pick<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)]
}

const CAMP_ESCALATIONS: Record<PoliticalCampId, string[]> = {
  gentry: [
    'The better families say it is just what comes of letting the Commons run loose.',
    'Respectable people are asking why the Commons are never held to account for this sort of thing.',
  ],
  commons: [
    'Folk on the Commons side say the Gentry have been shielding their own while everyone else pays for it.',
    'The talk among working people is that the Gentry would hush it up if it were one of theirs.',
  ],
}

const CAMP_SOFTENINGS = [
  'Those who know them well insist there is an innocent explanation.',
  'Their friends say the whole thing is spite and nothing more.',
  'People who stand with them say it has been blown far out of proportion.',
]

const CULTIST_DEFLECTIONS = [
  'Those who ought to know say nothing of the kind has happened here.',
  'Others say the real trouble comes from outsiders, not from anyone local.',
  'Sensible people think it is only the dark and the weather playing tricks.',
]

const CULT_ALARMS = [
  'It is said the cult is spreading, and more will be taken before long.',
  'People say it is a sign the village is already half in their hands.',
  'Some now say the village must act before it is too late.',
]

const SCANDALISERS = [
  'Strict churchgoers call it a scandal that cannot be allowed to stand.',
  'Respectable people say the whole village is shamed by it.',
  'Some say the minister ought to be told, and quickly.',
]
const LIVE_AND_LET_LIVE = [
  'Those fond of them say it is nobody else\'s business.',
  'Kinder tongues say it harms no one and should be left alone.',
]
const OUTSIDER_SUSPICION = [
  'The old suspicion of anyone not born to the village has done the rest, and many are quick to blame them.',
  'Some say it is only what comes of letting strangers settle here.',
]

// How the teller would bend a rumour to suit their loyalties, or null if they have no stake in it.
export function factionSpin(
  teller: Loyal,
  subject: Loyal | undefined,
  text: string,
  romance?: RomanceFlags
): FactionSpin | null {
  const me = alignmentOf(teller)
  const damaging = isDamagingClaim(text)
  const cultTalk = isCultRelatedRumour(text)
  const them = subject ? alignmentOf(subject) : undefined

  if (romance) {
    // gossip about a couple is bent by the teller's morals: the strict make a scandal of it, friends play it down
    const strict = (teller.attitudes?.propriety ?? 0.5) + (teller.beliefSystem?.religiousStance === 'believer' ? 0.15 : 0)
    const wary = (teller.attitudes?.prejudice ?? 0.4)
    const objects = (romance.adultery || romance.sameSex) ? strict > 0.7 : (romance.crossAncestry && wary > 0.7)
    if (objects) return { mode: 'escalate', motive: 'disapproval', addition: pick(SCANDALISERS) }
    if ((teller.attitudes?.propriety ?? 0.5) < 0.3 && (teller.attitudes?.prejudice ?? 0.4) < 0.3) {
      return { mode: 'soften', motive: 'a live-and-let-live view', addition: pick(LIVE_AND_LET_LIVE) }
    }
    return null
  }
  if (damaging && teller.attitudes && subject?.ancestry && teller.ancestry && subject.ancestry !== teller.ancestry && prejudiceOf({ attitudes: teller.attitudes, beliefSystem: teller.beliefSystem! }) > 0.7) {
    return { mode: 'escalate', motive: 'distrust of outsiders', addition: pick(OUTSIDER_SUSPICION) }
  }
  if (cultTalk && me.cultId) {
    return { mode: 'soften', motive: 'shielding their hidden cult', addition: pick(CULTIST_DEFLECTIONS) }
  }
  if (cultTalk && (me.antiCult || me.church)) {
    return { mode: 'escalate', motive: 'alarm over the cults', addition: pick(CULT_ALARMS) }
  }
  if (damaging && me.camp && them?.camp) {
    if (me.camp !== them.camp) {
      return { mode: 'escalate', motive: `partisanship for ${CAMP_LABEL[me.camp]}`, addition: pick(CAMP_ESCALATIONS[me.camp]) }
    }
    return { mode: 'soften', motive: `loyalty to their own camp, ${CAMP_LABEL[me.camp]}`, addition: pick(CAMP_SOFTENINGS) }
  }
  return null
}
