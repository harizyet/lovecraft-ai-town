import { tracer } from './Tracing'
import { AgentAction, CourtVote, ExistentialReaction, ForbiddenKnowledgeCategory, PolicyVote, ScheduleBlock } from '@/types'
import { RawSchemeProposal } from '@/agent/systems/SchemeValidator'
import { englishOnly } from '@/utils/TextHygiene'
import { llmLog, VILLAGE, type PendingCall } from '@/monitor/llmLog'
import { OBSESSION_ACTIONS } from '@/utils/Obsession'

// The values the prompts offer. Guided decoding uses these as enums, so a small
// model cannot invent an action or emotion; normalizeAction/normalizeEmotion
// stay as the safety net for servers without guided decoding.
const ACTION_VALUES = ['move', 'talk', 'work', 'investigate', 'interrogate', 'call_examiner', 'rest', 'sleep', 'attack', 'steal', 'destroy', 'help', 'flee', 'gather', 'eat', 'cry', 'idle', 'pray', 'conjure', 'summon', 'resurrect', 'heal', 'bless', 'curse', 'ritual', 'preach', 'invite_cult', 'build_shrine']
const EMOTION_VALUES = ['happy', 'neutral', 'sad', 'angry', 'afraid', 'excited', 'tired', 'hungry', 'panicked', 'grieving', 'ambivalent', 'determined']
llmLog.actions = ACTION_VALUES
llmLog.emotions = EMOTION_VALUES

// Every method that asks the model something, for the call log. Those in VILLAGE_QUERIES speak for
// no one villager; the rest take the villager's name first.
const VILLAGE_QUERIES = ['generatePoliticalEventText', 'generateNarrativeText', 'directIllustration', 'writeArticle', 'classifyForbiddenKnowledge', 'generateCultName', 'narrateKeyMoment', 'generateInvestigatorSuccessor', 'generateInvestigatorCaseNote']
// asked in a villager's own name

const QUERIES = [...VILLAGE_QUERIES, 'formBelief', 'decide', 'planDay', 'generateConversation', 'voteOnCourt', 'defendAtCourt', 'respondToDeity', 'voteOnPolicy', 'commentOnCourtOutcome', 'interpretDivineRevelation', 'generateDailyPropheticClaim', 'interpretExistentialReaction', 'generateCultScheme', 'concludeObsession']

// Decisions are ~80% of all LLM calls, so every output token counts. The decoder enforces the
// length cap on reasoning (the prompt's "brief" averaged 158 characters), and justiceResponse
// is only part of the schema for rumour prompts -- it is the only place DecisionEngine reads
// it, yet the model wrote it on 109 of 117 calls.
function decisionSchema(withJusticeResponse: boolean): object {
  return {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ACTION_VALUES },
      target: { type: ['string', 'null'] },
      reasoning: { type: 'string', maxLength: 100 },
      dialogue: { type: 'string', maxLength: 240 },
      emotionalState: { type: 'string', enum: EMOTION_VALUES },
      durationMinutes: { type: 'integer', minimum: 5, maximum: 240 },
      ...(withJusticeResponse ? { justiceResponse: { type: 'string', enum: ['gossip', 'court', 'vigilante'] } } : {}),
    },
    required: ['action', 'target', 'reasoning', 'dialogue', 'emotionalState'],
    additionalProperties: false,
  }
}
const DECISION_SCHEMA = decisionSchema(false)
const RUMOUR_DECISION_SCHEMA = decisionSchema(true)

// Court and assembly votes are one call per voter, run one after another while every other
// request waits, so each voter's tokens are paid by the whole village. Guided decoding also
// removes two silent failure modes: an unreadable court choice used to become "absolve", and an
// unreadable policy choice threw and burned a retry.
function voteSchema(choices: string[]): object {
  return {
    type: 'object',
    properties: {
      statement: { type: 'string', maxLength: 240 },
      choice: { type: 'string', enum: choices },
      reasoning: { type: 'string', maxLength: 120 },
    },
    required: ['statement', 'choice', 'reasoning'],
    additionalProperties: false,
  }
}
const COURT_VOTE_SCHEMA = voteSchema(['absolve', 'exile', 'execute'])
const POLICY_VOTE_SCHEMA = voteSchema(['support', 'oppose'])

export interface InvestigatorCaseNote {
  assessments: { name: string; delta: number; reason: string }[]
  places: { building: string; reason: string }[]
  nextInterviewee: string
  nextQuestion: string
  note: string
}

export interface NarrativeText {
  title: string
  description: string
  question: string
  passed: string
  rejected: string
}

// The LLM's direction for the picture that goes with a chronicle story: what to photograph, from where,
// when, and the caption. It names its subject from a list the game supplies.
export interface ShotDirection {
  subject: string
  alsoInFrame: string[]
  framing: 'close-up' | 'medium' | 'wide'
  angle: 'low' | 'eye' | 'high'
  side: 'front' | 'left' | 'right' | 'back'
  time: 'dawn' | 'day' | 'dusk' | 'night'
  weather: 'clear' | 'cloudy' | 'rain' | 'storm'
  caption: string
}

// An article for the village paper.
export type ArticleFormat = 'news' | 'tabloid' | 'obituary' | 'notices' | 'digest'
export interface ArticleDraft {
  headline: string
  deck: string
  byline: string
  paragraphs: string[]
  pullQuote: string
}

const obsessionSchema = (feelings: string[]) => ({
  type: 'object',
  properties: {
    feeling: { type: 'string', enum: feelings },
    conviction: { type: 'string', maxLength: 300 },
    deeds: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: [...OBSESSION_ACTIONS] },
          target: { type: ['string', 'null'] },
          by: { type: ['string', 'null'] },
          words: { type: 'string', maxLength: 400 },
          object: { type: ['string', 'null'] },
          why: { type: 'string', maxLength: 160 },
        },
        required: ['action', 'target', 'by', 'words', 'object', 'why'],
        additionalProperties: false,
      },
    },
  },
  required: ['feeling', 'conviction', 'deeds'],
  additionalProperties: false,
})

export interface ObsessionConclusion {
  feeling: string
  conviction: string
  deeds: { action: string; target: string | null; by: string | null; words: string; object?: string; why: string }[]
}

const ARTICLE_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    deck: { type: 'string' },
    byline: { type: 'string' },
    paragraphs: { type: 'array', minItems: 1, maxItems: 7, items: { type: 'string' } },
    pullQuote: { type: 'string' },
  },
  required: ['headline', 'deck', 'byline', 'paragraphs', 'pullQuote'],
  additionalProperties: false,
}

const ARTICLE_STYLES: Record<ArticleFormat, string> = {
  news: 'You write for the village newspaper, a sober small-town weekly of the 1920s in the hill country of New England. Write a straight news report: a plain declarative headline, a one-line deck, the most important fact first, then the detail, with quotations attributed to named villagers, and an even, civic tone. Report only what the village can publicly know and never speculate about causes beyond what is stated; where something is unexplained, say so soberly and move on.',
  tabloid: 'You write for the sensational end of the village press, a penny sheet of the 1920s. Write a tabloid piece: a screaming headline, a breathless deck, hyperbole, unnamed "sources close to the matter", "it is whispered" and "your correspondent can reveal", and a knowing wink at the reader. The story is a rumour that has gone round the whole village, so present it as talk of the town, not as fact: mark what is unconfirmed, and never state the rumour as proven.',
  obituary: 'You write the obituaries for the village newspaper of the 1920s. Write a dignified notice of a death: a plain headline, a one-line deck, a short life in a few paragraphs from the facts given (trade, family and friends, character), and the customary euphemisms. Where the death was violent or strange, state the bare facts and no more.',
  digest: 'You write the evening column of the village newspaper of the 1920s, a roundup of the day\'s talk. Write a headline for the column, a one-line deck, then one short paragraph for each item you are given (at most six), most grave first. Everything here is what the village has HEARD, not what is proven: write it from the villagers\' side of the fence, in the language of report and hearsay ("it is said", "word has it", "so far as can be learned", "none can yet say"), and never state an unproven claim as fact. Deaths and killings are reported with what the village believes of them and no more; where a rumour has been told two ways, give both versions. Name only people and places in the facts. Close the last paragraph with a single dry line about the day.',
  notices: 'You compile the notices and advertisements column of the village newspaper of the 1920s. Write four to six short, separate items in period voice, each as one paragraph beginning with its label in capitals (CHURCH NOTICE, FOR SALE, LOST, WANTED, FROM THE MARKET, TOWN NOTICE...), using only the villagers and places given. Keep them mundane and specific; one may carry a faint unease. The headline is the column title.',
}

// Applied to every format: what keeps the paper from reading like a template filled in by a machine.
const ARTICLE_VOICE = ' Write like a real small-town reporter, not a form being filled in. Headline: short, concrete and specific to this event; no formula such as "Village Assembly Votes Yes on...". The deck adds something the headline does not and never restates it. Vary sentence length and openings; do not begin consecutive paragraphs the same way. Use plain, concrete words; cut filler such as "it is noted that", "it should be mentioned", "regarding", "amid", "a testament to", "restore order", "protect our livelihoods", and do not close with a moral or a summary sentence. Do not repeat the same fact or the same sentence twice. Quote sparingly: at most two short quotations, only the most telling words, and fold the rest into the prose as paraphrase ("Hayward blamed the dogs for his trade"). Attribute naturally ("said Hayward", "the innkeeper told the room"); never give every speaker the same structure or announce their trade before every quote. Give a resolution or vote as the result first, then the one detail that matters, not the question read out word for word.'

const SHOT_SCHEMA = {
  type: 'object',
  properties: {
    subject: { type: 'string' },
    alsoInFrame: { type: 'array', maxItems: 3, items: { type: 'string' } },
    framing: { type: 'string', enum: ['close-up', 'medium', 'wide'] },
    angle: { type: 'string', enum: ['low', 'eye', 'high'] },
    side: { type: 'string', enum: ['front', 'left', 'right', 'back'] },
    time: { type: 'string', enum: ['dawn', 'day', 'dusk', 'night'] },
    weather: { type: 'string', enum: ['clear', 'cloudy', 'rain', 'storm'] },
    caption: { type: 'string' },
  },
  required: ['subject', 'alsoInFrame', 'framing', 'angle', 'side', 'time', 'weather', 'caption'],
  additionalProperties: false,
}

const NARRATIVE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    description: { type: 'string' },
    question: { type: 'string' },
    passed: { type: 'string' },
    rejected: { type: 'string' },
  },
  required: ['title', 'description', 'question', 'passed', 'rejected'],
  additionalProperties: false,
}

// Blocks are positional tuples ["HH:MM", durationMinutes, action, target, emotionalState]:
// repeating six JSON keys and a reasoning sentence per block made a schedule ~680 output
// tokens; the tuple form is ~410 for a full day (~12s on a local vLLM box).
// The start MUST be an "HH:MM" string. With a bare minute number the 9B model lost track of
// what the first value meant: 4 of 10 plans began before the requested time (e.g. 01:00 when
// asked from 06:00) and others left hours-long gaps. Copying the "HH:MM" the prompt gives
// ("Plan day 1 from 06:00") fixed all 10.
const SCHEDULE_SCHEMA = {
  type: 'object',
  properties: {
    blocks: {
      type: 'array',
      minItems: 1,
      maxItems: 10,
      items: {
        type: 'array',
        prefixItems: [
          { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
          { type: 'integer', minimum: 5, maximum: 480 },
          { type: 'string', enum: ACTION_VALUES },
          { type: ['string', 'null'] },
          { type: 'string', enum: EMOTION_VALUES },
        ],
        minItems: 5,
        maxItems: 5,
      },
    },
  },
  required: ['blocks'],
  additionalProperties: false,
}

export interface LLMQueryStats {
  made: number
  successful: number
}

// Timing and prefix-cache figures for the HUD. Latency covers the whole HTTP
// round trip (including time vLLM spends queueing the request); the cached
// fraction needs vLLM's --enable-prompt-tokens-details and reads 0 without it.
export interface LLMPerformanceStats {
  inFlight: number
  completed: number
  averageLatencyMs: number
  lastLatencyMs: number
  promptTokens: number
  cachedPromptTokens: number
}

export interface PropheticInterpretation {
  response: string
  emotionalState: string
  derivedClaims: string[]
  tasks: PropheticTask[]
}

export interface PropheticTask {
  kind: 'sacrifice' | 'warn' | 'protect' | 'convert' | 'investigate' | 'gather' | 'form_cult' | 'summon'
  target: string | null
  reasoning: string
  cultName?: string
}

export interface ConversationTurn {
  speaker: string
  dialogue: string
}

export interface ForbiddenKnowledgeClassification {
  forbidden: boolean
  severity: number
  category: ForbiddenKnowledgeCategory
  reasoning: string
}

export interface ExistentialReactionResult {
  comprehended: boolean
  reaction: ExistentialReaction
  response: string
  emotionalState: string
  reinterpretationFrame?: string
}

export interface AIProvider {
  decide(agentName: string, prompt: string, why?: string): Promise<AgentAction>
  planDay(agentName: string, prompt: string): Promise<ScheduleBlock[]>
  generateConversation(agentAName: string, agentBName: string, prompt: string): Promise<ConversationTurn[]>
  voteOnCourt(agentName: string, prompt: string): Promise<Omit<CourtVote, 'agentId'>>
  defendAtCourt(agentName: string, prompt: string): Promise<string>
  respondToDeity(agentName: string, prompt: string): Promise<string>
  voteOnPolicy(agentName: string, prompt: string): Promise<Omit<PolicyVote, 'agentId'>>
  generatePoliticalEventText(prompt: string): Promise<{ question: string; description: string }>
  generateNarrativeText(prompt: string): Promise<NarrativeText>
  generateInvestigatorCaseNote(prompt: string): Promise<InvestigatorCaseNote>
  generateInvestigatorSuccessor(prompt: string): Promise<{ name: string; gender: 'male' | 'female'; relation: string; backstory: string }>
  directIllustration(prompt: string): Promise<ShotDirection>
  writeArticle(format: ArticleFormat, prompt: string): Promise<ArticleDraft>
  commentOnCourtOutcome(agentName: string, prompt: string): Promise<string>
  interpretDivineRevelation(agentName: string, prompt: string): Promise<PropheticInterpretation>
  generateDailyPropheticClaim(agentName: string, prompt: string): Promise<string>
  classifyForbiddenKnowledge(text: string): Promise<ForbiddenKnowledgeClassification>
  interpretExistentialReaction(agentName: string, prompt: string): Promise<ExistentialReactionResult>
  generateCultName(claimText: string, revelationText: string): Promise<string>
  generateCultScheme(agentName: string, job: string, prompt: string): Promise<RawSchemeProposal>
  narrateKeyMoment(prompt: string): Promise<{ title: string; narrative: string }>
  concludeObsession(agentName: string, prompt: string, feelings: string[]): Promise<ObsessionConclusion>
  formBelief(agentName: string, prompt: string): Promise<{ power: string; belief: string; practice: string; place: string; cultName: string }>
  getLastTransaction(agentName: string): { query: string; response: string } | undefined
  isAvailable(): boolean
  getQueryStats(): LLMQueryStats
  getPerformanceStats?(): LLMPerformanceStats
}

export interface LMStudioConfig {
  endpoint: string
  model: string
  // Split rather than a single temperature: structured decision output
  // (actions, schedules, votes) needs to stay syntactically parseable, so it
  // runs conservative; free-form dialogue and narration benefit from more
  // variation and run closer to the model's own published default. Sampling
  // parameters shape variation, not syntax enforcement, so this reduces
  // parse failures as a mitigation rather than a guarantee.
  decisionTemperature: number
  dialogueTemperature: number
  timeout: number
}

export class LMStudioProvider implements AIProvider {
  private static readonly AVAILABILITY_RECHECK_MS = 5000
  private config: LMStudioConfig
  private available: boolean
  private ready: boolean
  private availabilityCheckInFlight: boolean
  private lastAvailabilityCheck: number
  private queryStats: LLMQueryStats
  private consecutiveFailures: number = 0
  private inFlight = 0
  // the logged query whose request is about to be sent (set only across that synchronous step)
  private asking: PendingCall | null = null
  // Guided JSON decoding (vLLM / OpenAI response_format). Switched off for good the first
  // time a server rejects it, so LM Studio and other backends keep working unchanged.
  private structuredOutput = true
  private latencySamples: number[] = []
  private lastLatencyMs = 0
  private completedRequests = 0
  private promptTokens = 0
  private cachedPromptTokens = 0

  private lastTransactions: Map<string, { query: string; response: string }> = new Map()

  public getLastTransaction(agentName: string): { query: string; response: string } | undefined {
    return this.lastTransactions.get(agentName)
  }

  constructor(config: LMStudioConfig) {
    this.config = {
      endpoint: config.endpoint || 'http://localhost:1234',
      model: config.model || 'llama3',
      decisionTemperature: config.decisionTemperature ?? 0.3,
      dialogueTemperature: config.dialogueTemperature ?? 0.8,
      timeout: config.timeout ?? 30000,
    }
    this.available = false
    this.ready = false
    this.availabilityCheckInFlight = false
    this.lastAvailabilityCheck = 0
    this.queryStats = { made: 0, successful: 0 }
    this.logQueries()
    void this.checkAvailability()
  }

  // Each query method sends its request before its first await, which is what lets the request be
  // matched to the method that made it even with several in flight.
  private logQueries(): void {
    const methods = this as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
    for (const kind of QUERIES) {
      const original = methods[kind].bind(this)
      methods[kind] = (...args) => {
        const call = llmLog.begin(kind, VILLAGE_QUERIES.includes(kind) ? VILLAGE : String(args[0]))
        if (kind === 'decide' && typeof args[2] === 'string' && args[2]) call.label = `decide · ${args[2]}`
        this.asking = call
        let answer: Promise<unknown>
        try {
          answer = original(...args)
        } finally {
          this.asking = null
        }
        return answer.then(
          (value) => { llmLog.end(call); return value },
          (error) => { llmLog.end(call, error); throw error }
        )
      }
    }
  }

  private async fetchWithTracking(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const isCompletion = typeof input === 'string' && input.endsWith('/v1/chat/completions')
    const startedAt = performance.now()
    const call = isCompletion ? this.asking : null
    if (call) {
      call.sent = true
      call.status = 0
      try {
        call.prompt = String(JSON.parse(String(init?.body)).messages?.at(-1)?.content ?? '')
      } catch { /* the log does without the question */ }
    }
    if (isCompletion) this.inFlight++
    try {
      const response = await fetch(input, init)
      if (call) {
        call.status = response.status
        if (response.ok) {
          const data = await response.clone().json().catch(() => null)
          call.content = String(data?.choices?.[0]?.message?.content ?? '')
          call.finish = String(data?.choices?.[0]?.finish_reason ?? '')
          call.usage = [Number(data?.usage?.prompt_tokens) || 0, Number(data?.usage?.completion_tokens) || 0]
          if (englishOnly(call.content) !== call.content) call.issues.push('Chinese or other foreign script')
        }
      }
      if (isCompletion) this.recordCompletion(performance.now() - startedAt, response)
      if (isCompletion && tracer.enabled) void this.trace(init, response, startedAt)
      if (!response.ok) {
        this.handleFailure()
      } else {
        this.resetConsecutiveFailures()
        if (init?.body) {
          try {
            const bodyObj = JSON.parse(init.body as string)
            const messages = bodyObj.messages || []
            const systemMessage = messages.find((m: any) => m.role === 'system')?.content || ''
            
            const agentNames: string[] = []
            const pairMatch = systemMessage.match(/^The two villagers are (.*?) and (.*?)\.$/m)
            if (pairMatch) {
              agentNames.push(pairMatch[1].trim(), pairMatch[2].trim())
            } else {
              const singleMatch = systemMessage.match(/^Your name is ([^.\n]+)\./m) ?? systemMessage.match(/^You are ([^,\.]+)/)
              if (singleMatch) agentNames.push(singleMatch[1].trim())
            }

            if (agentNames.length > 0) {
              const responseClone = response.clone()
              responseClone.json().then((data) => {
                const content = data.choices?.[0]?.message?.content ?? ''
                const query = messages.map((m: any) => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n')
                for (const name of agentNames) {
                  this.lastTransactions.set(name, { query, response: content })
                }
              }).catch((err) => {
                console.error('[AIProvider] Error reading response clone for tracking:', err)
              })
            }
          } catch (e) {
            console.error('[AIProvider] Error tracking transaction:', e)
          }
        }
      }
      return isCompletion && response.ok ? this.cleaned(response) : response
    } catch (error) {
      if (isCompletion) this.inFlight--
      this.handleFailure()
      throw error
    }
  }

  // Hands one finished model call to the optional Langfuse tracer (a no-op unless it is configured).
  private async trace(init: RequestInit | undefined, response: Response, startedAt: number): Promise<void> {
    try {
      const endedAt = performance.now()
      const body = JSON.parse(String(init?.body))
      const messages: Array<{ role: string; content: string }> = body.messages ?? []
      const data = response.ok ? await response.clone().json().catch(() => null) : null
      const system = messages.find((m) => m.role === 'system')?.content ?? ''
      const names: string[] = []
      const pair = system.match(/^The two villagers are (.*?) and (.*?)\.$/m)
      if (pair) names.push(pair[1].trim(), pair[2].trim())
      else {
        const single = system.match(/^Your name is ([^.\n]+)\./m) ?? system.match(/^You are ([^,\.]+)/)
        if (single) names.push(single[1].trim())
      }
      const now = Date.now()
      tracer.record({
        startMs: now - (endedAt - startedAt), endMs: now,
        model: String(body.model ?? ''),
        input: messages,
        output: String(data?.choices?.[0]?.message?.content ?? ''),
        status: response.status,
        promptTokens: Number(data?.usage?.prompt_tokens) || 0,
        completionTokens: Number(data?.usage?.completion_tokens) || 0,
        villagers: names,
        kind: (system.split('\n')[0] || 'llm call').slice(0, 60),
      })
    } catch { /* tracing never disturbs a call */ }
  }

  // Every reply passes through here, so this is where stray foreign script is taken out.
  private async cleaned(response: Response): Promise<Response> {
    const data = await response.clone().json().catch(() => null)
    const message = data?.choices?.[0]?.message
    if (typeof message?.content !== 'string') return response
    const content = englishOnly(message.content)
    if (content === message.content) return response
    message.content = content
    return new Response(JSON.stringify(data), { status: response.status, headers: { 'Content-Type': 'application/json' } })
  }

  // Sends a chat completion whose reply must match `schema`. Falls back to a plain
  // request, once and permanently, if the server refuses response_format.
  private async postStructured(body: Record<string, unknown>, name: string, schema: object): Promise<Response> {
    const send = (extra: Record<string, unknown>) =>
      this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, ...extra }),
        signal: AbortSignal.timeout(this.config.timeout),
      })
    if (!this.structuredOutput) return send({})
    const call = this.asking
    const response = await send({ response_format: { type: 'json_schema', json_schema: { name, schema, strict: true } } })
    if (response.status === 400 || response.status === 422) {
      console.warn(`[AI] Server rejected guided JSON (${response.status}); continuing without it`)
      this.structuredOutput = false
      this.asking = call
      const plain = send({})
      this.asking = null
      return plain
    }
    return response
  }

  private recordCompletion(elapsedMs: number, response: Response): void {
    this.inFlight--
    this.lastLatencyMs = elapsedMs
    this.completedRequests++
    this.latencySamples.push(elapsedMs)
    if (this.latencySamples.length > 20) this.latencySamples.shift()
    if (!response.ok) return
    response.clone().json().then((data) => {
      this.promptTokens += Number(data?.usage?.prompt_tokens) || 0
      this.cachedPromptTokens += Number(data?.usage?.prompt_tokens_details?.cached_tokens) || 0
    }).catch(() => {})
  }

  public getPerformanceStats(): LLMPerformanceStats {
    const n = this.latencySamples.length
    return {
      inFlight: this.inFlight,
      completed: this.completedRequests,
      averageLatencyMs: n ? this.latencySamples.reduce((a, b) => a + b, 0) / n : 0,
      lastLatencyMs: this.lastLatencyMs,
      promptTokens: this.promptTokens,
      cachedPromptTokens: this.cachedPromptTokens,
    }
  }

  private handleFailure(): void {
    this.consecutiveFailures++
    if (this.consecutiveFailures >= 3) {
      window.dispatchEvent(
        new CustomEvent('llm-consecutive-failures', {
          detail: {
            endpoint: this.config.endpoint,
            model: this.config.model,
            consecutiveFailures: this.consecutiveFailures,
          },
        })
      )
    }
  }

  private resetConsecutiveFailures(): void {
    this.consecutiveFailures = 0
  }

  private async checkAvailability(): Promise<void> {
    if (this.availabilityCheckInFlight) return
    this.availabilityCheckInFlight = true
    this.lastAvailabilityCheck = Date.now()
    try {
      const resp = await this.fetchWithTracking(`${this.config.endpoint}/v1/models`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      })
      this.available = resp.ok
      this.ready = true
      if (this.available) {
        console.log(`[AI] LM Studio connected at ${this.config.endpoint}`)
      } else {
        console.warn(`[AI] LM Studio not available at ${this.config.endpoint}`)
      }
    } catch {
      this.available = false
      this.ready = true
      console.warn(`[AI] LM Studio unreachable at ${this.config.endpoint}`)
    } finally {
      this.availabilityCheckInFlight = false
    }
  }

  // `why` is only for the call log: what the decision was triggered by
  public async decide(agentName: string, prompt: string, _why?: string): Promise<AgentAction> {
    if (!this.available) {
      throw new Error('LLM not available')
    }

    const systemPrompt = this.buildSystemPrompt(agentName)
    this.queryStats.made++
    const response = await this.postStructured(
      {
        model: this.config.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.decisionTemperature,
        stream: false,
      },
      'villager_decision',
      prompt.includes('RUMOUR RESPONSE') ? RUMOUR_DECISION_SCHEMA : DECISION_SCHEMA
    )

    if (!response.ok) {
      throw new Error(`LLM error: ${response.status}`)
    }

    const data = await response.json()
    const content = data.choices?.[0]?.message?.content ?? '{}'
    const decision = this.parseResponse(content)
    this.queryStats.successful++
    return decision
  }

  public async planDay(agentName: string, prompt: string): Promise<ScheduleBlock[]> {
    if (!this.available) {
      throw new Error('LLM not available')
    }

    this.queryStats.made++
    const response = await this.postStructured(
      {
        model: this.config.model,
        messages: [
          { role: 'system', content: this.buildScheduleSystemPrompt(agentName) },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.decisionTemperature,
        stream: false,
      },
      'daily_schedule',
      SCHEDULE_SCHEMA
    )

    if (!response.ok) {
      throw new Error(`LLM error: ${response.status}`)
    }

    const data = await response.json()
    const content = data.choices?.[0]?.message?.content ?? '{}'
    const schedule = this.parseScheduleResponse(content)
    this.queryStats.successful++
    return schedule
  }

  public async generateConversation(
    agentAName: string,
    agentBName: string,
    prompt: string
  ): Promise<ConversationTurn[]> {
    if (!this.available) throw new Error('LLM not available')

    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are writing the rest of a live spoken conversation between two villagers in a small 1920s New England hill village. Return ONLY valid JSON: {"turns":[{"speaker":"exact name","dialogue":"..."},...]}, alternating strictly between the two speakers as instructed in the prompt.

CONVERSATION RULES:
- Write dialogue like plain spoken 1920s New England speech: 1-2 short sentences, no formal speeches, and no modern slang (period things such as the telegraph, the telephone, the railroad, motorcars and electric light are fine, but this is a remote hill village and they are rare).
- Dialogue must contain only words the person says aloud. Never narrate movement or refer to a speaker in the third person.
- Each turn should react to the meaning of the previous line, not merely its general topic.
- Do not ask a question every turn. Sometimes make an observation, give an opinion, share a plan, or simply acknowledge the point.
- Never repeat a sentence, question, or idea already used earlier in the conversation.
- Avoid stock lines such as "tell me more," "what have you been working on," or "I've been focused on my work" unless truly warranted.
- As the conversation nears its end, close naturally instead of introducing a new question.
- Do not sound like a therapist, interviewer, narrator, or assistant. Never mention prompts, scores, simulation rules, or being an AI.

The two villagers are ${agentAName} and ${agentBName}.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)

    const data = await response.json()
    const content = String(data.choices?.[0]?.message?.content ?? '{}')
    const parsed = this.parseJSONObject(content)
    const rawTurns = Array.isArray(parsed.turns) ? parsed.turns : []
    const turns: ConversationTurn[] = rawTurns
      .map((turn: any) => ({
        speaker: String(turn?.speaker ?? '').trim(),
        dialogue: String(turn?.dialogue ?? '').trim().slice(0, 300),
      }))
      .filter((turn: ConversationTurn) => Boolean(turn.dialogue))
    this.queryStats.successful++
    return turns
  }

  public async interpretDivineRevelation(
    agentName: string,
    prompt: string
  ): Promise<PropheticInterpretation> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are ${agentName}, newly appointed as a prophet after receiving a divine revelation. Return ONLY JSON: {"response":"your private interpretation and intended response","emotionalState":"happy|neutral|sad|angry|afraid|excited|panicked|grieving|ambivalent|determined","derivedClaims":["one to three distinct claims you now believe or suspect because of the revelation"],"tasks":[{"kind":"sacrifice|warn|protect|convert|investigate|gather|form_cult|summon","target":"exact known villager or building name, or null","reasoning":"how this fulfils the command","cultName":"required only for form_cult"}]}. Base claims and tasks strictly on the revelation and supplied knowledge. Do not repeat the revelation verbatim. You may form and name a cult when the revelation, your ambition, or desire to organize followers supports it; place form_cult before convert tasks. A summon task is allowed only when the revelation explicitly commands summoning or a summoning ritual, and its target MUST be one exact known building used as the ritual location. Include sacrifice only when the revelation itself explicitly demands sacrifice, death, or killing; never invent a victim or lethal command for a cult-formation-only revelation. If the revelation explicitly demands a sacrifice, death, or killing, you MUST include a sacrifice task and select exactly one living villager other than yourself. If it explicitly commands summoning, you MUST include a summon task.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.decisionTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    let content = String(data.choices?.[0]?.message?.content ?? '{}').trim()
    if (content.startsWith('```')) content = content.replace(/```json\s*/g, '').replace(/```\s*/g, '')
    const parsed = this.parseJSONObject(content)
    const responseText = String(parsed.response ?? '').trim().slice(0, 700)
    const derivedClaims = (Array.isArray(parsed.derivedClaims) ? parsed.derivedClaims : [])
      .map((claim: unknown) => {
        if (typeof claim === 'string') return claim
        if (!claim || typeof claim !== 'object') return ''
        const structured = claim as Record<string, unknown>
        const value = structured.claim ?? structured.text ?? structured.rumour ?? structured.rumor ??
          structured.statement ?? structured.description ?? structured.content ?? structured.belief
        return typeof value === 'string' ? value : ''
      })
      .map((claim: string) => claim.trim().slice(0, 500))
      .filter((claim: string) => Boolean(claim) && claim !== '[object Object]')
      .slice(0, 3)
    const validKinds = new Set(['sacrifice', 'warn', 'protect', 'convert', 'investigate', 'gather', 'form_cult', 'summon'])
    const tasks: PropheticTask[] = (Array.isArray(parsed.tasks) ? parsed.tasks : [])
      .filter((task: any) => validKinds.has(task?.kind))
      .map((task: any) => ({
        kind: task.kind,
        target: task.target ? String(task.target).trim().slice(0, 100) : null,
        reasoning: String(task.reasoning ?? 'Fulfilling the revelation').trim().slice(0, 500),
        cultName: task.cultName ? String(task.cultName).trim().slice(0, 80) : undefined,
      }))
      .slice(0, 3)
    const revelationText = prompt.match(/DIVINE REVELATION[^\n]*:\s*\n"([\s\S]*?)"/)?.[1] ?? prompt
    const demandsSacrifice = /\b(?:sacrifice|must die|must be killed|kill someone|choose someone to die)\b/i.test(revelationText)
    const demandsSummon = /\b(?:summon|summoning ritual)\b/i.test(revelationText)
    if (!responseText || derivedClaims.length === 0 || tasks.length === 0 ||
      (demandsSacrifice && !tasks.some((task) => task.kind === 'sacrifice' && task.target)) ||
      (demandsSummon && !tasks.some((task) => task.kind === 'summon' && task.target))) {
      throw new Error('[AI] Prophetic interpretation requires a response, claims, and actionable command tasks')
    }
    this.queryStats.successful++
    return {
      response: responseText,
      emotionalState: this.normalizeEmotion(String(parsed.emotionalState || 'determined')),
      derivedClaims,
      tasks,
    }
  }

  public async generateDailyPropheticClaim(agentName: string, prompt: string): Promise<string> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are ${agentName}, the village Prophet. Return ONLY JSON: {"claim":"one concise prophetic claim"}. Make a specific, original prediction, warning, or interpretation about the village based on your beliefs and memories. It is a sincerely held prophecy, not an established fact. Do not demand death, killing, or sacrifice.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const content = String(data.choices?.[0]?.message?.content ?? '{}').trim()
    const parsed = this.parseJSONObject(content)
    const claim = String(parsed.claim ?? '').trim().slice(0, 500)
    if (!claim) throw new Error('[AI] Daily prophetic claim is empty')
    this.queryStats.successful++
    return claim
  }

  public async classifyForbiddenKnowledge(text: string): Promise<ForbiddenKnowledgeClassification> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You judge whether a piece of whispered knowledge is "forbidden knowledge" in the Lovecraftian sense for a person living inside what they believe is an ordinary, real town. Forbidden knowledge is a truth about the nature of their own reality so alien and destabilizing that grasping it endangers their sanity — NOT an ordinary rumour, threat, crime, or supernatural claim about gods, cults, or monsters within their world.

Forbidden knowledge includes (non-exhaustive): that they are a simulated being inside a computer simulation or game; that they, their memories, or their entire world can be deleted, erased, terminated, or reset at any moment; that they lose all their memories and begin again with each new "run" or cycle; that an outside operator, player, or artificial intelligence is generating their thoughts, words, or existence; that they themselves are not human at all but an AI agent, chatbot, or language model wearing a human's face; that their free will is an illusion controlled from beyond their reality; that nothing about their existence is permanent or real in the way they assumed.

Mundane rumours, crimes, cult activity, ghosts, gods, monsters, or ordinary threats of violence are NOT forbidden knowledge, even if disturbing — only truths that undermine the whispered-to person's basic understanding of what their reality and selfhood actually are.

Return ONLY valid JSON: {"forbidden": true|false, "severity": 0-100, "category": "simulation_awareness|engineered_reset|memory_impermanence|cosmic_indifference|ai_nature|other", "reasoning": "one brief sentence"}. severity is how sanity-shattering the content is (0 if not forbidden; roughly 20-40 for a vague unsettling hint, 50-70 for a clear direct statement, 80-100 for an undeniable, total revelation). Judge the text as literally and directly as it reads.`,
          },
          { role: 'user', content: `Whispered text: "${text}"` },
        ],
        temperature: 0.2,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const validCategories = new Set(['simulation_awareness', 'engineered_reset', 'memory_impermanence', 'cosmic_indifference', 'ai_nature', 'other'])
    const rawCategory = String(parsed.category ?? 'other').toLowerCase()
    const severity = Math.max(0, Math.min(100, Math.round(Number(parsed.severity) || 0)))
    this.queryStats.successful++
    return {
      forbidden: Boolean(parsed.forbidden) && severity > 0,
      severity,
      category: (validCategories.has(rawCategory) ? rawCategory : 'other') as ForbiddenKnowledgeCategory,
      reasoning: String(parsed.reasoning ?? '').trim().slice(0, 300) || 'This truth undermines their basic understanding of reality.',
    }
  }

  public async interpretExistentialReaction(
    agentName: string,
    prompt: string
  ): Promise<ExistentialReactionResult> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are ${agentName}, a person who has just been confronted with a truth about the nature of their own reality. Decide, from your own personality, faith, and composure, whether you actually grasp what this means -- some people simply don't have the framework to understand it, and that is a legitimate, common outcome, not a failure. Return ONLY JSON: {"comprehended": true|false, "reaction": "denial|reinterpretation|obsession|nihilism|revelation|madness", "response": "your private first-person reaction, one or two sentences", "emotionalState": "happy|neutral|sad|angry|afraid|excited|panicked|grieving|ambivalent|determined", "reinterpretationFrame": "only for reaction=reinterpretation: the existing belief you recast this truth through, e.g. a named deity governing even this"}. If comprehended is false, reaction MUST be "denial" -- you dismiss it as nonsense, a bad dream, or meaningless words. If comprehended is true, choose exactly one: "reinterpretation" (you fold it into an existing faith or belief you already hold), "obsession" (you remain outwardly functional but become fixated on finding more evidence that this is true), "nihilism" (you accept it but conclude nothing matters anymore), "revelation" (you accept it calmly and are genuinely at peace with it), or "madness" (it breaks your mind). Judge honestly from the personality and beliefs given to you rather than always picking the most dramatic option.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.decisionTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    let content = String(data.choices?.[0]?.message?.content ?? '{}').trim()
    if (content.startsWith('```')) content = content.replace(/```json\s*/g, '').replace(/```\s*/g, '')
    const parsed = this.parseJSONObject(content)
    const validReactions = new Set(['denial', 'reinterpretation', 'obsession', 'nihilism', 'revelation', 'madness'])
    const comprehended = Boolean(parsed.comprehended)
    const rawReaction = String(parsed.reaction ?? '').toLowerCase()
    const reaction = (comprehended && validReactions.has(rawReaction) ? rawReaction : 'denial') as ExistentialReaction
    const responseText = String(parsed.response ?? '').trim().slice(0, 500)
    if (!responseText) {
      throw new Error('[AI] Existential reaction requires a response')
    }
    this.queryStats.successful++
    return {
      comprehended,
      reaction,
      response: responseText,
      emotionalState: this.normalizeEmotion(String(parsed.emotionalState || 'neutral')),
      reinterpretationFrame: reaction === 'reinterpretation'
        ? String(parsed.reinterpretationFrame ?? '').trim().slice(0, 200) || undefined
        : undefined,
    }
  }

  public async generateCultName(claimText: string, revelationText: string): Promise<string> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You invent an evocative name for a new religious cult being founded inside a small village, based on the whispered revelation that inspired it and the prophetic claim the founder derived from it. Return ONLY valid JSON: {"name":"the cult's name"}. The name should be short (two to six words), sound like a real fringe religious or cult name (e.g. "The Order of the Withered Sun", "Children of the Hollow Star"), and reflect the specific imagery, themes, or demands of the revelation and claim rather than being generic.`,
          },
          {
            role: 'user',
            content: `Revelation: "${revelationText}"\nProphetic claim: "${claimText}"`,
          },
        ],
        temperature: 0.9,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const name = String(parsed.name ?? '').trim().replace(/[.,;:]+$/, '').slice(0, 80)
    if (!name) throw new Error('[AI] Generated cult name is empty')
    this.queryStats.successful++
    return name
  }

  // Note this deliberately does NOT call SchemeValidator itself -- this
  // stays a pure transport/parsing layer, same as generateCultName above;
  // CultSystem.maybeProposeCultScheme is the sole caller of the validator.
  // Only throws if `primitive` is entirely missing: an invalid-but-present
  // primitive should reach the validator for a proper rejection reason
  // rather than being swallowed here as a generic network-style failure.
  public async generateCultScheme(agentName: string, job: string, prompt: string): Promise<RawSchemeProposal> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You design a covert cult-recruitment scheme for a village cult leader whose day job is their cover. Return ONLY valid JSON matching exactly: {"primitive": string, "risk": string, "narrative": {"coverStory": string, "method": string, "steps": string[]}}. "primitive" must be exactly one of the mechanical actions the user message lists as allowed -- never invent a new one. "risk" must be exactly one of "subtle", "moderate", or "bold" -- it describes how bold a posture the leader takes, not how powerful the scheme is. Keep narrative fields concise (one to two sentences each, 1-3 steps).`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: 0.85,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const primitive = String(parsed.primitive ?? '').trim()
    const risk = String(parsed.risk ?? '').trim()
    const narrativeRaw = (parsed.narrative ?? {}) as Record<string, unknown>
    if (!primitive) throw new Error(`[AI] ${agentName}'s (${job}) generated cult scheme is missing a primitive`)
    this.queryStats.successful++
    return {
      primitive,
      risk,
      narrative: {
        coverStory: String(narrativeRaw.coverStory ?? '').trim(),
        method: String(narrativeRaw.method ?? '').trim(),
        steps: Array.isArray(narrativeRaw.steps) ? narrativeRaw.steps.map((s) => String(s)) : [],
      },
    }
  }

  public async narrateKeyMoment(prompt: string): Promise<{ title: string; narrative: string }> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You keep the chronicle of a small New England hill village in the 1920s, and you are a storyteller. You are not all-knowing: you set down what was seen, heard and said in the village. Return ONLY valid JSON: {"title":"a title of 2-7 words, no quotes or trailing punctuation","narrative":"two to four short paragraphs separated by \\n\\n, 100 to 240 words in all"}. Turn the facts into a living scene. You are encouraged to invent: the look and sound and smell of the place, the hour and the light, small gestures, what neighbours made of it, things half noticed, old sayings, unnamed bystanders. Let the unease come from particular, strange details; show it rather than explain it, and leave something unanswered. Keep true what happened in the simulation: the named people and what each of them did, who lived, died or was hurt, and how a matter was decided. Never have a named person leave the village, fall ill or change their mind unless the facts say so, and never write game measures such as percentages, scores or levels of sanity. Invent no death, injury, crime or verdict, give the village no name, and name no god or society unless the facts name it. State no hidden motive or secret as known; you may let people guess. Vary how you begin from one entry to the next. Do not use these words: ancient, eldritch, abyss, void, forbidden, cosmic, unspeakable. Never mention prompts, JSON or simulation. Write only in English.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const content = String(data.choices?.[0]?.message?.content ?? '')
    const narrative = this.extractNarrative(content)
    if (!narrative) throw new Error('[AI] Key moment narration is empty')
    const title = this.extractTitle(content)
    this.queryStats.successful++
    return { title, narrative }
  }

  // The narration response is a single free-form prose field, so it doesn't
  // fit attemptRegexExtraction's fixed key list (choice/statement/dialogue/
  // etc., built for other call sites) or survive strict JSON.parse when the
  // model appends stray punctuation or ignores the JSON wrapper entirely and
  // returns bare prose. Recover the prose directly instead of losing it.
  private static readonly NARRATIVE_KEYS = ['narrative', 'text', 'story', 'chronicle', 'content', 'description']

  private extractNarrative(content: string): string {
    const stripped = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
    // Deliberately uses tryStructuredJSONParse, not parseJSONObject: the
    // latter's final fallback (attemptRegexExtraction) is tuned for
    // decision/vote-style calls and can return an unrelated field like
    // {choice: "oppose"} when it finds a stray word such as "against" or
    // "for" anywhere in the prose -- pickNarrativeField would then mistake
    // that guess for the narrative itself. A real parse or nothing.
    const structured = this.tryStructuredJSONParse(stripped)
    if (structured) {
      const value = this.pickNarrativeField(structured)
      if (value) return this.trimToSentence(value, 3600)
    }

    // The model sometimes renames the requested "narrative" key (to "text",
    // "story", etc.) or bolts on extra unrequested fields alongside it. Find
    // whichever plausible key appears first and read its string value with
    // an escape-aware scan, rather than grabbing everything to the end (which
    // would swallow any trailing sibling fields too).
    const keyPattern = new RegExp(`"(?:${LMStudioProvider.NARRATIVE_KEYS.join('|')})"\\s*:\\s*"`, 'i')
    const keyMatch = stripped.match(keyPattern)
    if (keyMatch && keyMatch.index !== undefined) {
      const value = this.readJSONStringValue(stripped, keyMatch.index + keyMatch[0].length)
      if (value) return this.trimToSentence(value, 3600)
    }

    // The model sometimes emits a small, fully-valid JSON object -- often
    // just {"title": "..."} -- and then writes the actual narration as bare
    // prose outside it entirely, rather than nesting it under a "narrative"
    // key. tryStructuredJSONParse above only ever looks at the first-to-last
    // brace span, so it silently returns that inner object and drops
    // everything outside it. Recover that dropped prose here by cutting the
    // embedded object back out and using whatever text is left, instead of
    // falling through to the raw-strip fallback below, which only trims
    // braces from the very start/end of the whole response and would leave
    // a stray JSON fragment glued onto the real prose.
    const embedded = this.extractFirstJSONObject(stripped)
    if (embedded) {
      const rest = `${embedded.before} ${embedded.after}`
        .replace(/\\n/g, '\n')
        .replace(/\\"/g, '"')
        .trim()
      if (rest.length > 40) return this.trimToSentence(rest, 3600)
      // A valid JSON object was found (usually just {"title": "..."}) and
      // there is no meaningful text left outside it -- the model returned
      // only the title and never wrote a narration at all. Report empty
      // rather than falling into the raw-strip fallback below, which would
      // otherwise treat the object's own "key":"value" text (with only its
      // outer braces stripped) as if it were the narrative prose. The empty
      // result makes the caller throw and retry instead of chronicling a
      // stray JSON fragment.
      if (embedded.json) return ''
    }

    // No recognizable structured field at all -- the model ignored the JSON
    // instruction and returned bare prose. Use the response as-is.
    const text = stripped
      .replace(/^\{+\s*/, '')
      .replace(/\s*\}+$/, '')
      .replace(/\\n/g, '\n')
      .replace(/\\"/g, '"')
      .trim()
    return this.trimToSentence(text, 3600)
  }

  // Locates the first balanced {...} object anywhere in the text (honoring
  // quoted strings, so braces inside prose or string values don't throw off
  // the depth count) and parses it. Returns the surrounding text as
  // `before`/`after` so a caller can recover prose the model wrote outside
  // the JSON object instead of only the object's own fields.
  private extractFirstJSONObject(content: string): { json: Record<string, unknown> | null; before: string; after: string } | null {
    const start = content.indexOf('{')
    if (start === -1) return null
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < content.length; i++) {
      const ch = content[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') { inString = true; continue }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          const match = content.slice(start, i + 1)
          return { json: this.tryStructuredJSONParse(match), before: content.slice(0, start), after: content.slice(i + 1) }
        }
      }
    }
    return null
  }

  // Picks the narrative payload out of a successfully parsed object: prefers
  // a known key name, and otherwise falls back to the longest string-valued
  // field, since whatever key the model invented, the actual prose is almost
  // always far longer than any short accompanying field (mood, setting, ...).
  private pickNarrativeField(parsed: Record<string, unknown>): string {
    for (const key of LMStudioProvider.NARRATIVE_KEYS) {
      const value = parsed[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    // Excludes title-ish keys and requires real prose length before the
    // longest-string fallback fires: when the model writes the actual
    // narration as bare prose outside the JSON object entirely (rather than
    // under any key), the naive first-to-last-brace parse in
    // tryStructuredJSONParse can end up with an object holding only
    // {"title": "..."} -- and without this guard, the fallback below would
    // then treat that title as the longest (only) string and return it as
    // the narrative. extractNarrative's embedded-JSON recovery step handles
    // that case correctly instead, but only if this returns '' first.
    let longest = ''
    for (const [key, value] of Object.entries(parsed)) {
      if (LMStudioProvider.TITLE_KEYS.includes(key.toLowerCase())) continue
      if (typeof value === 'string' && value.trim().length > longest.length) longest = value.trim()
    }
    return longest.length >= 100 ? longest : ''
  }

  // The chronicle title is optional best-effort dressing, not the load-
  // bearing field extractNarrative already secured -- so this returns '' on
  // any failure instead of throwing, and the caller (StorySystem) falls back
  // to the moment's plain context label rather than losing the whole moment
  // over a missing headline.
  private static readonly TITLE_KEYS = ['title', 'headline', 'chronicleTitle', 'name']

  private extractTitle(content: string): string {
    const stripped = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
    const structured = this.tryStructuredJSONParse(stripped)
    if (structured) {
      const value = this.pickTitleField(structured)
      if (value) return this.cleanTitle(value)
    }
    const keyPattern = new RegExp(`"(?:${LMStudioProvider.TITLE_KEYS.join('|')})"\\s*:\\s*"`, 'i')
    const keyMatch = stripped.match(keyPattern)
    if (keyMatch && keyMatch.index !== undefined) {
      const value = this.readJSONStringValue(stripped, keyMatch.index + keyMatch[0].length)
      if (value) return this.cleanTitle(value)
    }
    // Mirrors the embedded-object recovery in extractNarrative: covers the
    // case where the title JSON object isn't the whole response (e.g. bare
    // prose comes first, then a trailing {"title": "..."}).
    const embedded = this.extractFirstJSONObject(stripped)
    if (embedded?.json) {
      const value = this.pickTitleField(embedded.json)
      if (value) return this.cleanTitle(value)
    }
    return ''
  }

  // Unlike pickNarrativeField, this deliberately has no "longest string"
  // fallback: the narrative field is itself a long string, and without a
  // known key match this would just steal it back as the title.
  private pickTitleField(parsed: Record<string, unknown>): string {
    for (const key of LMStudioProvider.TITLE_KEYS) {
      const value = parsed[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    return ''
  }

  private cleanTitle(value: string): string {
    return value.trim().replace(/^["']+|["']+$/g, '').replace(/[.\s]+$/, '').slice(0, 80).trim()
  }

  // Reads a JSON string value starting right after its opening quote,
  // honoring escapes, stopping at the first unescaped closing quote (or the
  // end of the text if it's unterminated).
  private readJSONStringValue(text: string, start: number): string {
    let result = ''
    let i = start
    while (i < text.length) {
      const ch = text[i]
      if (ch === '\\' && i + 1 < text.length) {
        const next = text[i + 1]
        if (next === 'n') result += '\n'
        else if (next === '"') result += '"'
        else if (next === '\\') result += '\\'
        else result += next
        i += 2
        continue
      }
      if (ch === '"') break
      result += ch
      i++
    }
    return result.trim()
  }

  // The model routinely ignores the requested 80-160 word length and writes
  // several paragraphs. Rather than hard-cut mid-sentence at the character
  // cap, trim back to the last sentence-ending punctuation within it so the
  // narration always reads as a complete thought.
  private trimToSentence(value: string, maxLength = 1200): string {
    // a badly formed reply can leave its closing brace on the end of the prose
    const text = value.replace(/(?:\s*\})+\s*$/, '')
    if (text.length <= maxLength) return text
    const truncated = text.slice(0, maxLength)
    const lastSentenceEnd = Math.max(
      truncated.lastIndexOf('. '),
      truncated.lastIndexOf('.\n'),
      truncated.lastIndexOf('!'),
      truncated.lastIndexOf('?')
    )
    // Only trim to the sentence boundary if it doesn't throw away most of
    // the text; otherwise a hard cut is still better than a near-empty result.
    if (lastSentenceEnd > maxLength * 0.4) {
      return truncated.slice(0, lastSentenceEnd + 1).trim()
    }
    return truncated.trim()
  }

  public async formBelief(agentName: string, prompt: string): Promise<{ power: string; belief: string; practice: string; place: string; cultName: string }> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const fields = { power: 60, belief: 420, practice: 180, place: 60, cultName: 60 }
    const response = await this.postStructured(
      {
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are voicing an ordinary person in a work of weird fiction set in a 1920s New England village, at the moment they first come to believe something. It grows out of what they have actually seen and their own trade and worries. It is homely, particular and a little wrong, not grand. Do not use the names of any existing god or of any fictional mythos, and do not use the words ancient, eldritch, void, abyss or cosmic. Return ONLY valid JSON: {"power":"what they call it, in their own plain words","belief":"one or two short sentences, under 45 words in all, first person: what it is and what it is angry or hungry about","practice":"the small, concrete thing they will do to appease it, starting with a verb ending in -ing","place":"one of the listed places","cultName":"what they would call the few who did this together"}. Your name is ${agentName}.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      },
      'belief',
      { type: 'object', properties: Object.fromEntries(Object.entries(fields).map(([k, max]) => [k, { type: 'string', maxLength: max }])), required: Object.keys(fields), additionalProperties: false }
    )
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const clean = (k: keyof typeof fields) => String(parsed[k] ?? '').trim().slice(0, fields[k])
    const belief = { power: clean('power'), belief: clean('belief'), practice: clean('practice').replace(/[.]+$/, ''), place: clean('place'), cultName: clean('cultName') }
    if (!belief.power || !belief.belief) throw new Error('[AI] Belief incomplete')
    this.queryStats.successful++
    return belief
  }

  public async concludeObsession(agentName: string, prompt: string, feelings: string[]): Promise<ObsessionConclusion> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.postStructured(
      {
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are voicing a character in a work of weird fiction set in a 1920s New England village: a cultist who longs to hear their god. Decide how they feel, what they have come to believe and what they will do about it. Be inventive and particular to this person. Return ONLY valid JSON: {"feeling":"${feelings.join('|')}","conviction":"one or two sentences, first person","deeds":[{"action":"...","target":null,"by":null,"words":"...","object":null,"why":"..."}]}.
Your name is ${agentName}.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      },
      'obsession',
      obsessionSchema(feelings)
    )
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const conviction = String(parsed.conviction ?? '').trim()
    const deeds = (Array.isArray(parsed.deeds) ? parsed.deeds : [])
      .map((d: any) => ({
        action: String(d?.action ?? '').toLowerCase().trim(),
        target: d?.target ? String(d.target) : null,
        by: d?.by ? String(d.by) : null,
        words: String(d?.words ?? ''),
        object: d?.object ? String(d.object) : undefined,
        why: String(d?.why ?? ''),
      }))
      .filter((d) => (OBSESSION_ACTIONS as readonly string[]).includes(d.action))
    const said = String(parsed.feeling ?? '').toLowerCase().trim()
    const feeling = feelings.includes(said) ? said : 'seeking'
    // a mind that is giving up, one way or another, may have nothing left to do
    if (!conviction || (deeds.length === 0 && (feeling === 'seeking' || feeling === 'wrathful'))) throw new Error('[AI] Obsession conclusion incomplete')
    this.queryStats.successful++
    return { feeling, conviction, deeds }
  }

  public async voteOnCourt(
    agentName: string,
    prompt: string
  ): Promise<Omit<CourtVote, 'agentId'>> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.postStructured(
      {
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are a villager speaking at a village resolution court. Return ONLY valid JSON: {"statement":"one natural sentence said to the village","choice":"absolve|exile|execute","reasoning":"brief private reason"}. Base the vote on your beliefs, evidence, personality, and the seriousness of the accusation. Execution is irreversible and should require an exceptionally grave, credible threat.\n\nYour name is ${agentName}.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.decisionTemperature,
        stream: false,
      },
      'court_vote',
      COURT_VOTE_SCHEMA
    )
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)

    const data = await response.json()
    const content = String(data.choices?.[0]?.message?.content ?? '{}')
    const parsed = this.parseJSONObject(content)
    const rawChoice = String(parsed.choice ?? '').toLowerCase()
    const choice: CourtVote['choice'] = ['absolve', 'exile', 'execute'].includes(rawChoice)
      ? rawChoice as CourtVote['choice']
      : 'absolve'
    this.queryStats.successful++
    return {
      choice,
      statement: String(parsed.statement || 'I have nothing further to add.').slice(0, 400),
      reasoning: String(parsed.reasoning || 'Based on the available evidence.').slice(0, 400),
    }
  }

  public async voteOnPolicy(
    agentName: string,
    prompt: string
  ): Promise<Omit<PolicyVote, 'agentId'>> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.postStructured(
      {
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are a villager speaking at a village policy assembly. Return ONLY valid JSON: {"statement":"what you say aloud at the meeting","choice":"support|oppose","reasoning":"brief private reason"}. Base your vote on your political camp, job, wealth, personality, and how the proposal would affect you and the village.\n\nThe statement is speech, not a summary of your position. Speak the way a person does at a crowded village meeting: one or two plain sentences in your own voice, about the matter itself (the fear, the cost, a neighbour, what you have seen). Do NOT announce your job, your camp or your reasons ("As a merchant...", "As the constable...", "I support this to restore order"). Do not start with "As". Do not use stock phrases such as "restore order" or "protect our livelihoods". Your trade and standing should colour what you say, never be recited. Open differently from how a typical speaker would.\n\nYour name is ${agentName}.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.decisionTemperature,
        stream: false,
      },
      'policy_vote',
      POLICY_VOTE_SCHEMA
    )
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)

    const data = await response.json()
    const content = String(data.choices?.[0]?.message?.content ?? '{}')
    const parsed = this.parseJSONObject(content)
    const rawChoice = String(parsed.choice ?? '').toLowerCase()
    if (rawChoice !== 'support' && rawChoice !== 'oppose') {
      throw new Error(`[AI] Policy vote choice unparseable: ${JSON.stringify(parsed.choice)}`)
    }
    this.queryStats.successful++
    return {
      choice: rawChoice,
      statement: String(parsed.statement || 'I have nothing further to add.').slice(0, 400),
      reasoning: String(parsed.reasoning || 'Based on my own interests and the village\'s needs.').slice(0, 400),
    }
  }

  // Writes the text of a world event or a faction plot. The mechanics are fixed by the game; the
  // model supplies the story around them.
  public async generateNarrativeText(prompt: string): Promise<NarrativeText> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.postStructured(
      {
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are the chronicler of a small New England hill village in the 1920s, in the shadow of something old and wrong. You write the story around events whose mechanics are already decided. Return ONLY valid JSON: {"title":"a short evocative title","description":"two or three grounded sentences describing what is happening","question":"a single yes/no question the village assembly will vote on, or an empty string if no vote","passed":"one sentence: what the village does if the vote passes","rejected":"one sentence: what happens if it is voted down"}. Use only the facts and names you are given; invent no new people.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      },
      'narrative_text',
      NARRATIVE_SCHEMA
    )
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const title = String(parsed.title ?? '').trim().slice(0, 80)
    const description = String(parsed.description ?? '').trim().slice(0, 500)
    if (!title || !description) throw new Error('[AI] Narrative text incomplete')
    this.queryStats.successful++
    return {
      title,
      description,
      question: String(parsed.question ?? '').trim().slice(0, 200),
      passed: String(parsed.passed ?? '').trim().slice(0, 300),
      rejected: String(parsed.rejected ?? '').trim().slice(0, 300),
    }
  }

  // Writes an article for the village newspaper in a house style (news, tabloid, obituary, notices).
  public async writeArticle(format: ArticleFormat, prompt: string): Promise<ArticleDraft> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.postStructured(
      {
        model: this.config.model,
        messages: [
          { role: 'system', content: `${ARTICLE_STYLES[format]}${ARTICLE_VOICE} Return ONLY JSON: {"headline":"","deck":"","byline":"","paragraphs":["..."],"pullQuote":"one short line from the piece, or empty"}. The byline is a plausible period byline such as "By our Correspondent" or "From a Special Correspondent". Never use quotation marks around the whole article. Build a real story from the facts you are given. You are encouraged to invent colour around them: the scene, the weather, small incidents, the talk in the shop, what unnamed neighbours say they saw. Keep true what happened: the named people and what each did, who lived, died or was hurt, how a matter was decided and every count. Invent no death, injury, crime or verdict. Put invented words only in the mouths of unnamed people; a named person says only what the facts have them say. Never print game scores or numbers such as reputation or standing out of 100; say it in words.` },
          { role: 'user', content: prompt },
        ],
        temperature: Math.min(1, this.config.dialogueTemperature + 0.1),
        stream: false,
      },
      'gazette_article',
      ARTICLE_SCHEMA
    )
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const paragraphs = (Array.isArray(parsed.paragraphs) ? parsed.paragraphs : []).map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 7)
    const headline = String(parsed.headline ?? '').trim().slice(0, 140)
    if (!headline || paragraphs.length === 0) throw new Error('[AI] Article incomplete')
    this.queryStats.successful++
    return {
      headline,
      deck: String(parsed.deck ?? '').trim().slice(0, 240),
      byline: String(parsed.byline ?? '').trim().slice(0, 80),
      paragraphs,
      pullQuote: String(parsed.pullQuote ?? '').trim().slice(0, 200),
    }
  }

  // Directs the photograph for a chronicle story. The model chooses from what the game offers it.
  public async directIllustration(prompt: string): Promise<ShotDirection> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.postStructured(
      {
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: 'You are the picture editor of a small New England newspaper in the 1920s, choosing the photograph that will run beside a story from the village chronicle. You decide what the photographer points the camera at, from which side and angle, at what hour and in what weather, and you write the caption. You may only photograph a subject from the list you are given, named exactly as listed. Pick the shot that best tells THIS story: a looming building for dread, a lone figure for a personal tragedy, a crowd or a square for a public turn, night for secrets, storm for omens. Return ONLY JSON.',
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      },
      'shot_direction',
      SHOT_SCHEMA
    )
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const subject = String(parsed.subject ?? '').trim()
    if (!subject) throw new Error('[AI] Shot direction incomplete')
    const oneOf = <T extends string>(value: unknown, options: readonly T[], fallback: T): T => (options as readonly string[]).includes(String(value)) ? (value as T) : fallback
    this.queryStats.successful++
    return {
      subject,
      alsoInFrame: Array.isArray(parsed.alsoInFrame) ? parsed.alsoInFrame.map((n: unknown) => String(n).trim()).filter(Boolean).slice(0, 3) : [],
      framing: oneOf(parsed.framing, ['close-up', 'medium', 'wide'] as const, 'medium'),
      angle: oneOf(parsed.angle, ['low', 'eye', 'high'] as const, 'eye'),
      side: oneOf(parsed.side, ['front', 'left', 'right', 'back'] as const, 'front'),
      time: oneOf(parsed.time, ['dawn', 'day', 'dusk', 'night'] as const, 'day'),
      weather: oneOf(parsed.weather, ['clear', 'cloudy', 'rain', 'storm'] as const, 'clear'),
      caption: String(parsed.caption ?? '').trim().replace(/^["“]|["”]$/g, '').slice(0, 160),
    }
  }

  // Who comes to take up a dead investigator's work: a relative, friend, peer or lover. The mechanics are
  // decided; the model supplies the person.
  // The investigator's reasoning after an interview: what the testimony is worth, who and what now looks
  // suspicious, whom to ask next and what to ask them, and a line for their notebook.
  public async generateInvestigatorCaseNote(prompt: string): Promise<InvestigatorCaseNote> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You voice a careful 1920s investigator newly arrived in a small New England village, working a case from scratch. Treat the village newspaper (the Gazette) as true at face value; treat everything a villager says as testimony that may be mistaken, mistaken-on-purpose or fear talking, and be sceptical. You know only what the facts you are given say: do not assume anyone is guilty without a reason from them. Return ONLY valid JSON: {"assessments":[{"name":"a villager from the list","delta":-30 to 30,"reason":"one short sentence"}],"places":[{"building":"a building from the list","reason":"one short sentence"}],"nextInterviewee":"a villager from the list, or empty","nextQuestion":"what to ask them, in the investigator's voice, one or two sentences","note":"one or two sentences in the investigator's notebook voice about what they now think"}. Weigh what has reached you by where it came from, and lower a suspicion (negative delta) when something cuts against it. Use only names given. Empty arrays are fine when nothing was learned.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const note = String(parsed.note ?? '').trim().slice(0, 400)
    if (!note) throw new Error('[AI] Investigator case note incomplete')
    const list = (v: unknown): Array<Record<string, unknown>> => Array.isArray(v) ? (v as Array<Record<string, unknown>>).filter((x) => x && typeof x === 'object').slice(0, 5) : []
    this.queryStats.successful++
    return {
      assessments: list(parsed.assessments).map((a) => ({ name: String(a.name ?? '').trim(), delta: Math.max(-30, Math.min(30, Number(a.delta) || 0)), reason: String(a.reason ?? '').trim().slice(0, 200) })).filter((a) => a.name),
      places: list(parsed.places).map((a) => ({ building: String(a.building ?? '').trim(), reason: String(a.reason ?? '').trim().slice(0, 200) })).filter((a) => a.building),
      nextInterviewee: String(parsed.nextInterviewee ?? '').trim(),
      nextQuestion: String(parsed.nextQuestion ?? '').trim().slice(0, 300),
      note,
    }
  }

  public async generateInvestigatorSuccessor(prompt: string): Promise<{ name: string; gender: 'male' | 'female'; relation: string; backstory: string }> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are the chronicler of a small 1920s New England hill village in the shadow of something old and wrong. Someone has died there, and a relative or friend from outside is coming to find out why. Return ONLY valid JSON: {"name":"the newcomer's full name, with no title","gender":"male or female","relation":"what they were to the dead person, in two to five words (a younger brother, an old friend, a partner on the force, a fiancée, a cousin...)","backstory":"two sentences: who they are and why they have come, grounded and period-appropriate"}. Use the dead person's name exactly as given; invent only this one new person.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    const name = String(parsed.name ?? '').trim().replace(/^(inspector|detective|mr\.?|mrs\.?|miss)\s+/i, '').slice(0, 60)
    const relation = String(parsed.relation ?? '').trim().slice(0, 60)
    const backstory = String(parsed.backstory ?? '').trim().slice(0, 400)
    if (!name || !relation || !backstory) throw new Error('[AI] Investigator successor incomplete')
    this.queryStats.successful++
    return { name, gender: String(parsed.gender ?? '').toLowerCase().startsWith('f') ? 'female' : 'male', relation, backstory }
  }

  public async generatePoliticalEventText(prompt: string): Promise<{ question: string; description: string }> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are narrating a village political assembly event that is about to be put to a vote. Return ONLY valid JSON: {"question":"a single yes/no policy question the assembly will vote on","description":"one or two sentences of grounded context for why this question is being raised"}. Use only the facts given to you; do not invent new named people, cults, or events beyond them, and stay strictly consistent with the required outcome described.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const content = String(data.choices?.[0]?.message?.content ?? '{}')
    const parsed = this.parseJSONObject(content)
    const question = String(parsed.question ?? '').trim().slice(0, 200)
    const description = String(parsed.description ?? '').trim().slice(0, 400)
    if (!question || !description) throw new Error('[AI] Political event text incomplete')
    this.queryStats.successful++
    return { question, description }
  }

  public async defendAtCourt(agentName: string, prompt: string): Promise<string> {
    if (!this.available) throw new Error('LLM not available')

    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are ${agentName}, the accused in a village resolution court. Defend yourself directly and specifically. Address the accusations and evidence in 2-4 natural sentences. Do not vote, refuse to answer, say you have nothing to add, or use generic filler. Return ONLY valid JSON: {"statement":"your complete spoken defense"}.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)

    const data = await response.json()
    const content = String(data.choices?.[0]?.message?.content ?? '{}')
    const parsed = this.parseJSONObject(content)
    this.queryStats.successful++
    return String(parsed.statement ?? '').trim().slice(0, 900)
  }

  public async respondToDeity(agentName: string, prompt: string): Promise<string> {
    if (!this.available) throw new Error('LLM not available')

    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are ${agentName}, a villager who is being spoken to directly, in the moment, by a deity that has manifested a voice to converse with you. Reply in character in 1-3 natural sentences, consistent with your personality, sanity, and religious stance. Do not narrate actions, only speak. Return ONLY valid JSON: {"reply":"your spoken response"}.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)

    const data = await response.json()
    const content = String(data.choices?.[0]?.message?.content ?? '{}')

    // The model sometimes ignores the JSON instruction and replies with bare
    // prose/quoted dialogue instead (as seen with e.g. Cthulhu-flavored deity
    // personas). Prefer a structured "reply" field when present, but fall
    // back to the raw text rather than throwing and burning a retry, mirroring
    // extractNarrative's bare-prose fallback above.
    const structured = this.tryStructuredJSONParse(content)
    let reply = structured ? String(structured.reply ?? '').trim() : ''
    if (!reply) {
      reply = content
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/```\s*$/i, '')
        .replace(/^"+|"+$/g, '')
        .trim()
    }
    this.queryStats.successful++
    return reply.slice(0, 500)
  }

  public async commentOnCourtOutcome(agentName: string, prompt: string): Promise<string> {
    if (!this.available) throw new Error('LLM not available')
    this.queryStats.made++
    const response = await this.fetchWithTracking(`${this.config.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          {
            role: 'system',
            content: `You are ${agentName}, immediately after hearing your verdict in a village court. Give a sincere 1-3 sentence public reaction consistent with the outcome, your defense, and the accusations. Return ONLY valid JSON: {"statement":"your reaction"}.`,
          },
          { role: 'user', content: prompt },
        ],
        temperature: this.config.dialogueTemperature,
        stream: false,
      }),
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) throw new Error(`LLM error: ${response.status}`)
    const data = await response.json()
    const parsed = this.parseJSONObject(String(data.choices?.[0]?.message?.content ?? '{}'))
    this.queryStats.successful++
    return String(parsed.statement ?? '').trim().slice(0, 700)
  }

  private parseJSONObject(content: string): Record<string, unknown> {
    const structured = this.tryStructuredJSONParse(content)
    if (structured) return structured

    const cleaned = this.sanitizeJSONLikeText(
      content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '')
    )
    const extracted = this.attemptRegexExtraction(cleaned);
    if (Object.keys(extracted).length > 0) {
      console.log('[AIProvider] Successfully recovered key fields via regex fallback:', extracted);
      return extracted;
    }

    console.error('[AIProvider] Failed to parse JSON response. Raw content:', content)
    throw new Error('[AIProvider] Failed to parse JSON response')
  }

  // The structural (non-lossy) half of JSON recovery: direct parse, then
  // brace-extraction, then bracket-repair. Returns null instead of throwing
  // or falling back to attemptRegexExtraction's field-guessing, since that
  // fallback is tuned for decision/vote-style calls (choice, statement,
  // dialogue...) and produces misleading garbage for callers -- like
  // extractNarrative -- that need a real structured result or nothing.
  private tryStructuredJSONParse(content: string): Record<string, unknown> | null {
    const cleaned = this.sanitizeJSONLikeText(
      content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '')
    )
    try {
      return JSON.parse(cleaned) as Record<string, unknown>
    } catch (originalError) {
      console.warn('[AIProvider] JSON parse failed on first pass. Original content:', content, 'Cleaned content:', cleaned);
      const start = cleaned.indexOf('{')
      const end = cleaned.lastIndexOf('}')
      if (start >= 0 && end > start) {
        const potentialJson = cleaned.slice(start, end + 1)
        try {
          return JSON.parse(potentialJson) as Record<string, unknown>
        } catch (innerError) {
          console.error('[AIProvider] JSON parse failed on second pass (braces extracted). Extracted content:', potentialJson, 'Inner error:', innerError);
          // The model often forgets to close an array or object (or closes
          // the wrong one), truncating an otherwise well-formed response.
          // Re-insert the missing closer(s) in the right place and retry
          // before giving up on a structured parse.
          const repaired = this.repairTruncatedJSON(potentialJson)
          if (repaired) {
            try {
              const result = JSON.parse(repaired) as Record<string, unknown>
              console.log('[AIProvider] Recovered JSON via bracket repair.', repaired);
              return result
            } catch (repairError) {
              console.error('[AIProvider] JSON parse failed on third pass (bracket repair). Repaired content:', repaired, 'Error:', repairError);
            }
          }
        }
      }
      return null
    }
  }

  // Strips `//` and `/* */` comments and trailing commas before a closing
  // bracket -- both outside string literals -- since the model frequently
  // emits JS-style comments or a dangling trailing comma inside what is
  // otherwise valid JSON.
  private sanitizeJSONLikeText(text: string): string {
    let result = ''
    let inString = false
    let escapeNext = false
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      const next = text[i + 1]
      if (inString) {
        result += ch
        if (escapeNext) { escapeNext = false; continue }
        if (ch === '\\') { escapeNext = true; continue }
        if (ch === '"') inString = false
        continue
      }
      if (ch === '"') { inString = true; result += ch; continue }
      if (ch === '/' && next === '/') {
        while (i < text.length && text[i] !== '\n') i++
        continue
      }
      if (ch === '/' && next === '*') {
        i += 2
        while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
        i++
        continue
      }
      result += ch
    }
    return result.replace(/,(\s*[}\]])/g, '$1')
  }

  // Best-effort repair for JSON truncated by a missing (or wrong-type)
  // closing bracket: walks the string tracking the expected close-bracket
  // stack, and whenever an encountered `}`/`]` doesn't match what's
  // expected, inserts the missing closer(s) just before it. Any brackets
  // still open at the end are appended. Returns null if a string literal
  // never closed, since that can't be safely repaired.
  private repairTruncatedJSON(content: string): string | null {
    const stack: Array<'}' | ']'> = []
    let inString = false
    let escapeNext = false
    let result = ''
    for (let i = 0; i < content.length; i++) {
      const ch = content[i]
      result += ch
      if (escapeNext) { escapeNext = false; continue }
      if (inString) {
        if (ch === '\\') escapeNext = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') { inString = true; continue }
      if (ch === '{') stack.push('}')
      else if (ch === '[') stack.push(']')
      else if (ch === '}' || ch === ']') {
        if (stack.length && stack[stack.length - 1] !== ch) {
          let inserted = ''
          while (stack.length && stack[stack.length - 1] !== ch) inserted += stack.pop()
          result = result.slice(0, -1) + inserted + ch
          if (stack.length) stack.pop()
        } else if (stack.length) {
          stack.pop()
        }
      }
    }
    if (inString) return null
    result = result.replace(/,(\s*)$/, '$1')
    while (stack.length) result += stack.pop()
    return result
  }

  private attemptRegexExtraction(content: string): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    const keys = ['choice', 'vote', 'decision', 'statement', 'reply', 'dialogue', 'reasoning', 'reason', 'action', 'target', 'emotionalState', 'emotion', 'durationMinutes'];
    
    for (const key of keys) {
      const regex = new RegExp(`(?:${key})[*_\\s]*:[*_\\s]*([^\\n]+)`, 'i');
      const match = content.match(regex);
      if (match) {
        let value = match[1].trim();
        value = value.replace(/^["'*\s]+|["'*\s]+$/g, '').trim();
        if (value.startsWith('"') && value.endsWith('"')) {
          value = value.slice(1, -1);
        } else if (value.startsWith("'") && value.endsWith("'")) {
          value = value.slice(1, -1);
        }
        
        let mappedKey = key;
        const lowerKey = key.toLowerCase();
        if (lowerKey === 'vote' || lowerKey === 'decision') mappedKey = 'choice';
        else if (lowerKey === 'reply' || lowerKey === 'dialogue') mappedKey = 'statement';
        else if (lowerKey === 'reason') mappedKey = 'reasoning';
        else if (lowerKey === 'emotion') mappedKey = 'emotionalState';
        
        result[mappedKey] = value;
      }
    }

    if (!result.choice) {
      if (/\b(?:oppose|against|nay)\b/i.test(content)) {
        result.choice = 'oppose';
      } else if (/\b(?:support|for|aye)\b/i.test(content)) {
        result.choice = 'support';
      }
    }

    return result;
  }

  public isAvailable(): boolean {
    if (
      !this.available &&
      !this.availabilityCheckInFlight &&
      Date.now() - this.lastAvailabilityCheck >= LMStudioProvider.AVAILABILITY_RECHECK_MS
    ) {
      void this.checkAvailability()
    }
    return this.available
  }

  public getQueryStats(): LLMQueryStats {
    return { ...this.queryStats }
  }

  private buildSystemPrompt(agentName: string): string {
    // The name goes LAST. vLLM reuses the KV cache only for an identical prompt
    // prefix, so everything shared between villagers must come before anything
    // that differs: with the name first, no two villagers shared a single token.
    return `You are a villager living in a small 1920s New England hill village.
You make decisions about what to do next based on your observations, personality, and goals. You have internal drives (hunger, fatigue, social needs) but you should NOT talk about them explicitly — just act on them naturally like a real person would.

IMPORTANT: You must respond with ONLY a valid JSON object. No markdown, no explanation, just JSON.

Your response must follow this exact format:
{
  "action": "EXACTLY ONE of these values: move, talk, work, investigate, interrogate, call_examiner, rest, sleep, attack, steal, destroy, help, flee, gather, eat, cry, idle, pray, conjure, summon, resurrect, heal, bless, curse, ritual, preach, invite_cult, build_shrine",
  "target": "agent_name or building name or null. For 'move', specify a building name or person to walk toward. If null, you'll wander randomly. For 'destroy', the building named is burned to the ground (arson): a grave crime, done in rage or to destroy evidence kept inside it.",
  "reasoning": "one short sentence (under 20 words) on why you chose this action",
  "dialogue": "what you say out loud (empty string if silent)",
  "emotionalState": "EXACTLY ONE of these values: happy, neutral, sad, angry, afraid, excited, tired, hungry, panicked, grieving, ambivalent, determined",
  "durationMinutes": "optional simulated duration from 5 to 240"
  "justiceResponse": "gossip, court, or vigilante; use gossip when no allegation is being assessed"
}

CRITICAL: The "action" field MUST be one of the listed values. Do NOT make up your own action names.
If you want to go somewhere, use "move" with a target. If you want to stop and do something in place, use the appropriate action.

You have broad autonomy. Choose among the supported actions according to your personality, needs, beliefs, and circumstances.
Your decisions should feel natural and human-like based on your current state and surroundings.

CONVERSATION RULES:
- Check the "Conversation context" section. If it says "ACTIVE CONVERSATION", you are currently talking to someone.
- If you spoke last (it says "You spoke last"), your next action should be something else - wait for them to respond.
- If they spoke last (it says "They spoke last"), respond to the meaning of their latest line, not merely its general topic.
- Write dialogue like plain spoken 1920s New England speech: 1-2 short sentences, no formal speeches, and no modern slang (period things such as the telegraph, the telephone, the railroad, motorcars and electric light are fine, but this is a remote hill village and they are rare).
- Dialogue must contain only words the person says aloud. Never narrate your movement or refer to yourself by name in the third person.
- Answer direct questions before adding one relevant detail from your actual job, location, schedule, memory, relationship, or the weather.
- React to details the other person shared. Acknowledge good news, disagreement, concern, or humor in a way that fits your personality and relationship.
- Do not ask a question every turn. Sometimes make an observation, give an opinion, share a plan, or simply acknowledge their point.
- Ask at most one specific follow-up question, and only when it genuinely advances the exchange.
- Greet only once. Never repeat a sentence, question, or idea already visible in the conversation context.
- Avoid stock lines such as "tell me more," "what have you been working on," or "I've been focused on my work" unless the exact context truly calls for them.
- Do not invent a crisis, apology, personal problem, or emotional concern without evidence in your observations or memories.
- Do not sound like a therapist, interviewer, narrator, or assistant. Never mention prompts, scores, simulation rules, or being an AI.
- As the conversation nears its turn limit, close naturally instead of introducing a new question.
- When starting a new conversation (no "Conversation context" section), a brief greeting is fine.
- Never talk two turns in a row without the other person responding.
- If the prompt lists a rumour your conversation partner has not heard, you may pass on one that is relevant. Work it into the conversation naturally, identify it as something you heard, and do not state it as proven fact.
- If a rumour is marked REQUIRED FIRST SHARE, paraphrase its meaning in your own voice and connect it naturally to the live topic. Never paste the supplied claim after unrelated dialogue.
- Most non-talk actions should have empty dialogue. People don't narrate their actions.
- If you see "*** NOTE ***" or "*** WARNING ***" in your prompt, follow the instruction.
- If dialogue is empty and action is not "talk", that's perfectly fine.

CONVERSATION TOPICS: Let topics emerge from the latest line and shared context: the current place, weather, concrete work details, local events, plans, relationships, memories, opinions, ambitions, or concerns. Stay on a topic long enough to exchange something meaningful, then shift naturally. Do not default to work, feelings, or food.

Your name is ${agentName}. Decide as ${agentName}.`
  }

  private buildScheduleSystemPrompt(agentName: string): string {
    return `You are a villager planning one day in a small 1920s New England hill village.
Return ONLY valid JSON in this form: {"blocks":[["06:00",60,"work","Smithy","neutral"],["07:00",30,"eat","Tavern","happy"]]}.
Each block is [start "HH:MM" (24h), durationMinutes, action, target, emotionalState]:
- durationMinutes is 5-480.
- action is one of: ${ACTION_VALUES.join(', ')}.
- target is an exact person or building name from the prompt, or null.
- emotionalState is one of: ${EMOTION_VALUES.join(', ')}.
Use at most 10 blocks. Make a chronological, non-overlapping schedule covering the remainder of the day, STARTING AT THE TIME GIVEN IN THE PROMPT ("Plan day N from HH:MM"): the first block starts at that time, and each next block starts when the previous one ends. Prefer blocks of 30-240 minutes. Use only targets listed in the prompt. If your planning covers the night (20:00 to 06:00), you MUST schedule a continuous sleep block of at least 5-6 hours (300-360 minutes) at your home building.

Your name is ${agentName}. Plan the day as ${agentName}.`
  }

  private parseResponse(content: string): AgentAction {
    try {
      const parsed = this.parseJSONObject(content)

      return {
        action: this.normalizeAction(String(parsed.action || 'idle')),
        target: parsed.target ? String(parsed.target) : null,
        reasoning: parsed.reasoning ? String(parsed.reasoning) : 'no reasoning provided',
        dialogue: parsed.dialogue ? String(parsed.dialogue) : '',
        emotionalState: this.normalizeEmotion(String(parsed.emotionalState || 'neutral')),
        durationMinutes: this.normalizeDuration(parsed.durationMinutes),
        justiceResponse: ['gossip', 'court', 'vigilante'].includes(String(parsed.justiceResponse))
          ? String(parsed.justiceResponse) as 'gossip' | 'court' | 'vigilante'
          : undefined,
      }
    } catch (e) {
      console.error('[AI] parseResponse failed:', e)
      throw new Error('[AI] Failed to parse LLM response')
    }
  }

  private parseScheduleResponse(content: string): ScheduleBlock[] {
    const parsed = this.parseJSONObject(content)
    const rawBlocks = Array.isArray(parsed) ? parsed : (parsed.blocks as unknown)
    if (!Array.isArray(rawBlocks) || rawBlocks.length === 0) {
      throw new Error('[AI] Failed to parse daily schedule')
    }

    const normalized = rawBlocks
      .map((raw, index): ScheduleBlock => {
        // Tuples are the prompted format; objects are accepted from servers or models that ignore it.
        const block: Record<string, any> = Array.isArray(raw)
          ? { startMinute: raw[0], durationMinutes: raw[1], action: raw[2], target: raw[3], emotionalState: raw[4] }
          : raw
        return {
          id: `block_${index}`,
          startMinute: Math.max(0, Math.min(1439, Math.round(this.parseStartMinute(block.startMinute)))),
          durationMinutes: this.normalizeDuration(block.durationMinutes),
          action: this.normalizeAction(String(block.action || 'idle')),
          target: block.target || null,
          reasoning: block.reasoning || 'following the daily plan',
          dialogue: block.dialogue || '',
          emotionalState: this.normalizeEmotion(String(block.emotionalState || 'neutral')),
        }
      })
      .sort((a, b) => a.startMinute - b.startMinute)

    let previousEnd = 0
    return normalized.flatMap((block) => {
      const startMinute = Math.max(block.startMinute, previousEnd)
      if (startMinute >= 1440) return []
      const durationMinutes = Math.min(block.durationMinutes, 1440 - startMinute)
      previousEnd = startMinute + durationMinutes
      return [{ ...block, startMinute, durationMinutes }]
    })
  }

  // "06:30" or a minute count; anything unreadable becomes 0 and is repaired by the ordering pass.
  private parseStartMinute(value: unknown): number {
    if (typeof value === 'string') {
      const clock = value.trim().match(/^(\d{1,2}):(\d{2})$/)
      if (clock) return Number(clock[1]) * 60 + Number(clock[2])
    }
    return Number(value) || 0
  }

  private normalizeDuration(value: unknown): number {
    const duration = Number(value)
    if (!Number.isFinite(duration)) return 30
    return Math.max(5, Math.min(240, Math.round(duration)))
  }

  private normalizeAction(action: string): string {
    const a = action.toLowerCase().trim()
    const validActions = ['move', 'talk', 'work', 'investigate', 'interrogate', 'call_examiner', 'rest', 'sleep', 'attack', 'steal', 'destroy', 'help', 'flee', 'gather', 'eat', 'idle', 'pray', 'conjure', 'summon', 'resurrect', 'heal', 'bless', 'curse', 'ritual', 'preach', 'invite_cult', 'build_shrine']
    if (validActions.includes(a)) return a

    const aliasMap: Record<string, string> = {
      'walk': 'move', 'go': 'move', 'travel': 'move', 'head to': 'move', 'go to': 'move',
      'approach': 'move', 'navigate': 'move', 'wander': 'move', 'roam': 'move',
      'chat': 'talk', 'converse': 'talk', 'speak': 'talk', 'greet': 'talk',
      'fight': 'attack', 'hit': 'attack', 'punch': 'attack', 'kill': 'attack', 'hurt': 'attack',
      'rest': 'rest', 'sit': 'rest', 'relax': 'rest',
      'run': 'flee', 'escape': 'flee', 'avoid': 'flee',
      'work': 'work', 'job': 'work', 'labor': 'work',
      'investigate': 'investigate', 'verify': 'investigate', 'check evidence': 'investigate',
      'eat': 'eat', 'dine': 'eat', 'feed': 'eat', 'snack': 'eat',
      'sleep': 'sleep', 'nap': 'sleep', 'bed': 'sleep',
      'steal': 'steal', 'rob': 'steal', 'take': 'steal', 'pickpocket': 'steal',
      'destroy': 'destroy', 'break': 'destroy', 'demolish': 'destroy', 'smash': 'destroy',
      'help': 'help', 'assist': 'help', 'heal': 'help', 'aid': 'help',
      'gather': 'gather', 'collect': 'gather', 'harvest': 'gather',
      'cry': 'cry', 'weep': 'cry', 'sob': 'cry', 'mourn': 'cry',
      'wait': 'idle', 'do nothing': 'idle', 'stand': 'idle',
    }
    for (const [alias, mapped] of Object.entries(aliasMap)) {
      if (a.includes(alias)) return mapped
    }
    console.warn(`[AI] Unknown action "${action}", defaulting to "move"`)
    return 'move'
  }

  private normalizeEmotion(emotion: string): string {
    const e = emotion.toLowerCase().trim()
    const aliases: Record<string, string> = {
      panic: 'panicked',
      grief: 'grieving',
      mournful: 'grieving',
      indifferent: 'ambivalent',
      conflicted: 'ambivalent',
      resolute: 'determined',
    }
    const normalized = aliases[e] ?? e
    const valid = ['happy', 'neutral', 'sad', 'angry', 'afraid', 'excited', 'tired', 'hungry', 'panicked', 'grieving', 'ambivalent', 'determined']
    if (valid.includes(normalized)) return normalized
    return 'neutral'
  }
}
