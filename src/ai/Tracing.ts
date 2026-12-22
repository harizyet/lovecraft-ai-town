// Optional Langfuse tracing over OpenTelemetry (OTLP/HTTP JSON). Off unless configured, and
// never active in a browser, so no keys can reach a page. Each model call becomes one trace
// holding one "generation" observation.

export interface TracingConfig {
  host: string
  publicKey: string
  secretKey: string
  sessionId: string
  // fraction of calls to send, 0..1
  sample?: number
  tags?: string[]
  environment?: string
}

export interface TracedCall {
  startMs: number
  endMs: number
  model: string
  input: unknown
  output: string
  status: number
  promptTokens: number
  completionTokens: number
  villagers: string[]
  kind: string
}

const MAX_TEXT = 30_000
const FLUSH_MS = 5_000
const MAX_BATCH = 200

const hex = (bytes: number) => Array.from({ length: bytes }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join('')
const nano = (ms: number) => String(Math.round(ms * 1e6))
const str = (key: string, value: string) => ({ key, value: { stringValue: value } })

class Tracer {
  private config: TracingConfig | null = null
  private context: () => Record<string, string | number> = () => ({})
  private queue: object[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private failures = 0
  private sent = 0

  get enabled(): boolean { return this.config !== null }

  configure(config: TracingConfig | null): void {
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') return // a real browser: keys must never reach a page
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    this.config = config && config.host && config.publicKey && config.secretKey ? config : null
    if (!this.config) return
    this.timer = setInterval(() => { void this.flush() }, FLUSH_MS)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  // lets the simulation add its own facts (such as the in-game day) to every call
  setContext(provider: () => Record<string, string | number>): void { this.context = provider }

  record(call: TracedCall): void {
    const config = this.config
    if (!config) return
    if (Math.random() >= (config.sample ?? 1)) return
    const extra = this.context()
    const attrs = [
      str('langfuse.observation.type', 'generation'),
      str('langfuse.session.id', config.sessionId),
      str('gen_ai.request.model', call.model),
      str('langfuse.observation.model.name', call.model),
      str('langfuse.observation.input', JSON.stringify(call.input).slice(0, MAX_TEXT)),
      str('langfuse.observation.output', call.output.slice(0, MAX_TEXT)),
      str('langfuse.observation.usage_details', JSON.stringify({ input: call.promptTokens, output: call.completionTokens })),
      str('langfuse.trace.name', call.kind),
      str('langfuse.trace.tags', JSON.stringify(config.tags ?? [])),
      str('langfuse.trace.metadata.villagers', call.villagers.join(', ')),
      str('langfuse.trace.metadata.status', String(call.status)),
      ...Object.entries(extra).map(([key, value]) => str(`langfuse.trace.metadata.${key}`, String(value))),
    ]
    if (call.villagers[0]) attrs.push(str('langfuse.user.id', call.villagers[0]))
    if (config.environment) attrs.push(str('langfuse.environment', config.environment))
    this.queue.push({
      traceId: hex(16), spanId: hex(8), name: call.kind, kind: 1,
      startTimeUnixNano: nano(call.startMs), endTimeUnixNano: nano(call.endMs),
      attributes: attrs,
      status: call.status >= 200 && call.status < 300 ? { code: 1 } : { code: 2, message: `HTTP ${call.status}` },
    })
    if (this.queue.length >= MAX_BATCH) void this.flush()
  }

  async flush(): Promise<void> {
    const config = this.config
    if (!config || this.queue.length === 0) return
    const spans = this.queue.splice(0, MAX_BATCH)
    const body = {
      resourceSpans: [{
        resource: { attributes: [str('service.name', 'ai-town')] },
        scopeSpans: [{ scope: { name: 'ai-town.llm' }, spans }],
      }],
    }
    try {
      const response = await fetch(`${config.host.replace(/\/$/, '')}/api/public/otel/v1/traces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${btoa(`${config.publicKey}:${config.secretKey}`)}`,
          'x-langfuse-ingestion-version': '4',
        },
        body: JSON.stringify(body),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      this.sent += spans.length
      this.failures = 0
    } catch (error) {
      // tracing must never disturb the simulation: drop the batch, give up after repeated failures
      if (++this.failures >= 5) { console.warn(`[tracing] switched off after repeated failures: ${(error as Error).message}`); this.configure(null) }
    }
  }

  // for the end of a run: send what is left
  async shutdown(): Promise<number> {
    await this.flush()
    while (this.config && this.queue.length) await this.flush()
    return this.sent
  }
}

// one tracer per process, however the module happens to be loaded
const shared = globalThis as { __aiTownTracer?: Tracer }
export const tracer = (shared.__aiTownTracer ??= new Tracer())
