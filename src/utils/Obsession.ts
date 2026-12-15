import type { AgentState, ForbiddenRelic } from '@/types'

// A cult leader who has once heard the voice of their god aches to hear it again. These helpers say who is
// gripped by that and how it reads in a prompt; ObsessionSystem does the rest.

// What a leader may ask of themselves or a follower. Why they do it, and toward what end, is theirs to invent.
export const OBSESSION_ACTIONS = ['preach', 'talk', 'invite_cult', 'spread', 'ritual', 'pray', 'conjure', 'summon', 'build_shrine', 'sacrifice', 'attack', 'curse', 'bless', 'heal', 'steal', 'destroy', 'make_relic', 'gather', 'investigate', 'move', 'cry', 'rest', 'idle'] as const

// The seeded congregation's priest is ordinary village religion until something corrupts them.
export const leadsCult = (state: AgentState): boolean =>
  Boolean(state.cult) && (state.cult!.role === 'leader' || (state.cult!.role === 'founder' && !state.cult!.id.startsWith('cult_christian_')))

// Whom the silence is working on: a leader who has heard the voice, or any cultist who feels forsaken by it.
export const isGripped = (state: AgentState): boolean =>
  state.alive && Boolean(state.voiceObsession) && Boolean(state.cult) &&
  (leadsCult(state) || Boolean(state.cultDesperation) || (state.voiceObsession!.mood ?? 'seeking') !== 'seeking')

export const longingWords = (longing: number): string =>
  longing >= 75 ? 'it consumes you; you can think of little else' : longing >= 45 ? 'the silence gnaws at you' : 'you ache to hear it again'

const MOOD_LINES = {
  seeking: '',
  despairing: ' You have sunk into despair: you believe you are forsaken and that nothing you do matters.',
  wrathful: ' Your longing has turned to murderous rage.',
  summoning: ' Since your god will not speak, you mean to call something that will come: the summoning ritual.',
}

// Those who have heard it for themselves hold to the faith; the rest only have someone's word.
export const hasHeard = (state: AgentState): boolean => (state.voiceObsession?.timesHeard ?? 0) > 0

// A cult's own (a church's flock is not one). Their minds do not break: at no sanity they are simply its own.
export const isCultist = (s: AgentState): boolean => Boolean(s.cult && !s.cult.id.startsWith('cult_christian_'))
export const isDevoted = (s: AgentState): boolean => Boolean(s.devoted && isCultist(s))

// A god's own relic is potent as it lies; a villager's waits for a blessing.
export const isPotent = (relic: ForbiddenRelic): boolean => relic.authorAgentId === 'deity' || Boolean(relic.blessing)

// What keeps a member from drifting: the voice itself, or something of it that they have held.
export const isSteadfast = (state: AgentState): boolean => hasHeard(state) || Boolean(state.relicResolve)

const touched = (state: AgentState): string =>
  state.sanity >= 70 ? '' : state.sanity >= 45 ? ' Being touched by it has left you unsteady: you see signs where others see none.' : ' Being touched by it has broken something in you: you are feverish, certain, and not wholly sane.'

// The lines added to the prompts of the gripped, and of a leader's followers.
export function obsessionLines(state: AgentState, everyone: AgentState[]): string {
  const given = isDevoted(state) ? `- There is nothing left in you but ${state.cult!.name}. You are calm, certain and wholly devoted; no doubt can reach you.\n` : ''
  return given + convictionLines(state, everyone)
}

function convictionLines(state: AgentState, everyone: AgentState[]): string {
  if (isGripped(state)) {
    const o = state.voiceObsession!
    const heard = o.timesHeard > 0
      ? `${o.deityName} spoke to you and said "${o.words}". ${o.longing > 0 ? `It has been silent since: ${longingWords(o.longing)}.` : 'You long to hear it again.'}`
      : `You feel forsaken: ${o.deityName} has never answered you.`
    return `- YOUR OBSESSION: ${heard}${o.timesHeard > 0 ? touched(state) : ''}${MOOD_LINES[o.mood ?? 'seeking']}${o.conviction ? ` You are convinced of this: ${o.conviction} Let it colour what you say and do.` : ''}\n`
  }
  if (!state.cult || leadsCult(state)) return ''
  const leader = everyone.find((other) => other.cult?.id === state.cult!.id && leadsCult(other) && isGripped(other) && other.voiceObsession!.conviction)
  return leader ? `- ${leader.name}, who leads you, is convinced of this: ${leader.voiceObsession!.conviction} Weigh it according to your faith.\n` : ''
}
