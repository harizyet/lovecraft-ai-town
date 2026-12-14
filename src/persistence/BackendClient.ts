// Talks to the village save service (server/, FastAPI). The simulation keeps running whether or not it
// is reachable: every call resolves to null / false on failure instead of throwing, and the caller falls
// back to browser storage.

export type SaveKind = 'auto' | 'manual' | 'ending'

export interface SaveListing extends SaveInfo { run_name: string }

export interface RunInfo {
  id: string
  name: string
  status: 'running' | 'ended'
  ending_kind: string | null
  ending_title: string | null
  ending_day: number | null
  day: number
  living: number | null
  dead: number | null
  save_count: number
  chronicle_count: number
  stored_bytes: number
  updated_at: number
}

export interface SaveInfo {
  id: string
  run_id: string
  kind: SaveKind | 'daily'
  label: string
  created_at: number
  day: number
  sim_minutes: number
  living: number | null
  dead: number | null
  chronicle_count: number
  raw_size: number
  stored_size: number
}

export interface SaveMeta {
  day: number
  simMinutes: number
  living: number
  dead: number
  ending?: { kind: string; title: string; day: number }
}

export interface SaveEnvelope<T = unknown> {
  meta: SaveMeta
  state: T
}

// Options → Load stores the chosen save here (sessionStorage) and reloads; the next boot starts from it, once.
export const LOAD_KEY = 'ai-town:load-save'
const RUN_KEY = 'ai-town:backend-run:v1'

const pad = (n: number): string => String(n).padStart(2, '0')
export const stamp = (d = new Date()): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`

function baseUrl(): string {
  const q = new URLSearchParams(window.location.search).get('api')
  // `?api=http://host:8765` for `npm run dev` against a separate server; otherwise same origin (/api).
  return (q ?? window.location.origin).replace(/\/$/, '')
}

async function gzip(text: string): Promise<{ body: BodyInit; headers: Record<string, string> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (typeof CompressionStream === 'undefined') return { body: text, headers }
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  headers['Content-Encoding'] = 'gzip'
  return { body: await new Response(stream).blob(), headers }
}

export class BackendClient {
  private readonly base = baseUrl()
  private runId: string | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private pending = 0
  private uploadedImages = new Set<string>()
  public available = false

  get currentRunId(): string | null { return this.runId }
  get busy(): boolean { return this.pending > 0 }
  get apiBase(): string { return this.base }

  private async call<T>(path: string, init?: RequestInit): Promise<T | null> {
    try {
      const res = await fetch(`${this.base}/api${path}`, init)
      if (!res.ok) return null
      if (res.status === 204) return true as unknown as T
      return (await res.json()) as T
    } catch {
      return null
    }
  }

  /** Is the service up? Sets `available`. */
  async connect(): Promise<boolean> {
    const h = await this.call<{ ok: boolean }>('/health')
    this.available = !!h?.ok
    return this.available
  }

  // A session (a "run" to the save service) is the folder a village's saves are filed in. This browser
  // remembers which one its village belongs to until the village is reset or another save is loaded.

  /** The session saves currently go into, or null if the next save will start one. */
  async currentSession(): Promise<RunInfo | null> {
    if (!this.runId) { try { this.runId = localStorage.getItem(RUN_KEY) } catch { /* private mode */ } }
    const run = this.runId ? await this.call<RunInfo>(`/runs/${this.runId}`) : null
    return run
  }

  private async sessionStatus(id: string): Promise<number> {
    try { return (await fetch(`${this.base}/api/runs/${id}`)).status } catch { return 0 }
  }

  /** Starts a new session; later saves go into it. */
  async startSession(name: string): Promise<RunInfo | null> {
    const run = await this.call<RunInfo>('/runs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
    })
    if (run) this.setRun(run.id)
    return run
  }

  setRun(id: string): void {
    if (id !== this.runId) this.uploadedImages.clear()
    this.runId = id
    try { localStorage.setItem(RUN_KEY, id) } catch { /* private mode */ }
  }

  /** The village was reset: its next save starts a session of its own. */
  forgetRun(): void {
    this.runId = null
    this.uploadedImages.clear()
    try { localStorage.removeItem(RUN_KEY) } catch { /* private mode */ }
  }

  renameSession(id: string, name: string): Promise<RunInfo | null> {
    return this.call<RunInfo>(`/runs/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })
  }

  async deleteSession(id: string): Promise<boolean> {
    const ok = !!(await this.call<boolean>(`/runs/${id}`, { method: 'DELETE' }))
    if (ok && id === this.runId) this.forgetRun()
    return ok
  }

  /**
   * Writes one snapshot into the current session (starting one if there is none), then its pictures.
   * Saves are written one after another, so an autosave under way never turns a manual save away.
   */
  save(envelope: SaveEnvelope, kind: SaveKind, label: string, pictures: Iterable<[string, string]> = []): Promise<SaveInfo | null> {
    if (!this.available) return Promise.resolve(null)
    // taken now: the village moves on while the upload waits
    const text = JSON.stringify(envelope)
    const images = [...pictures]
    this.pending++
    const write = async (): Promise<SaveInfo | null> => {
      // only a session known to be gone is replaced: a passing network fault must not split one in two
      if (!(await this.currentSession())) {
        if (this.runId && (await this.sessionStatus(this.runId)) !== 404) return null
        if (!(await this.startSession(`Session ${stamp()}`))) return null
      }
      const { body, headers } = await gzip(text)
      const q = `?kind=${kind}${label ? `&label=${encodeURIComponent(label)}` : ''}`
      const info = await this.call<SaveInfo>(`/runs/${this.runId}/saves${q}`, { method: 'POST', headers, body })
      if (info) for (const [id, url] of images) void this.uploadImage(id, url)
      return info
    }
    const done = this.queue.then(write).catch(() => null).finally(() => { this.pending-- })
    this.queue = done
    return done
  }

  /** Every save of every village, newest first. */
  listAllSaves(): Promise<SaveListing[] | null> { return this.call<SaveListing[]>('/saves') }

  loadSave(id: string): Promise<SaveEnvelope | null> { return this.call<SaveEnvelope>(`/saves/${id}`) }
  deleteSave(id: string): Promise<boolean | null> { return this.call<boolean>(`/saves/${id}`, { method: 'DELETE' }) }

  chronicleUrl(): string | null { return this.runId ? `${this.base}/api/runs/${this.runId}/chronicle.md` : null }
  downloadUrl(id: string): string { return `${this.base}/api/saves/${id}/download` }

  // ---- chronicle pictures ---------------------------------------------------------------------
  async uploadImage(momentId: string, dataUrl: string): Promise<void> {
    if (!this.available || !this.runId || this.uploadedImages.has(momentId)) return
    this.uploadedImages.add(momentId)
    const ok = await this.call(`/runs/${this.runId}/images/${encodeURIComponent(momentId)}`, {
      method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: dataUrl,
    })
    if (!ok) this.uploadedImages.delete(momentId)
  }

  /** Fetches the run's stored pictures and hands each to `put`. */
  async downloadImages(put: (momentId: string, dataUrl: string) => void): Promise<void> {
    if (!this.available || !this.runId) return
    const ids = await this.call<string[]>(`/runs/${this.runId}/images`)
    for (const id of ids ?? []) {
      try {
        const res = await fetch(`${this.base}/api/runs/${this.runId}/images/${encodeURIComponent(id)}`)
        if (res.ok) { this.uploadedImages.add(id); put(id, await res.text()) }
      } catch { /* try again next load */ }
    }
  }
}

export const backend = new BackendClient()
