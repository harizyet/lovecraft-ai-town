// Talks to the village save service (server/, FastAPI). The simulation keeps running whether or not it
// is reachable: every call resolves to null / false on failure instead of throwing, and the caller falls
// back to browser storage.

export type SaveKind = 'auto' | 'manual' | 'ending'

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

const RUN_KEY = 'ai-town:backend-run:v1'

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
  private saving = false
  private uploadedImages = new Set<string>()
  public available = false

  get currentRunId(): string | null { return this.runId }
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

  /**
   * Choose the run to resume: the one this browser last used if it still exists, else the most recently
   * written one, else (when `create`) a fresh one. Returns the run and its latest save, if any.
   */
  async resume(create = true): Promise<{ run: RunInfo; save: SaveEnvelope | null } | null> {
    if (!this.available) return null
    let run: RunInfo | null = null
    let remembered: string | null = null
    try { remembered = localStorage.getItem(RUN_KEY) } catch { /* private mode */ }
    if (remembered) run = await this.call<RunInfo>(`/runs/${remembered}`)
    run ??= await this.call<RunInfo>('/runs/current')
    if (!run && create) run = await this.newRun('Village')
    if (!run) return null
    this.setRun(run.id)
    const save = run.save_count > 0 ? await this.call<SaveEnvelope>(`/runs/${run.id}/latest`) : null
    return { run, save }
  }

  setRun(id: string): void {
    this.runId = id
    this.uploadedImages.clear()
    try { localStorage.setItem(RUN_KEY, id) } catch { /* private mode */ }
  }

  async newRun(name: string): Promise<RunInfo | null> {
    return this.call<RunInfo>('/runs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
    })
  }

  async run(): Promise<RunInfo | null> {
    return this.runId ? this.call<RunInfo>(`/runs/${this.runId}`) : null
  }

  /** Uploads one snapshot. Overlapping calls are dropped (the next interval carries newer state anyway). */
  async save(envelope: SaveEnvelope, kind: SaveKind = 'auto', label = '', force = false): Promise<SaveInfo | null> {
    if (!this.available || !this.runId || (this.saving && !force)) return null
    this.saving = true
    try {
      const { body, headers } = await gzip(JSON.stringify(envelope))
      const q = `?kind=${kind}${label ? `&label=${encodeURIComponent(label)}` : ''}`
      return await this.call<SaveInfo>(`/runs/${this.runId}/saves${q}`, { method: 'POST', headers, body })
    } finally {
      this.saving = false
    }
  }

  /** Last-chance save while the page is closing: keepalive requests outlive the page (64 KiB cap). */
  beacon(envelope: SaveEnvelope): void {
    if (!this.available || !this.runId) return
    // Too large for keepalive in practice; the periodic autosave is the real safety net. Try anyway.
    try {
      void fetch(`${this.base}/api/runs/${this.runId}/saves?kind=auto`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(envelope), keepalive: true,
      }).catch(() => undefined)
    } catch { /* ignore */ }
  }

  listSaves(): Promise<SaveInfo[] | null> {
    return this.runId ? this.call<SaveInfo[]>(`/runs/${this.runId}/saves`) : Promise.resolve(null)
  }

  loadSave(id: string): Promise<SaveEnvelope | null> { return this.call<SaveEnvelope>(`/saves/${id}`) }
  restore(id: string): Promise<SaveInfo | null> { return this.call<SaveInfo>(`/saves/${id}/restore`, { method: 'POST' }) }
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
