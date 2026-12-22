import { getMode } from '@/modes/GameMode'

// The Cosmic Entity's upgrade tree. Invocations stay the per-use cost of a power; Influence, earned from
// what the cult does in the village, is what buys the powers themselves and the passive upgrades.
// The tree only applies when playing as the Cosmic Entity; in the simulator every power is open.

export type Power =
  | 'dream' | 'speak' | 'bless' | 'heal' | 'resurrect' | 'weather' | 'smite' | 'manifest'
  | 'create_relic' | 'bless_relic' | 'whisper_all' | 'entity'

export type Branch = 'Mercy' | 'Voice' | 'Wrath' | 'Binding' | 'Growth' | 'Hands'

export interface TreeNode {
  id: string
  name: string
  branch: Branch
  blurb: string
  cost: number
  requires: string[]
  power?: Power
  // passive effects; summed over every unlocked node
  cap?: number // more invocations can be held
  yield?: number // more invocations from each prayer
  tide?: number // invocations granted each dawn while a cult lives
}

export const BASE_CAP = 10

// What the player can do before buying anything. Whispering a rumour to one villager is never gated;
// whispering to the whole town at once is the Chorus.
export const START_POWERS: Power[] = ['dream']

export const BRANCHES: { id: Branch; blurb: string }[] = [
  { id: 'Mercy', blurb: 'Favour the faithful.' },
  { id: 'Voice', blurb: 'Be heard, and leave marks.' },
  { id: 'Wrath', blurb: 'Make them afraid.' },
  { id: 'Binding', blurb: 'Give the ritual something to answer it.' },
  { id: 'Growth', blurb: 'Reach further, hold more.' },
  { id: 'Hands', blurb: 'Lend the cult leader small gifts of their own.' },
]

// Gifts for the cult leader to use themselves, at a low level. Nothing here kills; the leader stays fallible.
export const GIFTS = ['gift_mercies', 'gift_reading', 'gift_push'] as const
export type Gift = typeof GIFTS[number]
export const GIFT_BLURB: Record<Gift, string> = {
  gift_mercies: "Small Mercies: the leader answers members' requests themselves (a hand on a hurt, a steadying word, a turn in the weather).",
  gift_reading: 'Mind Reading: the leader senses the wants and worries of anyone near, members or not, and sees what they believe.',
  gift_push: "Mind Push: the leader nudges a doubter's thoughts, softening a closed mind one step at a time. It costs them sanity and can backfire.",
}

export const TREE: TreeNode[] = [
  { id: 'bless', name: 'Blessing', branch: 'Mercy', cost: 3, requires: [], power: 'bless', blurb: 'Bless a villager with a visible sign of favour.' },
  { id: 'heal', name: 'Healing', branch: 'Mercy', cost: 4, requires: ['bless'], power: 'heal', blurb: 'Fully heal a villager.' },
  { id: 'resurrect', name: 'Resurrection', branch: 'Mercy', cost: 8, requires: ['heal'], power: 'resurrect', blurb: 'Call the dead back. The village will notice.' },

  { id: 'speak', name: 'Speak', branch: 'Voice', cost: 3, requires: [], power: 'speak', blurb: 'Open a direct conversation with a villager.' },
  { id: 'chorus', name: 'Chorus', branch: 'Voice', cost: 4, requires: ['speak'], power: 'whisper_all', blurb: 'Whisper to the entire town at once, not just one villager.' },
  { id: 'create_relic', name: 'Forbidden Relic', branch: 'Voice', cost: 4, requires: ['speak'], power: 'create_relic', blurb: 'Leave a relic of your own words on the map.' },
  { id: 'bless_relic', name: 'Sanctify', branch: 'Voice', cost: 5, requires: ['create_relic'], power: 'bless_relic', blurb: 'Bless a relic a villager made, and add your own words.' },

  { id: 'weather', name: 'Weather', branch: 'Wrath', cost: 3, requires: [], power: 'weather', blurb: 'Change the weather over the village.' },
  { id: 'smite', name: 'Smite', branch: 'Wrath', cost: 5, requires: ['weather'], power: 'smite', blurb: 'Strike a villager down.' },
  { id: 'manifest', name: 'Manifestation', branch: 'Wrath', cost: 7, requires: ['smite'], power: 'manifest', blurb: 'Show yourself over the village. Witnesses may not recover.' },

  { id: 'entity', name: 'The Binding', branch: 'Binding', cost: 12, requires: ['manifest'], power: 'entity', blurb: 'Allow the finished ritual to bring the Entity through, and let you command it.' },

  { id: 'reach1', name: 'Wider Reach', branch: 'Growth', cost: 3, requires: [], cap: 4, blurb: 'Hold 4 more invocations (14).' },
  { id: 'reach2', name: 'Deeper Well', branch: 'Growth', cost: 6, requires: ['reach1'], cap: 6, blurb: 'Hold 6 more invocations (20).' },
  { id: 'fervour', name: 'Fervour', branch: 'Growth', cost: 5, requires: ['reach1'], yield: 1, blurb: 'Each prayer to you gives one extra invocation.' },
  { id: 'tide', name: 'Slow Tide', branch: 'Growth', cost: 5, requires: ['fervour'], tide: 1, blurb: 'One invocation arrives at dawn while a cult lives.' },

  { id: 'gift_mercies', name: 'Small Mercies', branch: 'Hands', cost: 3, requires: [], blurb: GIFT_BLURB.gift_mercies },
  { id: 'gift_reading', name: 'Mind Reading', branch: 'Hands', cost: 4, requires: ['gift_mercies'], blurb: GIFT_BLURB.gift_reading },
  { id: 'gift_push', name: 'Mind Push', branch: 'Hands', cost: 6, requires: ['gift_reading'], blurb: GIFT_BLURB.gift_push },
]

const BY_ID = new Map(TREE.map((n) => [n.id, n]))
export const node = (id: string): TreeNode | undefined => BY_ID.get(id)

// The tree gates powers only when playing as the Cosmic Entity.
export const treeActive = (): boolean => getMode() === 'entity'

export function powerUnlocked(unlocked: ReadonlySet<string> | readonly string[], power: Power): boolean {
  if (!treeActive()) return true
  if (START_POWERS.includes(power)) return true
  const has = unlocked instanceof Set ? unlocked : new Set(unlocked)
  return TREE.some((n) => n.power === power && has.has(n.id))
}

const sum = (unlocked: readonly string[], key: 'cap' | 'yield' | 'tide'): number =>
  unlocked.reduce((s, id) => s + (BY_ID.get(id)?.[key] ?? 0), 0)

export const invocationCap = (unlocked: readonly string[]): number => BASE_CAP + (treeActive() ? sum(unlocked, 'cap') : 0)
export const prayerYield = (unlocked: readonly string[]): number => 1 + (treeActive() ? sum(unlocked, 'yield') : 0)
export const dawnTide = (unlocked: readonly string[]): number => (treeActive() ? sum(unlocked, 'tide') : 0)

export type NodeStatus = 'unlocked' | 'available' | 'unaffordable' | 'locked'

export function nodeStatus(n: TreeNode, unlocked: readonly string[], influence: number): NodeStatus {
  if (unlocked.includes(n.id)) return 'unlocked'
  if (!n.requires.every((r) => unlocked.includes(r))) return 'locked'
  return influence >= n.cost ? 'available' : 'unaffordable'
}

// How the cult's doings in the village turn into Influence. Returns 0 for events that are not a source.
export function influenceFor(event: { type: string; outcome: string; worldStateDelta: Record<string, unknown> }): number {
  if (event.worldStateDelta?.cultSacrifice === true) return event.outcome === 'death' ? 4 : 3
  switch (event.type) {
    case 'cult_formed': return 3
    case 'cult_shrine_built': return 2
    case 'religious_conversion': return 2
    case 'cult_devotion': return 2
    case 'cult_recruitment': return event.outcome === 'joined' || event.outcome === 'devotion_join' ? 2 : 0
    default: return 0
  }
}
