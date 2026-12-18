// What the village asked the model and what came of it, for the monitor's "Model calls" tab.
// The provider reports each request (see LMStudioProvider), the systems report when they had to do
// without an answer, and the game loop reports who is standing still waiting.

export type CallOutcome = 'ok' | 'timeout' | 'network' | 'http' | 'unreadable' | 'rejected' | 'error' | 'abandoned'

export interface Call {
  id: number
  t: number // game minute
  agent: string
  kind: string
  ms: number
  outcome: CallOutcome
  // things wrong with a reply, whether or not the game could still use it
  issues: string[]
  response: string
  prompt: string
  error?: string
}

export interface Tally {
  calls: number
  ok: number
  timeout: number
  network: number
  http: number
  unreadable: number
  rejected: number
  error: number
  abandoned: number // still unanswered when the watchdog gave up on it
  flawed: number // answered and used, but something was wrong with the reply
  retries: number
  gaveUp: number
  discarded: number
  fallbacks: number
  totalMs: number
  maxMs: number
  recent: number[] // latencies of the last calls, for median and 95th percentile
  waits: number // decisions that sat in the queue before being sent
  waitMs: number
  maxWaitMs: number
  promptTokens: number
  replyTokens: number
}

export interface Lock { t: number; seconds: number; waiting: number; broken: boolean }

// model time (ms) per category in this stretch, to see what the model is busy with as the village grows
export interface Bucket { t: number; calls: number; failed: number; fallbacks: number; ms: number; locks: number; cat?: Record<string, number> }

// What each query is for, so the load on the model can be read by purpose and not only by method name.
export const CATEGORIES = ['Villager decisions', 'Planning', 'Conversation', 'Narrative', 'Judgement and politics', 'Belief and cult', 'Investigation'] as const
export type Category = (typeof CATEGORIES)[number]
export const CATEGORY_OF: Record<string, Category> = {
  decide: 'Villager decisions', respondToDeity: 'Villager decisions', concludeObsession: 'Villager decisions',
  planDay: 'Planning',
  generateConversation: 'Conversation',
  writeArticle: 'Narrative', directIllustration: 'Narrative', narrateKeyMoment: 'Narrative', generateNarrativeText: 'Narrative', generatePoliticalEventText: 'Narrative', generateDailyPropheticClaim: 'Narrative',
  voteOnCourt: 'Judgement and politics', defendAtCourt: 'Judgement and politics', commentOnCourtOutcome: 'Judgement and politics', voteOnPolicy: 'Judgement and politics',
  formBelief: 'Belief and cult', classifyForbiddenKnowledge: 'Belief and cult', generateCultName: 'Belief and cult', generateCultScheme: 'Belief and cult', interpretDivineRevelation: 'Belief and cult', interpretExistentialReaction: 'Belief and cult',
  generateInvestigatorSuccessor: 'Investigation', generateInvestigatorCaseNote: 'Investigation',
}
export const categoryOf = (kind: string): Category => CATEGORY_OF[kind.split(' · ')[0]] ?? 'Villager decisions'

export const VILLAGE = 'The village'
export const FAILURES: CallOutcome[] = ['timeout', 'network', 'http', 'unreadable', 'rejected', 'error', 'abandoned']

const MAX_CALLS = 300
const SAVED_CALLS = 100
const MAX_RECENT = 100
const MAX_BUCKETS = 240
// long enough to fill the cause, short enough that the village save stays small
const KEEP_RESPONSE = 600
const KEEP_PROMPT = 1500

export const emptyTally = (): Tally => ({
  calls: 0, ok: 0, timeout: 0, network: 0, http: 0, unreadable: 0, rejected: 0, error: 0, abandoned: 0, flawed: 0,
  retries: 0, gaveUp: 0, discarded: 0, fallbacks: 0, totalMs: 0, maxMs: 0, recent: [], waits: 0, waitMs: 0, maxWaitMs: 0,
  promptTokens: 0, replyTokens: 0,
})

export interface PendingCall {
  agent: string
  kind: string
  label?: string // what a decision was for (its trigger), so the by-kind table can tell them apart
  started: number
  sent: boolean
  status: number
  content: string | null
  prompt: string
  finish: string
  issues: string[]
  usage: [number, number]
  done: boolean
}

const ACTION_KINDS = new Set(['decide', 'planDay'])
// actions whose target has to be a real person or place to mean anything
const AIMED = new Set(['move', 'talk', 'attack', 'steal', 'help', 'interrogate'])

export class LlmLog {
  // set by the game
  minute: () => number = () => 0
  // whether a named target exists in this village; null when the game has not said
  knownTarget: ((name: string) => boolean) | null = null
  actions: readonly string[] = []
  emotions: readonly string[] = []

  calls: Call[] = []
  agents: Record<string, Tally> = {}
  kinds: Record<string, Tally> = {}
  categories: Record<string, Tally> = {}
  answers: Record<string, Record<string, number>> = { action: {}, emotion: {}, choice: {} }
  issues: Record<string, number> = {}
  fallbackKinds: Record<string, number> = {}
  locks: Lock[] = []
  lockCount = 0
  nearLockCount = 0
  lockSeconds = 0
  buckets: Bucket[] = []
  private bucketMinutes = 60
  private nextId = 1
  private queuedAt = new Map<string, number>()
  private open = new Set<PendingCall>()
  private lock: Lock | null = null
  private near = false
  private lastTick = 0

  // ---- one request --------------------------------------------------------------------------
  begin(kind: string, agent: string): PendingCall {
    const pending: PendingCall = { agent, kind, started: performance.now(), sent: false, status: 0, content: null, prompt: '', finish: '', issues: [], usage: [0, 0], done: false }
    this.open.add(pending)
    return pending
  }

  // requests sent and not yet answered, longest first
  waitingNow(): { agent: string; kind: string; ms: number }[] {
    const now = performance.now()
    return [...this.open].filter((p) => p.sent).map((p) => ({ agent: p.agent, kind: p.kind, ms: now - p.started })).sort((a, b) => b.ms - a.ms)
  }

  end(pending: PendingCall, error?: unknown, as?: CallOutcome): void {
    this.open.delete(pending)
    if (pending.done || !pending.sent) return // already given up on, or the model was not reachable so nothing was asked
    pending.done = true
    const ms = performance.now() - pending.started
    const outcome = as ?? (error === undefined ? 'ok' : this.classify(pending, error))
    const issues = [...pending.issues, ...this.inspect(pending, outcome)]
    const call: Call = {
      id: this.nextId++, t: this.minute(), agent: pending.agent, kind: pending.kind, ms: Math.round(ms), outcome, issues,
      response: (pending.content ?? '').slice(0, KEEP_RESPONSE), prompt: pending.prompt.slice(-KEEP_PROMPT),
      ...(error === undefined ? {} : { error: String(error instanceof Error ? error.message : error).slice(0, 200) }),
    }
    this.calls.push(call)
    if (this.calls.length > MAX_CALLS) this.calls.shift()
    for (const issue of issues) this.issues[issue] = (this.issues[issue] ?? 0) + 1
    const category = categoryOf(pending.kind)
    for (const tally of [this.of(this.agents, pending.agent), this.of(this.kinds, pending.label ?? pending.kind), this.of(this.categories, category)]) {
      tally.calls++
      tally[outcome]++
      if (outcome === 'ok' && issues.length) tally.flawed++
      tally.totalMs += ms
      tally.maxMs = Math.max(tally.maxMs, ms)
      tally.recent.push(Math.round(ms))
      if (tally.recent.length > MAX_RECENT) tally.recent.shift()
      tally.promptTokens += pending.usage[0]
      tally.replyTokens += pending.usage[1]
    }
    const bucket = this.bucket()
    bucket.calls++
    bucket.ms += ms
    bucket.cat = bucket.cat ?? {}
    bucket.cat[category] = (bucket.cat[category] ?? 0) + ms
    if (outcome !== 'ok') bucket.failed++
  }

  private classify(pending: PendingCall, error: unknown): CallOutcome {
    const name = (error as { name?: string })?.name
    if (name === 'TimeoutError' || name === 'AbortError') return 'timeout'
    if (pending.status >= 400) return 'http'
    if (pending.status === 0) return 'network'
    if (pending.content === null) return 'error'
    return parse(pending.content) ? 'rejected' : 'unreadable'
  }

  // Looks the reply over for what the game silently repairs, ignores or replaces.
  private inspect(pending: PendingCall, outcome: CallOutcome): string[] {
    const content = pending.content
    if (content === null) return []
    const found: string[] = []
    if (!content.trim()) return ['empty reply']
    if (pending.finish === 'length') found.push('cut off at the token limit')
    const data = parse(content)
    if (!data) {
      if (outcome === 'ok' && content.includes('{')) found.push('broken JSON, repaired')
      return found
    }
    if (outcome !== 'ok') return found
    if (ACTION_KINDS.has(pending.kind)) {
      const blocks: unknown[] = pending.kind === 'decide' ? [data] : Array.isArray(data.blocks) ? data.blocks : []
      for (const raw of blocks) {
        const b = (Array.isArray(raw) ? { action: raw[2], target: raw[3], emotionalState: raw[4] } : raw) as Record<string, unknown>
        const action = String(b?.action ?? '').toLowerCase()
        const emotion = String(b?.emotionalState ?? '').toLowerCase()
        const known = this.actions.includes(action)
        const felt = this.emotions.includes(emotion)
        this.count('action', known ? action : 'not an action')
        this.count('emotion', felt ? emotion : 'not an emotion')
        if (!known) found.push('unknown action')
        if (!felt) found.push('unknown emotion')
        const target = typeof b?.target === 'string' ? b.target.trim() : ''
        if (AIMED.has(action) && target && this.knownTarget && !this.knownTarget(target)) found.push('target that does not exist')
      }
    }
    if (pending.kind === 'voteOnCourt' || pending.kind === 'voteOnPolicy') {
      const choice = String(data.choice ?? '').toLowerCase()
      const valid = pending.kind === 'voteOnCourt' ? ['absolve', 'exile', 'execute'] : ['support', 'oppose']
      this.count('choice', valid.includes(choice) ? choice : 'not a choice')
      if (!valid.includes(choice)) found.push('invalid vote')
    }
    return [...new Set(found)]
  }

  private count(group: string, value: string): void {
    const counts = (this.answers[group] ??= {})
    counts[value] = (counts[value] ?? 0) + 1
  }

  // ---- what the game did about it -----------------------------------------------------------
  retry(agent: string): void { this.of(this.agents, agent).retries++ }
  gaveUp(agent: string): void { this.of(this.agents, agent).gaveUp++ }
  discarded(agent: string): void { this.of(this.agents, agent).discarded++ }

  fallback(agent: string, what: string): void {
    this.of(this.agents, agent).fallbacks++
    this.fallbackKinds[what] = (this.fallbackKinds[what] ?? 0) + 1
    this.bucket().fallbacks++
  }

  queued(agent: string): void {
    if (!this.queuedAt.has(agent)) this.queuedAt.set(agent, performance.now())
  }

  dequeued(agent: string): void {
    const since = this.queuedAt.get(agent)
    if (since === undefined) return
    this.queuedAt.delete(agent)
    const ms = performance.now() - since
    const tally = this.of(this.agents, agent)
    tally.waits++
    tally.waitMs += ms
    tally.maxWaitMs = Math.max(tally.maxWaitMs, ms)
  }

  // Who is free to ask but has not been sent yet. Time spent queued behind an activity is not waiting
  // for the model, and a queue emptied by events is forgotten.
  syncQueued(ready: string[]): void {
    for (const agent of ready) this.queued(agent)
    for (const agent of this.queuedAt.keys()) if (!ready.includes(agent)) this.queuedAt.delete(agent)
  }

  forgetQueued(): void { this.queuedAt.clear() }

  // Called about once a second: how many of the villagers who could be asking are waiting for an answer.
  tick(waiting: number, askers: number): void {
    const now = performance.now()
    // a hidden tab stops the game, so a long gap is not time spent waiting
    const elapsed = this.lastTick ? Math.min(2, (now - this.lastTick) / 1000) : 0
    this.lastTick = now
    const locked = askers > 1 && waiting >= askers
    const near = askers > 1 && waiting >= Math.ceil(askers * 0.7)
    if (near && !this.near) this.nearLockCount++
    this.near = near
    if (!locked) { this.lock = null; return }
    if (this.lock) {
      this.lock.seconds += elapsed
      this.lock.waiting = Math.max(this.lock.waiting, waiting)
      this.lockSeconds += elapsed
      return
    }
    this.lock = { t: this.minute(), seconds: 0, waiting, broken: false }
    this.locks.push(this.lock)
    if (this.locks.length > 50) this.locks.shift()
    this.lockCount++
    this.bucket().locks++
  }

  // the watchdog had to step in
  broke(): void {
    for (const pending of [...this.open]) this.end(pending, undefined, 'abandoned')
    if (this.lock) this.lock.broken = true
    this.lock = null
    this.near = false
  }

  get lockedNow(): boolean { return this.lock !== null }

  // ---- figures ------------------------------------------------------------------------------
  total(): Tally {
    const sum = emptyTally()
    for (const tally of Object.values(this.agents)) {
      for (const key of Object.keys(sum) as (keyof Tally)[]) {
        if (key === 'recent') sum.recent.push(...tally.recent)
        else if (key === 'maxMs' || key === 'maxWaitMs') sum[key] = Math.max(sum[key], tally[key])
        else sum[key] += tally[key]
      }
    }
    return sum
  }

  private of(map: Record<string, Tally>, key: string): Tally {
    return (map[key] ??= emptyTally())
  }

  private bucket(): Bucket {
    const t = Math.floor(this.minute() / this.bucketMinutes) * this.bucketMinutes
    let last = this.buckets[this.buckets.length - 1]
    if (last && last.t >= t) return last
    last = { t, calls: 0, failed: 0, fallbacks: 0, ms: 0, locks: 0 }
    this.buckets.push(last)
    if (this.buckets.length > MAX_BUCKETS) this.coarsen()
    return this.buckets[this.buckets.length - 1]
  }

  private coarsen(): void {
    this.bucketMinutes *= 2
    const merged: Bucket[] = []
    for (const b of this.buckets) {
      const t = Math.floor(b.t / this.bucketMinutes) * this.bucketMinutes
      const into = merged[merged.length - 1]
      if (into?.t !== t) merged.push({ ...b, t })
      else {
        for (const key of ['calls', 'failed', 'fallbacks', 'ms', 'locks'] as const) into[key] += b[key]
        for (const [c, v] of Object.entries(b.cat ?? {})) { into.cat = into.cat ?? {}; into.cat[c] = (into.cat[c] ?? 0) + v }
      }
    }
    this.buckets = merged
  }

  // ---- saving -------------------------------------------------------------------------------
  export(): Record<string, unknown> {
    return {
      calls: this.calls.slice(-SAVED_CALLS).map((c) => ({ ...c, prompt: '' })),
      agents: this.agents, kinds: this.kinds, categories: this.categories, answers: this.answers, issues: this.issues, fallbackKinds: this.fallbackKinds,
      locks: this.locks, lockCount: this.lockCount, nearLockCount: this.nearLockCount, lockSeconds: this.lockSeconds,
      buckets: this.buckets, bucketMinutes: this.bucketMinutes, nextId: this.nextId,
    }
  }

  restore(saved: any): void {
    this.calls = saved?.calls ?? []
    this.agents = saved?.agents ?? {}
    this.kinds = saved?.kinds ?? {}
    this.categories = saved?.categories ?? {}
    this.answers = saved?.answers ?? { action: {}, emotion: {}, choice: {} }
    this.issues = saved?.issues ?? {}
    this.fallbackKinds = saved?.fallbackKinds ?? {}
    this.locks = saved?.locks ?? []
    this.lockCount = saved?.lockCount ?? 0
    this.nearLockCount = saved?.nearLockCount ?? 0
    this.lockSeconds = saved?.lockSeconds ?? 0
    this.buckets = saved?.buckets ?? []
    this.bucketMinutes = saved?.bucketMinutes ?? 60
    this.nextId = saved?.nextId ?? 1
    this.lock = null
    this.near = false
    this.queuedAt.clear()
    this.open.clear()
  }
}

// The reply as JSON, if it is JSON as it stands (a code fence aside).
function parse(content: string): Record<string, unknown> | null {
  try {
    const data = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, ''))
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

export const llmLog = new LlmLog()
