// The autosave setting (Options → Saves), kept in this browser.

const KEY = 'ai-town:autosave:v1'
export const AUTOSAVE_MINUTES = [1, 5, 10, 15, 30, 60]

export interface AutoSaveSetting { enabled: boolean; minutes: number }

export function autoSaveSetting(): AutoSaveSetting {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<AutoSaveSetting>
    return { enabled: s.enabled === true, minutes: AUTOSAVE_MINUTES.includes(s.minutes ?? 0) ? s.minutes! : 10 }
  } catch {
    return { enabled: false, minutes: 10 }
  }
}

export function setAutoSaveSetting(s: AutoSaveSetting): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* private mode */ }
}
