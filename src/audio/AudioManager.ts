// All sound is synthesised with WebAudio, so there are no audio files to download.
//   - UI sounds: short wooden ticks, soft chimes and a gavel, in a 1920s parlour palette.
//   - Music: a slow generative score in A minor (pad, drone, sparse music-box notes) whose
//     mood follows the village: warmer by day, thinner and darker at night, dissonant as
//     corruption, crises and the Entity grow.
//   - Ambience: wind, rain, thunder, crickets, birdsong.
// The browser only allows audio after a user gesture, so everything starts on the first one.

import { FinaleTheme } from './finale'
import { thunder } from './thunder'

export interface AudioSample {
  hour: number
  day: number
  paused: boolean
  weather: 'clear' | 'cloudy' | 'rain' | 'storm'
  /** 0..1 */
  corruption: number
  crisis: boolean
  demon: boolean
  alive: number
  madCount: number
  storyReady: number
  /** The Church of Christ has been turned: its flock are cultists now. */
  churchConverted: boolean
  policyCount: number
  /** The world is close to its end, or has reached it. */
  endTimes: boolean
  ended: boolean
}

export type Sfx =
  | 'click' | 'open' | 'close' | 'toggle' | 'error' | 'select' | 'pause' | 'resume'
  | 'speed' | 'confirm' | 'gavel' | 'toll' | 'gong' | 'madness' | 'demon' | 'chronicle' | 'dawn' | 'church_fall'

interface Settings {
  muted: boolean
  music: number
  sfx: number
}

const STORE_KEY = 'ai-town-audio'
// A natural minor, with a Bb for the dark moods (phrygian).
const A2 = 110
const semis = (root: number, n: number): number => root * Math.pow(2, n / 12)
// Chords as semitones above A2: Am, F, C, G (a slow, sad, familiar turn).
const PROGRESSION: number[][] = [
  [0, 7, 12, 15],   // A  E  A  C
  [-4, 3, 8, 12],   // F  C  F  A   (F2 = -4)
  [-9, 3, 7, 12],   // C  C  E  A   (C2 = -9)
  [-2, 5, 10, 14],  // G  D  G  B
]
const SCALE = [0, 2, 3, 5, 7, 8, 10] // natural minor degrees
// A 1940s swing band on "rhythm changes" in Bb: two beats to a chord, eight chords to the cycle.
// Semitones above C (bass: pitch classes for the two walking notes; comp: piano and horn voicing above C3).
interface JazzChord { bass: [number, number]; comp: number[]; tones: number[] }
const JAZZ: JazzChord[] = [
  { bass: [10, 2], comp: [2, 5, 7, 12], tones: [10, 2, 5, 7] },     // Bb6   (D F G C)
  { bass: [7, 11], comp: [5, 11, 14, 16], tones: [7, 11, 2, 5] },   // G7    (F B D E)
  { bass: [0, 3], comp: [3, 7, 10, 14], tones: [0, 3, 7, 10] },     // Cm7   (Eb G Bb D)
  { bass: [5, 9], comp: [3, 9, 12, 15], tones: [5, 9, 0, 3] },     // F7    (Eb A C Eb)
  { bass: [2, 5], comp: [5, 9, 12, 16], tones: [2, 5, 9, 0] },     // Dm7   (F A C E)
  { bass: [7, 11], comp: [5, 11, 14, 16], tones: [7, 11, 2, 5] },   // G7
  { bass: [0, 3], comp: [3, 7, 10, 14], tones: [0, 3, 7, 10] },     // Cm7
  { bass: [5, 9], comp: [3, 9, 12, 15], tones: [5, 9, 0, 3] },     // F7
]
const KEY = 10 // Bb
const BLUES = [0, 3, 5, 6, 7, 10, 12, 15, 17, 18, 19, 22] // the blues scale over two octaves, from the key note
// Horn section riffs: [beat, half] stabs, one pattern per bar of the cycle.
const RIFFS: [number, number][][] = [
  [[0, 1], [1, 1], [2, 0], [3, 1]],
  [[0, 0], [1, 1], [2, 1], [3, 0]],
  [[0, 1], [1, 0], [2, 1], [3, 1]],
  [[0, 0], [0, 1], [2, 0], [3, 0]],
]
const C3 = 130.81
const PENTATONIC = [0, 3, 5, 7, 10] // gentle and consonant: the village at peace
// Chords for a village coming apart: a flat second, a diminished triad, a minor chord over the wrong bass.
const DARK_CHORDS: number[][] = [
  [1, 8, 13, 16],   // Bb  F  Bb  D   (the flat second)
  [0, 3, 6, 12],    // A dim
  [-1, 6, 11, 14],  // G# dim over A
  [0, 6, 12, 15],   // A with the tritone
]

function loadSettings(): Settings {
  const fallback: Settings = { muted: false, music: 0.55, sfx: 0.7 }
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<Settings>
    return {
      muted: parsed.muted === true,
      music: typeof parsed.music === 'number' ? Math.min(1, Math.max(0, parsed.music)) : fallback.music,
      sfx: typeof parsed.sfx === 'number' ? Math.min(1, Math.max(0, parsed.sfx)) : fallback.sfx,
    }
  } catch {
    return fallback
  }
}

export class AudioManager {
  private ctx: AudioContext | null = null
  private settings: Settings = loadSettings()
  private master!: GainNode
  private musicBus!: GainNode
  private sfxBus!: GainNode
  private ambBus!: GainNode
  private reverb!: ConvolverNode
  private reverbSend!: GainNode
  private musicFilter!: BiquadFilterNode
  private drumBus!: GainNode // brushes skip the music low-pass, which would swallow them
  private noise!: AudioBuffer
  private pad: { osc: OscillatorNode; gain: GainNode }[] = []
  private drone!: OscillatorNode
  private droneGain!: GainNode
  private dissonance!: OscillatorNode
  private dissonanceGain!: GainNode
  private wind!: { gain: GainNode; filter: BiquadFilterNode }
  private rain!: GainNode
  private nextNoteAt = 0
  private nextChordAt = 0
  private chord = 0
  private lastNote = 4
  private nextAmbientAt = 0
  private tension = 0 // moment to moment mood (night, storm, a crisis)
  /** Debug: music layers silenced to track down a sound. `?mute=jazz,pad,drone,dissonance,organ,choir,notes,beat` or `__muteAudio('jazz')`. */
  private off = new Set<string>(
    typeof location !== 'undefined' ? (new URLSearchParams(location.search).get('mute') ?? '').split(',').filter(Boolean) : [],
  )
  public muteLayers(...names: string[]): string[] {
    this.off = new Set(names)
    console.info('[audio] layers muted:', [...this.off].join(', ') || 'none')
    return [...this.off]
  }
  private dread = 0 // how far the village has fallen: rises with the story, and only slowly recedes
  private peakAlive = 0
  private nextBeatAt = 0
  // The church has fallen: the band gives way to a corrupted organ, a wordless choir and a tolling bell.
  private conv = 0 // 0..1, how far the score has given itself over to it
  private bandSilentUntil = 0
  private nextBellAt = 0
  private organ: { osc: OscillatorNode }[] = []
  private organGain!: GainNode
  private choir: { osc: OscillatorNode }[] = []
  private choirGain!: GainNode
  private padLfo!: GainNode
  private pianoWave!: PeriodicWave
  // The jazz band: scheduled a little ahead on the audio clock, one beat (a pair of swung eighths) at a time.
  private pairStart = 0
  private beat = 0
  private bar = 0
  private lead: { beat: number; half: number; semi: number; len: number }[] = []
  private sample: AudioSample | null = null
  private prev: AudioSample | null = null
  private finale!: FinaleTheme
  private finaleBus!: GainNode
  private finaleOn = false
  // ?finale plays the end-of-the-world theme at once, to hear it without ending a village
  private readonly forceFinale = typeof location !== 'undefined' && new URLSearchParams(location.search).has('finale')
  private lastSampleAt = 0
  private armed = false
  private listeners = new Set<() => void>()

  /** Call once. Audio itself waits for the first click, tap or key press. */
  public init(): void {
    if (this.armed) return
    this.armed = true
    const start = (): void => {
      this.ensureContext()
      void this.ctx?.resume()
    }
    for (const type of ['pointerdown', 'keydown', 'touchend']) {
      window.addEventListener(type, start, { once: false, passive: true })
    }
    document.addEventListener('pointerdown', (event) => this.onPointer(event), { capture: true, passive: true })
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return
      if (document.hidden) void this.ctx.suspend()
      else if (!this.settings.muted) void this.ctx.resume()
    })
    window.addEventListener('keydown', (event) => {
      const t = event.target
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return
      if (event.key === 'm' || event.key === 'M') this.setMuted(!this.settings.muted)
    })
  }

  public onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  public get muted(): boolean { return this.settings.muted }
  public get musicVolume(): number { return this.settings.music }
  public get sfxVolume(): number { return this.settings.sfx }

  public setMuted(muted: boolean): void {
    this.settings.muted = muted
    this.applyVolumes()
    this.save()
    if (!muted) { this.ensureContext(); void this.ctx?.resume(); this.play('toggle') }
  }

  public setMusicVolume(v: number): void {
    this.settings.music = Math.min(1, Math.max(0, v))
    this.applyVolumes()
    this.save()
  }

  public setSfxVolume(v: number): void {
    this.settings.sfx = Math.min(1, Math.max(0, v))
    this.applyVolumes()
    this.save()
  }

  // ---------------------------------------------------------------- setup

  private ensureContext(): void {
    if (this.ctx) return
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return
    try {
      this.ctx = new Ctor()
    } catch {
      return
    }
    const ctx = this.ctx
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -16
    comp.ratio.value = 4
    this.master = ctx.createGain()
    this.master.connect(comp).connect(ctx.destination)
    this.musicBus = ctx.createGain()
    this.sfxBus = ctx.createGain()
    this.ambBus = ctx.createGain()
    this.musicFilter = ctx.createBiquadFilter()
    this.musicFilter.type = 'lowpass'
    this.musicFilter.frequency.value = 1800
    this.musicBus.connect(this.musicFilter).connect(this.master)
    this.sfxBus.connect(this.master)
    this.drumBus = ctx.createGain()
    this.drumBus.connect(this.master)
    this.ambBus.connect(this.master)

    // Hall reverb from decaying noise.
    this.reverb = ctx.createConvolver()
    const len = Math.floor(ctx.sampleRate * 3.2)
    const ir = ctx.createBuffer(2, len, ctx.sampleRate)
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c)
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6)
    }
    this.reverb.buffer = ir
    this.reverbSend = ctx.createGain()
    this.reverbSend.gain.value = 0.55
    this.reverbSend.connect(this.reverb)
    const wet = ctx.createGain()
    wet.gain.value = 0.7
    this.reverb.connect(wet).connect(this.master)

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
    const nd = this.noise.getChannelData(0)
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1

    this.finaleBus = ctx.createGain()
    this.finaleBus.gain.value = 0
    this.finaleBus.connect(this.master)
    this.finale = new FinaleTheme(ctx, this.finaleBus, this.reverbSend, this.noise)
    this.buildMusic()
    this.buildAmbience()
    this.applyVolumes()
  }

  private applyVolumes(): void {
    if (!this.ctx) return
    const t = this.ctx.currentTime
    const on = !this.settings.muted
    this.master.gain.setTargetAtTime(on ? 0.9 : 0, t, 0.08)
    // the village's own score steps back for the finale
    const village = this.settings.music * (this.finaleOn ? 0 : 0.75)
    this.musicBus.gain.setTargetAtTime(village, t, this.finaleOn ? 0.8 : 0.1)
    this.drumBus.gain.setTargetAtTime(village, t, this.finaleOn ? 0.8 : 0.1)
    this.finaleBus.gain.setTargetAtTime(this.finaleOn ? this.settings.music * 0.9 : 0, t, this.finaleOn ? 0.4 : 0.8)
    this.sfxBus.gain.setTargetAtTime(this.settings.sfx, t, 0.05)
    this.ambBus.gain.setTargetAtTime(this.settings.sfx * 0.6, t, 0.2)
  }

  private save(): void {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.settings)) } catch { /* private mode */ }
    for (const fn of this.listeners) fn()
  }

  // ---------------------------------------------------------------- music

  private buildMusic(): void {
    const ctx = this.ctx!
    // Pad: four detuned saws through the shared low-pass.
    for (let i = 0; i < 4; i++) {
      const osc = ctx.createOscillator()
      osc.type = i % 2 ? 'sawtooth' : 'triangle'
      osc.frequency.value = semis(A2, PROGRESSION[0][i])
      osc.detune.value = (i - 1.5) * 7
      const gain = ctx.createGain()
      gain.gain.value = 0
      osc.connect(gain).connect(this.musicBus)
      gain.connect(this.reverbSend)
      osc.start()
      this.pad.push({ osc, gain })
    }
    this.drone = ctx.createOscillator()
    this.drone.type = 'sine'
    this.drone.frequency.value = A2 / 2
    this.droneGain = ctx.createGain()
    this.droneGain.gain.value = 0
    this.drone.connect(this.droneGain).connect(this.musicBus)
    this.drone.start()
    // Pad and drone: a slow breathing swell.
    const lfo = ctx.createOscillator()
    lfo.frequency.value = 0.07
    const lfoGain = ctx.createGain()
    lfoGain.gain.value = 0
    this.padLfo = lfoGain
    lfo.connect(lfoGain)
    for (const p of this.pad) lfoGain.connect(p.gain.gain)
    lfo.start()
    // The piano's tone: a rich stack of harmonics (a plain triangle sounds like a toy).
    const harm = [0, 1, 0.62, 0.5, 0.34, 0.27, 0.16, 0.12, 0.08, 0.05, 0.03]
    this.pianoWave = ctx.createPeriodicWave(new Float32Array(harm.length), Float32Array.from(harm))
    // The wrong note: a tritone that fades in as things go bad.
    this.dissonance = ctx.createOscillator()
    this.dissonance.type = 'sawtooth'
    this.dissonance.frequency.value = semis(A2, 6)
    this.dissonanceGain = ctx.createGain()
    this.dissonanceGain.gain.value = 0
    this.dissonance.connect(this.dissonanceGain).connect(this.musicBus)
    this.dissonanceGain.connect(this.reverbSend)
    this.dissonance.start()
    // The organ: a full, reedy stack of harmonics, held in dark chords.
    const organHarm = [0, 1, 0.7, 0.9, 0.45, 0.55, 0.3, 0.35, 0.18, 0.12]
    const organWave = ctx.createPeriodicWave(new Float32Array(organHarm.length), Float32Array.from(organHarm))
    this.organGain = ctx.createGain()
    this.organGain.gain.value = 0
    const organFilter = ctx.createBiquadFilter()
    organFilter.type = 'lowpass'
    organFilter.frequency.value = 1400
    this.organGain.connect(organFilter).connect(this.musicBus)
    organFilter.connect(this.reverbSend)
    for (let i = 0; i < 4; i++) {
      const osc = ctx.createOscillator()
      osc.setPeriodicWave(organWave)
      osc.frequency.value = semis(A2, PROGRESSION[0][i])
      osc.detune.value = (i - 1.5) * 4
      osc.connect(this.organGain)
      osc.start()
      this.organ.push({ osc })
    }
    // The choir: three voices on a vowel, breathing slowly, a little flat.
    this.choirGain = ctx.createGain()
    this.choirGain.gain.value = 0
    const vowelA = ctx.createBiquadFilter()
    vowelA.type = 'bandpass'
    vowelA.frequency.value = 800
    vowelA.Q.value = 5
    const vowelB = ctx.createBiquadFilter()
    vowelB.type = 'bandpass'
    vowelB.frequency.value = 1150
    vowelB.Q.value = 6
    this.choirGain.connect(vowelA).connect(this.musicBus)
    this.choirGain.connect(vowelB).connect(this.musicBus)
    vowelA.connect(this.reverbSend)
    const breath = ctx.createOscillator()
    breath.frequency.value = 0.11
    const breathGain = ctx.createGain()
    breathGain.gain.value = 0.35
    // The breathing must act on its own stage, upstream of the level control. Wired straight into
    // choirGain.gain it was added on top of the level, so the choir sounded all the time even at zero.
    const choirBreath = ctx.createGain()
    choirBreath.gain.value = 0.65
    breath.connect(breathGain).connect(choirBreath.gain)
    choirBreath.connect(this.choirGain)
    breath.start()
    for (let i = 0; i < 3; i++) {
      const osc = ctx.createOscillator()
      osc.type = 'sawtooth'
      osc.frequency.value = semis(A2, PROGRESSION[0][i] + 12)
      osc.detune.value = -18 + i * 14
      const vib = ctx.createOscillator()
      vib.frequency.value = 4.6 + i * 0.4
      const vibGain = ctx.createGain()
      vibGain.gain.value = 9
      vib.connect(vibGain).connect(osc.detune)
      vib.start()
      osc.connect(choirBreath)
      osc.start()
      this.choir.push({ osc })
    }
  }

  private setChord(index: number): void {
    const ctx = this.ctx!
    const t = ctx.currentTime
    const d = this.dread
    // The darker the village, the more often the harmony slips into the wrong chords.
    const chord = (d > 0.3 && Math.random() < (d - 0.2) * 1.1) || (this.conv > 0.5 && Math.random() < 0.6)
      ? DARK_CHORDS[Math.floor(Math.random() * DARK_CHORDS.length)]
      : PROGRESSION[index]
    this.organ.forEach((o, i) => o.osc.frequency.setTargetAtTime(semis(A2, chord[i]), t, 0.8))
    this.choir.forEach((c, i) => c.osc.frequency.setTargetAtTime(semis(A2, chord[i] + 12), t, 1.2))
    this.pad.forEach((p, i) => p.osc.frequency.setTargetAtTime(semis(A2, chord[i]), t, 2.2))
    this.drone.frequency.setTargetAtTime(semis(A2, chord[0]) / 2, t, 1.5)
    this.dissonance.frequency.setTargetAtTime(semis(A2, chord[0] + (d > 0.6 ? 1 : 6)), t, 3)
  }

  /** A soft plucked, music-box style note. */
  private note(freq: number, when: number, vel: number, long = 1.8): void {
    const ctx = this.ctx!
    const out = ctx.createGain()
    out.gain.setValueAtTime(0, when)
    out.gain.linearRampToValueAtTime(vel, when + 0.008)
    out.gain.exponentialRampToValueAtTime(0.0008, when + long)
    out.connect(this.musicBus)
    out.connect(this.reverbSend)
    for (const [mult, amp, type] of [[1, 1, 'sine'], [2, 0.35, 'sine'], [3.01, 0.12, 'triangle']] as const) {
      const o = ctx.createOscillator()
      o.type = type
      o.frequency.value = freq * mult
      const g = ctx.createGain()
      g.gain.value = amp
      o.connect(g).connect(out)
      o.start(when)
      o.stop(when + long + 0.1)
    }
  }

  private updateMusic(now: number): void {
    const s = this.sample
    if (!s) return
    const night = s.hour >= 20 || s.hour < 6
    const t = this.ctx!.currentTime
    this.peakAlive = Math.max(this.peakAlive, s.alive)
    const deaths = this.peakAlive > 0 ? 1 - s.alive / this.peakAlive : 0
    // How far the story has gone. It climbs with the corruption, the dead, the mad, the Entity and
    // the days, and it falls back only very slowly, so the score keeps getting worse.
    let story = Math.min(1,
      s.corruption * 0.55 + deaths * 0.5 + Math.min(0.3, s.madCount * 0.1)
      + (s.demon ? 0.3 : 0) + (s.crisis ? 0.08 : 0) + Math.min(0.12, s.day * 0.008))
    // A turned church is a drastic change to the world: from then on the score is never lighter than this.
    if (s.churchConverted) story = Math.max(story, 0.62)
    this.conv += ((s.churchConverted ? 1 : 0) - this.conv) * (s.churchConverted ? 0.22 : 0.02)
    this.dread += story > this.dread ? (story - this.dread) * 0.05 : (story - this.dread) * 0.004
    // The mood of the moment: a smaller, quicker swing that never adds dissonance.
    const mood = (s.weather === 'storm' ? 0.4 : s.weather === 'rain' ? 0.15 : 0) + (night ? 0.25 : 0)
    this.tension += (mood - this.tension) * 0.1
    const d = this.dread
    const cv = this.conv
    this.organGain.gain.setTargetAtTime(this.off.has('organ') ? 0 : cv * 0.085, t, 0.7)
    this.choirGain.gain.setTargetAtTime(this.off.has('choir') ? 0 : cv * 0.05, t, 1.4)
    if (cv > 0.3 && now >= this.nextBellAt && !s.paused && !this.off.has('bell')) {
      // a bell tolled from the church, with a second a tritone away: the wrong interval, as slow as a funeral
      this.bell(t + 0.05, 196, 0.2 * cv, 7, this.musicBus)
      this.bell(t + 0.35, 277, 0.12 * cv, 6, this.musicBus)
      this.nextBellAt = now + 7 + Math.random() * 4
    }

    const cutoff = (s.paused ? 380 : 2400) - 1500 * d - 600 * this.tension
    this.musicFilter.frequency.setTargetAtTime(Math.max(240, cutoff), t, 0.8)
    // Grit: the saw voices and the detune spread only arrive as dread does.
    this.pad.forEach((p, i) => {
      const saw = i % 2 === 1
      p.osc.detune.setTargetAtTime((i - 1.5) * (3 + 45 * d * d) - 70 * d * d, t, 2)
      p.gain.gain.cancelScheduledValues(t)
      p.gain.gain.setTargetAtTime(Math.max(0, d - 0.1) * (saw ? 0.055 : 0.035) * (this.off.has('pad') ? 0 : 1), t, 2)
    })
    this.dissonanceGain.gain.setTargetAtTime(this.off.has('dissonance') ? 0 : Math.max(0, d - 0.25) * 0.11, t, 2)
    this.droneGain.gain.setTargetAtTime(this.off.has('drone') ? 0 : Math.max(0, d - 0.1) * 0.22, t, 2)
    this.padLfo.gain.setTargetAtTime(Math.max(0, d - 0.1) * 0.02, t, 2)

    if (now >= this.nextChordAt) {
      this.chord = (this.chord + 1) % PROGRESSION.length
      this.setChord(this.chord)
      this.nextChordAt = now + 14 + Math.random() * 6 + d * 8
    }
    if (!this.off.has('jazz') && !this.finaleOn) this.playJazz(now, d, s.paused)
    if (now >= this.nextNoteAt && !s.paused && d > 0.4 && !this.off.has('notes')) {
      // At peace: a few warm pentatonic notes that cannot clash. Later the full minor scale, then wrong notes.
      const scale = d < 0.3 ? PENTATONIC : SCALE
      const len = scale.length
      const step = [-2, -1, -1, 0, 1, 1, 2][Math.floor(Math.random() * 7)]
      this.lastNote = Math.min(2 * len - 1, Math.max(0, this.lastNote + step))
      const degree = scale[this.lastNote % len] + 12 * Math.floor(this.lastNote / len)
      const base = night ? semis(A2, 12) : semis(A2, 24)
      let bend = 0
      if (d > 0.45 && Math.random() < (d - 0.4) * 0.8) bend = Math.random() < 0.5 ? 1 : 6 // a semitone or tritone off
      else if (d > 0.7 && Math.random() < 0.3) bend = 0.5 // out of tune
      this.note(semis(base, degree + bend), this.ctx!.currentTime + 0.02, (night ? 0.1 : 0.13) * (1 + d * 0.2))
      const gap = (night ? 5 : 3.5) + Math.random() * 3.5 + d * 3
      this.nextNoteAt = now + gap
      if (d < 0.5 && Math.random() < 0.3 - d * 0.4) {
        this.note(semis(base, degree + 7), this.ctx!.currentTime + 0.45, 0.07)
      }
    }
    // A slow heartbeat under it all once things are truly wrong, quickening towards the end.
    if (d > 0.5 && now >= this.nextBeatAt && !s.paused && !this.off.has('beat')) {
      const at = this.ctx!.currentTime + 0.02
      this.thump(at, 0.18 * (d - 0.4))
      this.thump(at + 0.28, 0.12 * (d - 0.4))
      this.nextBeatAt = now + 1.7 - d * 0.8
    }
  }

  // ---------------------------------------------------------------- jazz

  private playJazz(now: number, d: number, paused: boolean): void {
    if (paused) { this.pairStart = 0; return }
    if (now < this.bandSilentUntil) { this.pairStart = 0; return } // the band stops dead when the church falls
    const band = (1 - 0.92 * this.conv) * Math.max(0.22, 1 - Math.max(0, d - 0.15) / 0.7) // the band thins as the horror takes hold, but never quite stops: it crawls on
    const drums = (1 - this.conv) * Math.max(0, 1 - Math.max(0, d - 0.1) / 0.45)
    // Tempo crawls from a driving 180 bpm to almost nothing; the swing goes with it.
    const bpm = (30 + 150 * Math.pow(1 - d, 1.7)) * (1 - 0.3 * this.conv)
    const pair = 60 / bpm
    const swing = 0.64 - 0.14 * Math.min(1, d * 1.6)
    if (this.pairStart < now) this.pairStart = now + 0.05
    while (this.pairStart < now + 0.8) {
      const slop = () => (Math.random() - 0.5) * d * d * 0.12 * Math.min(1, pair * 2) // drunken timing
      this.jazzBeat(this.pairStart + slop(), this.pairStart + swing * pair + slop(), pair, d, band, drums)
      this.pairStart += pair
      this.beat++
      if (this.beat >= 4) { this.beat = 0; this.bar = (this.bar + 1) % 4 }
    }
  }

  private wrong(semi: number, d: number): number {
    // As dread builds the band hits notes that do not belong: a semitone clash or a tritone.
    if (d > 0.3 && Math.random() < (d - 0.25) * 0.9) return semi + (Math.random() < 0.6 ? 1 : 6)
    return semi
  }

  private jazzBeat(tOn: number, tOff: number, pair: number, d: number, band: number, drums: number): void {
    const b = this.beat
    const half = b >= 2 ? 1 : 0
    const ci = this.bar * 2 + half
    const chord = JAZZ[ci]
    const next = JAZZ[(ci + 1) % JAZZ.length]
    const inHalf = b % 2
    const loose = () => (Math.random() - 0.5) * (0.014 + d * 0.05) // a human player is never exactly on the grid
    // Upright bass: a walking line, a chromatic approach into the next chord.
    const bassSemi = inHalf === 1 ? next.bass[0] + (Math.random() < 0.5 ? -1 : 1) : chord.bass[Math.random() < 0.7 ? 0 : 1]
    this.bass(C3 * 0.5 * Math.pow(2, this.wrong(bassSemi, d) / 12), tOn + loose(), (0.3 + Math.random() * 0.06) * band, pair * 0.92, d)
    // Piano: sparse, syncopated comping in two-handed voicings, with the odd lazy fill.
    const comp = (t: number, vol: number, voices: number): void => {
      chord.comp.slice(0, voices).forEach((n, i) => this.piano(C3 * Math.pow(2, this.wrong(n, d * 1.2) / 12), t + i * 0.008 + loose(), vol * band * (0.8 + Math.random() * 0.4), d))
      if (d > 0.55) this.piano(C3 * Math.pow(2, (chord.comp[3] + 1) / 12), t, 0.05 * band, d) // a cluster
    }
    if (b === 0 && Math.random() < 0.55) comp(tOff, 0.06, 4)
    else if (b === 1 && Math.random() < 0.7) comp(tOn, 0.05, 3)
    else if (b === 2 && Math.random() < 0.45) comp(tOff, 0.055, 4)
    else if (b === 3 && Math.random() < 0.3) comp(tOn, 0.04, 3)
    // A walking left-hand sting now and then: the chord's root, an octave up.
    if (Math.random() < 0.08) this.piano(C3 * Math.pow(2, (chord.bass[0] + 12) / 12), tOn, 0.07 * band, d)
    // The brass section answers the lead now and then with a soft riff.
    if (band > 0.35 && d < 0.8) {
      for (const [rb, rh] of RIFFS[this.bar]) {
        if (rb !== b || Math.random() > 0.55) continue
        const t = (rh ? tOff : tOn) + loose()
        chord.comp.slice(0, 3).forEach((n) => this.horn(C3 * 2 * Math.pow(2, this.wrong(n, d * 1.4) / 12), t, 0.035 * band, pair * 0.45, d))
      }
    }
    // Drums, played with brushes: the swung ride pattern (spang-a-lang), a chick of the hat on 2 and 4,
    // a feathered kick you feel more than hear, a soft swish of snare, and the odd accent.
    if (drums > 0.02) {
      this.ride(tOn + loose(), (b === 0 ? 0.075 : 0.065) * drums)
      if (b === 1 || b === 3) { this.ride(tOff + loose(), 0.05 * drums); this.hat(tOn, 0.11 * drums) }
      this.kick(tOn, 0.07 * drums)
      this.brush(tOn + (tOff - tOn) * 0.3, 0.035 * drums)
      if (Math.random() < 0.18) this.snare(tOff, 0.06 * drums) // a comped snare
      if (b === 3 && this.bar === 3 && Math.random() < 0.5) { this.snare(tOff, 0.1 * drums); this.snare(tOn + (tOff - tOn) * 0.5, 0.07 * drums) } // fill at the turnaround
    }
    // Old record: a faint crackle.
    if (Math.random() < 0.18 * (1 - d)) this.crackle(tOn + Math.random() * pair)
    // The lead: a phrase of a few bars' worth, built on the chords with chromatic passing notes.
    if (b === 0 && Math.random() < 0.65 * band) this.newPhrase(JAZZ[this.bar * 2], JAZZ[this.bar * 2 + 1])
    for (const note of this.lead) {
      if (note.beat === b) this.trumpet(C3 * 2 * Math.pow(2, this.wrong(note.semi, d) / 12), (note.half ? tOff : tOn) + loose(), 0.05 * band, Math.min(0.75, pair * 0.5 * note.len), d)
    }
  }

  /** A bebop-ish line: chord tones on the strong beats, chromatic and scale steps between them. */
  private newPhrase(c0: JazzChord, c1: JazzChord): void {
    this.lead = []
    // Semitones above C4 (261.6 Hz).
    let pitch = KEY + [0, 7, 12][Math.floor(Math.random() * 3)]
    const dir0 = Math.random() < 0.5 ? 1 : -1
    let dir = dir0
    let pos = Math.random() < 0.5 ? 0 : 1
    const count = 3 + Math.floor(Math.random() * 5)
    const nearTone = (tones: number[], from: number): number => {
      let best = from
      let bestD = 99
      for (let p = from - 5; p <= from + 5; p++) {
        if (tones.includes(((p % 12) + 12) % 12) && Math.abs(p - from) < bestD) { bestD = Math.abs(p - from); best = p }
      }
      return best
    }
    for (let i = 0; i < count && pos < 8; i++) {
      const chord = pos < 4 ? c0 : c1
      if (pos % 2 === 0 || i === count - 1) pitch = nearTone(chord.tones, pitch + dir * (1 + Math.floor(Math.random() * 3)))
      else pitch += dir * (Math.random() < 0.6 ? 1 : 2) // a passing note
      if (Math.random() < 0.2) dir = -dir
      if (pitch > KEY + 19) { pitch -= 12; dir = -1 }
      if (pitch < KEY - 3) { pitch += 12; dir = 1 }
      this.lead.push({ beat: Math.floor(pos / 2), half: pos % 2, semi: pitch, len: i === count - 1 ? 3 : Math.random() < 0.2 ? 1.6 : 0.75 })
      pos += Math.random() < 0.7 ? 1 : 2
    }
  }

  private horn(freq: number, when: number, vol: number, dur: number, d: number): void {
    const ctx = this.ctx!
    const len = Math.max(0.12, dur)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, when)
    g.gain.linearRampToValueAtTime(vol, when + 0.035)
    g.gain.exponentialRampToValueAtTime(0.001, when + len)
    const f = ctx.createBiquadFilter()
    f.type = 'lowpass'
    f.frequency.setValueAtTime(700 + 1300 * (1 - d), when)
    f.frequency.linearRampToValueAtTime(1500, when + 0.06)
    f.frequency.exponentialRampToValueAtTime(600, when + len)
    f.connect(g)
    g.connect(this.musicBus)
    g.connect(this.reverbSend)
    for (const det of [-8, 8]) {
      const o = ctx.createOscillator()
      o.type = 'sawtooth'
      o.frequency.setValueAtTime(freq * 0.97, when) // lip the note up
      o.frequency.exponentialRampToValueAtTime(freq, when + 0.05)
      o.detune.value = det + (Math.random() - 0.5) * d * 70
      o.connect(f)
      o.start(when)
      o.stop(when + len + 0.05)
    }
  }

  /** Upright bass: a woody plucked fundamental with the finger snap on top. */
  private bass(freq: number, when: number, vol: number, dur: number, d: number): void {
    const ctx = this.ctx!
    const len = Math.max(0.22, dur)
    const out = ctx.createGain()
    out.gain.setValueAtTime(0, when)
    out.gain.linearRampToValueAtTime(vol, when + 0.01)
    out.gain.exponentialRampToValueAtTime(vol * 0.4, when + 0.14)
    out.gain.exponentialRampToValueAtTime(0.001, when + len)
    out.connect(this.musicBus)
    const detune = (Math.random() - 0.5) * (6 + d * 80)
    const sine = ctx.createOscillator()
    sine.type = 'sine'
    sine.frequency.value = freq
    sine.detune.value = detune
    sine.connect(out)
    const saw = ctx.createOscillator()
    saw.type = 'sawtooth'
    saw.frequency.value = freq
    saw.detune.value = detune
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.setValueAtTime(freq * 9, when)
    lp.frequency.exponentialRampToValueAtTime(freq * 1.6, when + 0.12)
    const sg = ctx.createGain()
    sg.gain.value = 0.5
    saw.connect(lp).connect(sg).connect(out)
    for (const o of [sine, saw]) { o.start(when); o.stop(when + len + 0.05) }
    // the finger on the string
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const nf = ctx.createBiquadFilter()
    nf.type = 'bandpass'
    nf.frequency.value = 900
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(vol * 0.4, when)
    ng.gain.exponentialRampToValueAtTime(0.0005, when + 0.025)
    n.connect(nf).connect(ng).connect(this.musicBus)
    n.start(when, Math.random())
    n.stop(when + 0.04)
  }

  /** Piano: two slightly detuned strings with a harmonic-rich tone, a hammer thud, and a darkening decay. */
  private piano(freq: number, when: number, vol: number, d: number): void {
    const ctx = this.ctx!
    const decay = Math.max(0.35, 1.6 - freq / 700) + d * 1.2
    vol *= 1 - 0.55 * d
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, when)
    g.gain.linearRampToValueAtTime(vol, when + 0.004)
    g.gain.exponentialRampToValueAtTime(vol * 0.3, when + 0.22)
    g.gain.exponentialRampToValueAtTime(0.0006, when + decay)
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.setValueAtTime(Math.min(9000, freq * 9), when)
    lp.frequency.exponentialRampToValueAtTime(Math.max(500, freq * 2), when + decay * 0.7)
    lp.connect(g)
    g.connect(this.musicBus)
    g.connect(this.reverbSend)
    const wander = (Math.random() - 0.5) * d * 90 // an out-of-tune upright
    for (const det of [-4, 3]) {
      const o = ctx.createOscillator()
      o.setPeriodicWave(this.pianoWave)
      o.frequency.value = freq
      o.detune.value = det + wander
      o.connect(lp)
      o.start(when)
      o.stop(when + decay + 0.05)
    }
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const nf = ctx.createBiquadFilter()
    nf.type = 'lowpass'
    nf.frequency.value = 1800
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(vol * 0.35, when)
    ng.gain.exponentialRampToValueAtTime(0.0005, when + 0.03)
    n.connect(nf).connect(ng).connect(this.musicBus)
    n.start(when, Math.random())
    n.stop(when + 0.05)
  }

  /** Muted trumpet: a reedy, nasal tone with a scoop into the note, late vibrato and a breath of air. */
  private trumpet(freq: number, when: number, vol: number, dur: number, d: number): void {
    const ctx = this.ctx!
    const len = Math.max(0.14, dur)
    const o = ctx.createOscillator()
    o.type = 'sawtooth'
    o.frequency.setValueAtTime(freq * 0.94, when)
    o.frequency.exponentialRampToValueAtTime(freq, when + 0.06)
    const v = ctx.createOscillator()
    v.frequency.value = 5 + d * 2.5
    const vg = ctx.createGain()
    vg.gain.setValueAtTime(0, when)
    vg.gain.linearRampToValueAtTime(freq * (0.005 + d * 0.03), when + Math.min(0.3, len * 0.8))
    v.connect(vg).connect(o.frequency)
    // Harmon-mute resonances
    const f1 = ctx.createBiquadFilter()
    f1.type = 'bandpass'
    f1.frequency.value = 1500 - d * 600
    f1.Q.value = 1.8
    const f2 = ctx.createBiquadFilter()
    f2.type = 'peaking'
    f2.frequency.value = 2600
    f2.gain.value = 2
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, when)
    g.gain.linearRampToValueAtTime(vol, when + 0.045)
    g.gain.setValueAtTime(vol * 0.9, when + len * 0.65)
    g.gain.exponentialRampToValueAtTime(0.001, when + len)
    o.connect(f1).connect(f2).connect(g)
    g.connect(this.musicBus)
    g.connect(this.reverbSend)
    o.start(when); v.start(when)
    o.stop(when + len + 0.05); v.stop(when + len + 0.05)
    // breath
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const nf = ctx.createBiquadFilter()
    nf.type = 'bandpass'
    nf.frequency.value = 3000
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(vol * 0.5, when)
    ng.gain.exponentialRampToValueAtTime(0.0005, when + 0.08)
    n.connect(nf).connect(ng).connect(this.musicBus)
    n.start(when, Math.random())
    n.stop(when + 0.1)
  }

  /** A ride cymbal "ting": filtered noise over a few inharmonic partials, ringing briefly. */
  private ride(when: number, vol: number): void {
    const ctx = this.ctx!
    const g = ctx.createGain()
    g.gain.setValueAtTime(vol, when)
    g.gain.exponentialRampToValueAtTime(vol * 0.25, when + 0.07)
    g.gain.exponentialRampToValueAtTime(0.0005, when + 0.5)
    g.connect(this.drumBus)
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = 'highpass'
    f.frequency.value = 7000
    n.connect(f).connect(g)
    n.start(when, Math.random())
    n.stop(when + 0.55)
    for (const fr of [3100, 4350, 5870, 7300]) {
      const o = ctx.createOscillator()
      o.type = 'square'
      o.frequency.value = fr * (0.98 + Math.random() * 0.04)
      const og = ctx.createGain()
      og.gain.value = 0.05
      const bp = ctx.createBiquadFilter()
      bp.type = 'bandpass'
      bp.frequency.value = fr
      bp.Q.value = 6
      o.connect(bp).connect(og).connect(g)
      o.start(when)
      o.stop(when + 0.5)
    }
  }

  private hat(when: number, vol: number): void {
    const ctx = this.ctx!
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = 'bandpass'
    f.frequency.value = 5200
    f.Q.value = 1.2
    const g = ctx.createGain()
    g.gain.setValueAtTime(vol, when)
    g.gain.exponentialRampToValueAtTime(0.0005, when + 0.05)
    n.connect(f).connect(g).connect(this.drumBus)
    n.start(when, Math.random())
    n.stop(when + 0.07)
  }

  /** The soft swish of a brush on the snare head. */
  private brush(when: number, vol: number): void {
    const ctx = this.ctx!
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = 'bandpass'
    f.frequency.value = 4200
    f.Q.value = 0.5
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, when)
    g.gain.linearRampToValueAtTime(vol, when + 0.05)
    g.gain.exponentialRampToValueAtTime(0.0005, when + 0.2)
    n.connect(f).connect(g).connect(this.drumBus)
    n.start(when, Math.random())
    n.stop(when + 0.22)
  }

  private kick(when: number, vol: number): void {
    const ctx = this.ctx!
    const o = ctx.createOscillator()
    o.type = 'sine'
    o.frequency.setValueAtTime(95, when)
    o.frequency.exponentialRampToValueAtTime(50, when + 0.09)
    const g = ctx.createGain()
    g.gain.setValueAtTime(vol, when)
    g.gain.exponentialRampToValueAtTime(0.0005, when + 0.2)
    o.connect(g).connect(this.drumBus)
    o.start(when)
    o.stop(when + 0.22)
  }

  private snare(when: number, vol: number): void {
    const ctx = this.ctx!
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = 'bandpass'
    f.frequency.value = 2400
    f.Q.value = 0.7
    const g = ctx.createGain()
    g.gain.setValueAtTime(vol, when)
    g.gain.exponentialRampToValueAtTime(0.0005, when + 0.13)
    n.connect(f).connect(g).connect(this.drumBus)
    n.start(when, Math.random())
    n.stop(when + 0.15)
    const o = ctx.createOscillator()
    o.type = 'triangle'
    o.frequency.value = 190
    const og = ctx.createGain()
    og.gain.setValueAtTime(vol * 0.6, when)
    og.gain.exponentialRampToValueAtTime(0.0005, when + 0.08)
    o.connect(og).connect(this.drumBus)
    o.start(when)
    o.stop(when + 0.1)
  }

  /** A pop from an old shellac record. */
  private crackle(when: number): void {
    const ctx = this.ctx!
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = 'highpass'
    f.frequency.value = 2500
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.012 + Math.random() * 0.02, when)
    g.gain.exponentialRampToValueAtTime(0.0003, when + 0.012)
    n.connect(f).connect(g).connect(this.drumBus)
    n.start(when, Math.random())
    n.stop(when + 0.02)
  }

  private thump(when: number, vol: number): void {
    const ctx = this.ctx!
    const o = ctx.createOscillator()
    o.type = 'sine'
    o.frequency.setValueAtTime(70, when)
    o.frequency.exponentialRampToValueAtTime(38, when + 0.18)
    const g = ctx.createGain()
    g.gain.setValueAtTime(vol, when)
    g.gain.exponentialRampToValueAtTime(0.0005, when + 0.3)
    o.connect(g).connect(this.drumBus)
    o.start(when)
    o.stop(when + 0.35)
  }

  // ------------------------------------------------------------ ambience

  private buildAmbience(): void {
    const ctx = this.ctx!
    const mkNoise = (): AudioBufferSourceNode => {
      const src = ctx.createBufferSource()
      src.buffer = this.noise
      src.loop = true
      src.start(0, Math.random() * 1.5)
      return src
    }
    // Wind: band-passed noise whose centre drifts.
    const wf = ctx.createBiquadFilter()
    wf.type = 'bandpass'
    wf.frequency.value = 420
    wf.Q.value = 0.7
    const wg = ctx.createGain()
    wg.gain.value = 0.04
    mkNoise().connect(wf).connect(wg).connect(this.ambBus)
    const drift = ctx.createOscillator()
    drift.frequency.value = 0.09
    const dg = ctx.createGain()
    dg.gain.value = 180
    drift.connect(dg).connect(wf.frequency)
    drift.start()
    this.wind = { gain: wg, filter: wf }
    // Rain: bright noise.
    const rf = ctx.createBiquadFilter()
    rf.type = 'highpass'
    rf.frequency.value = 1400
    this.rain = ctx.createGain()
    this.rain.gain.value = 0
    mkNoise().connect(rf).connect(this.rain).connect(this.ambBus)
  }

  private updateAmbience(now: number): void {
    const s = this.sample
    if (!s) return
    const t = this.ctx!.currentTime
    const rainy = s.weather === 'rain' ? 0.12 : s.weather === 'storm' ? 0.22 : 0
    this.rain.gain.setTargetAtTime(rainy, t, 1.2)
    const windy = 0.035 + (s.weather === 'storm' ? 0.12 : s.weather === 'cloudy' ? 0.03 : 0) + (this.tension * 0.05 + this.dread * 0.06)
    this.wind.gain.gain.setTargetAtTime(windy, t, 1.5)
    if (now < this.nextAmbientAt || s.paused) return
    const night = s.hour >= 20 || s.hour < 5
    if (night && s.weather !== 'storm' && s.weather !== 'rain') {
      // A little run of cricket chirps.
      const base = t + 0.05
      for (let i = 0; i < 4; i++) this.chirp(4300 + Math.random() * 200, base + i * 0.07, 0.012, 0.03)
      this.nextAmbientAt = now + 0.9 + Math.random() * 1.6
    } else if (s.hour >= 5 && s.hour < 19 && s.weather === 'clear' && s.corruption < 0.5) {
      // A bird.
      const f = 2200 + Math.random() * 1400
      const base = t + 0.05
      this.chirp(f, base, 0.025, 0.09, f * 1.3)
      if (Math.random() < 0.6) this.chirp(f * 1.1, base + 0.14, 0.02, 0.07, f * 1.4)
      this.nextAmbientAt = now + 4 + Math.random() * 9
    } else {
      this.nextAmbientAt = now + 3
    }
  }

  private chirp(freq: number, when: number, vol: number, dur: number, sweepTo?: number): void {
    const ctx = this.ctx!
    const o = ctx.createOscillator()
    o.type = 'sine'
    o.frequency.setValueAtTime(freq, when)
    if (sweepTo) o.frequency.exponentialRampToValueAtTime(sweepTo, when + dur)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, when)
    g.gain.linearRampToValueAtTime(vol, when + 0.01)
    g.gain.exponentialRampToValueAtTime(0.0005, when + dur)
    o.connect(g).connect(this.ambBus)
    o.start(when)
    o.stop(when + dur + 0.05)
  }

  // ----------------------------------------------------------------- sfx

  private onPointer(event: PointerEvent): void {
    const target = event.target
    if (!(target instanceof Element)) return
    const el = target.closest<HTMLElement>('button, select, input[type="checkbox"], input[type="range"], [role="button"], #mobile-nav button')
    if (!el) return
    if (el.closest('[data-self-sound]')) return // those sound for themselves
    if ((el as HTMLButtonElement).disabled) { this.play('error'); return }
    const custom = el.dataset.sfx as Sfx | undefined
    if (custom) { this.play(custom); return }
    if (el.closest('#mobile-nav')) {
      this.play(el.getAttribute('aria-pressed') === 'true' ? 'close' : 'open')
    } else if (el.id === 'debug-pause') {
      this.play(el.getAttribute('aria-pressed') === 'true' ? 'resume' : 'pause')
    } else if (el.id === 'debug-speed') {
      this.play('speed')
    } else if (el.hasAttribute('aria-expanded')) {
      this.play(el.getAttribute('aria-expanded') === 'true' ? 'close' : 'open')
    } else if (el.id === 'debug-story-log') {
      this.play('chronicle')
    } else if (el.matches('[data-agent-id], [data-agent-id] *')) {
      this.play('select')
    } else {
      this.play('click')
    }
  }

  /** The player picked a villager (card or map). */
  public selectSound(): void { this.play('select') }

  /** Thunder for a lightning strike; `far` from 0 (overhead) to 1. Follows the effects volume. */
  public thunder(far: number): void {
    if (this.settings.muted || !this.ctx || this.ctx.state !== 'running') return
    thunder(this.ctx, this.ambBus, this.noise, far, this.ctx.currentTime)
  }

  public play(name: Sfx): void {
    if (this.settings.muted || !this.ctx || this.ctx.state !== 'running') return
    const ctx = this.ctx
    const t = ctx.currentTime + 0.005
    switch (name) {
      case 'click': this.knock(t, 900, 0.22, 0.05); break
      case 'select': this.chime(t, 659, 0.12, 0.5); this.chime(t + 0.07, 880, 0.09, 0.5); break
      case 'open': this.knock(t, 600, 0.16, 0.06); this.chime(t + 0.04, 523, 0.1, 0.35); this.chime(t + 0.1, 784, 0.08, 0.4); break
      case 'close': this.knock(t, 500, 0.14, 0.06); this.chime(t + 0.03, 784, 0.08, 0.3); this.chime(t + 0.09, 523, 0.08, 0.35); break
      case 'toggle': this.knock(t, 1200, 0.18, 0.04); this.chime(t + 0.03, 988, 0.08, 0.3); break
      case 'error': this.knock(t, 180, 0.3, 0.12); break
      case 'pause': this.chime(t, 392, 0.14, 0.7); this.chime(t + 0.1, 294, 0.12, 0.8); break
      case 'resume': this.chime(t, 294, 0.12, 0.5); this.chime(t + 0.1, 392, 0.14, 0.7); break
      case 'speed': this.knock(t, 1100, 0.2, 0.04); this.knock(t + 0.07, 1500, 0.16, 0.04); break
      case 'confirm': this.chime(t, 523, 0.14, 0.6); this.chime(t + 0.1, 659, 0.14, 0.6); this.chime(t + 0.2, 784, 0.16, 0.9); break
      case 'chronicle': this.paper(t); this.chime(t + 0.12, 440, 0.1, 0.8); break
      case 'gavel': this.knock(t, 260, 0.6, 0.12); this.knock(t + 0.22, 260, 0.6, 0.12); this.knock(t + 0.44, 240, 0.7, 0.16); break
      case 'church_fall': {
        // the needle drags across the record...
        const n = ctx.createBufferSource()
        n.buffer = this.noise
        const nf = ctx.createBiquadFilter()
        nf.type = 'bandpass'
        nf.Q.value = 3
        nf.frequency.setValueAtTime(3500, t)
        nf.frequency.exponentialRampToValueAtTime(180, t + 0.9)
        const ng = ctx.createGain()
        ng.gain.setValueAtTime(0.4, t)
        ng.gain.exponentialRampToValueAtTime(0.001, t + 1)
        n.connect(nf).connect(ng).connect(this.sfxBus)
        n.start(t); n.stop(t + 1.1)
        // ...an organ cluster blasts out, and the church bell tolls three times, flat
        for (const semi of [0, 1, 6, 7, 15]) {
          const o = ctx.createOscillator()
          o.type = 'sawtooth'
          o.frequency.value = semis(A2, semi)
          const lp = ctx.createBiquadFilter()
          lp.type = 'lowpass'
          lp.frequency.setValueAtTime(2200, t + 0.3)
          lp.frequency.exponentialRampToValueAtTime(400, t + 4)
          const og = ctx.createGain()
          og.gain.setValueAtTime(0, t + 0.3)
          og.gain.linearRampToValueAtTime(0.09, t + 0.45)
          og.gain.exponentialRampToValueAtTime(0.001, t + 4.5)
          o.connect(lp).connect(og)
          og.connect(this.sfxBus)
          og.connect(this.reverbSend)
          o.start(t + 0.3); o.stop(t + 4.6)
        }
        this.bell(t + 0.4, 196, 0.5, 7)
        this.bell(t + 2.0, 185, 0.42, 7)
        this.bell(t + 3.6, 175, 0.38, 8)
        this.bell(t + 0.45, 277, 0.3, 6)
        break
      }
      case 'toll': this.bell(t, 110, 0.35, 5); break
      case 'gong': this.bell(t, 82, 0.45, 6.5); this.bell(t + 0.05, 123, 0.2, 5); break
      case 'dawn': this.chime(t, 523, 0.1, 1.4); this.chime(t + 0.25, 659, 0.1, 1.4); this.chime(t + 0.5, 784, 0.1, 1.8); break
      case 'madness': {
        const o = ctx.createOscillator()
        o.type = 'sawtooth'
        o.frequency.setValueAtTime(300, t)
        o.frequency.exponentialRampToValueAtTime(1100, t + 1.4)
        const o2 = ctx.createOscillator()
        o2.type = 'sawtooth'
        o2.frequency.setValueAtTime(318, t)
        o2.frequency.exponentialRampToValueAtTime(1180, t + 1.4)
        const f = ctx.createBiquadFilter()
        f.type = 'bandpass'
        f.frequency.value = 1300
        f.Q.value = 3
        const g = ctx.createGain()
        g.gain.setValueAtTime(0, t)
        g.gain.linearRampToValueAtTime(0.09, t + 0.9)
        g.gain.exponentialRampToValueAtTime(0.001, t + 2)
        o.connect(f); o2.connect(f); f.connect(g).connect(this.sfxBus); g.connect(this.reverbSend)
        o.start(t); o2.start(t); o.stop(t + 2.1); o2.stop(t + 2.1)
        break
      }
      case 'demon': {
        const sub = ctx.createOscillator()
        sub.type = 'sine'
        sub.frequency.setValueAtTime(70, t)
        sub.frequency.exponentialRampToValueAtTime(28, t + 3)
        const g = ctx.createGain()
        g.gain.setValueAtTime(0, t)
        g.gain.linearRampToValueAtTime(0.6, t + 0.05)
        g.gain.exponentialRampToValueAtTime(0.001, t + 4)
        sub.connect(g).connect(this.sfxBus)
        sub.start(t); sub.stop(t + 4.1)
        const n = ctx.createBufferSource()
        n.buffer = this.noise
        const nf = ctx.createBiquadFilter()
        nf.type = 'lowpass'
        nf.frequency.setValueAtTime(900, t)
        nf.frequency.exponentialRampToValueAtTime(80, t + 3)
        const ng = ctx.createGain()
        ng.gain.setValueAtTime(0.35, t)
        ng.gain.exponentialRampToValueAtTime(0.001, t + 3)
        n.connect(nf).connect(ng).connect(this.sfxBus)
        ng.connect(this.reverbSend)
        n.start(t); n.stop(t + 3.1)
        this.bell(t + 0.1, 55, 0.3, 6)
        break
      }
    }
  }

  // ------------------------------------------------------- world sounds
  // Positional effects: the caller works out `gain` (0..1) from the distance to the camera.

  private lastWorldAt = 0
  private engine: { osc: OscillatorNode; sub: OscillatorNode; gain: GainNode; filter: BiquadFilterNode; lfo: OscillatorNode } | null = null
  private engineAt = 0

  private worldReady(gain: number): boolean {
    if (gain < 0.02 || this.settings.muted || !this.ctx || this.ctx.state !== 'running') return false
    const now = performance.now()
    if (now - this.lastWorldAt < 22) return false // never a machine-gun of overlapping clicks
    this.lastWorldAt = now
    return true
  }

  /** A footfall. `surface`: cobble/tarmac ring a little, earth and grass are muffled. */
  public footstep(gain: number, surface: 'hard' | 'soft'): void {
    if (!this.worldReady(gain)) return
    const ctx = this.ctx!
    const t = ctx.currentTime + 0.002
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = 'bandpass'
    f.frequency.value = (surface === 'hard' ? 1700 : 520) * (0.85 + Math.random() * 0.3)
    f.Q.value = surface === 'hard' ? 1.4 : 0.8
    const g = ctx.createGain()
    const v = gain * (surface === 'hard' ? 0.2 : 0.14)
    g.gain.setValueAtTime(v, t)
    g.gain.exponentialRampToValueAtTime(0.0006, t + (surface === 'hard' ? 0.05 : 0.08))
    n.connect(f).connect(g).connect(this.sfxBus)
    n.start(t, Math.random())
    n.stop(t + 0.1)
    if (surface === 'hard') this.knock(t, 240 + Math.random() * 60, gain * 0.05, 0.04)
  }

  /** A door on its hinges: a latch and a creak opening, a thud closing. */
  public door(opening: boolean, gain: number): void {
    if (!this.worldReady(gain)) return
    const ctx = this.ctx!
    const t = ctx.currentTime + 0.005
    if (opening) {
      this.knock(t, 330, gain * 0.14, 0.05) // the latch
      const o = ctx.createOscillator()
      o.type = 'sawtooth'
      o.frequency.setValueAtTime(150, t + 0.04)
      o.frequency.linearRampToValueAtTime(240 + Math.random() * 60, t + 0.3)
      const f = ctx.createBiquadFilter()
      f.type = 'bandpass'
      f.frequency.value = 700
      f.Q.value = 4
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, t + 0.04)
      g.gain.linearRampToValueAtTime(gain * 0.05, t + 0.12)
      g.gain.exponentialRampToValueAtTime(0.0005, t + 0.34)
      o.connect(f).connect(g).connect(this.sfxBus)
      o.start(t + 0.04)
      o.stop(t + 0.4)
    } else {
      this.knock(t, 140, gain * 0.32, 0.11)
      this.knock(t + 0.03, 300, gain * 0.1, 0.05)
    }
  }

  /** A hoof on packed road. */
  public hoof(gain: number): void {
    if (!this.worldReady(gain)) return
    const t = this.ctx!.currentTime + 0.002
    this.knock(t, 420, gain * 0.22, 0.05)
    this.knock(t + 0.002, 900, gain * 0.1, 0.03)
  }

  /** A rubber-bulb horn: two blats, the Model T's "ah-oo-gah" in miniature. */
  public honk(gain: number): void {
    if (!this.worldReady(gain)) return
    const ctx = this.ctx!
    const t = ctx.currentTime + 0.005
    ;[0, 0.22].forEach((dt, i) => {
      const o = ctx.createOscillator()
      o.type = 'square'
      o.frequency.setValueAtTime(i ? 330 : 392, t + dt)
      const f = ctx.createBiquadFilter()
      f.type = 'lowpass'
      f.frequency.value = 1400
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, t + dt)
      g.gain.linearRampToValueAtTime(gain * 0.1, t + dt + 0.02)
      g.gain.setValueAtTime(gain * 0.1, t + dt + 0.12)
      g.gain.exponentialRampToValueAtTime(0.0005, t + dt + 0.18)
      o.connect(f).connect(g).connect(this.sfxBus)
      o.start(t + dt)
      o.stop(t + dt + 0.2)
    })
  }

  /**
   * The nearest motor vehicle's engine, called every frame while one is in earshot.
   * `speed` 0..1 sets the pitch and chug rate; a lorry runs lower and louder.
   */
  public engineNote(gain: number, speed: number, heavy: boolean): void {
    if (this.settings.muted || !this.ctx || this.ctx.state !== 'running') return
    const ctx = this.ctx
    if (!this.engine) {
      const osc = ctx.createOscillator(); osc.type = 'sawtooth'
      const sub = ctx.createOscillator(); sub.type = 'square'
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.Q.value = 2
      const gainNode = ctx.createGain(); gainNode.gain.value = 0
      const chug = ctx.createGain(); chug.gain.value = 0.5
      const lfo = ctx.createOscillator(); lfo.type = 'square'
      const depth = ctx.createGain(); depth.gain.value = 0.45
      lfo.connect(depth).connect(chug.gain) // the cylinders firing: amplitude pulses
      osc.connect(filter); sub.connect(filter)
      filter.connect(chug).connect(gainNode).connect(this.sfxBus)
      osc.start(); sub.start(); lfo.start()
      this.engine = { osc, sub, gain: gainNode, filter, lfo }
    }
    const e = this.engine
    const t = ctx.currentTime
    const base = (heavy ? 38 : 52) + speed * (heavy ? 22 : 30)
    e.osc.frequency.setTargetAtTime(base, t, 0.1)
    e.sub.frequency.setTargetAtTime(base * 0.5, t, 0.1)
    e.lfo.frequency.setTargetAtTime(5 + speed * 9, t, 0.1)
    e.filter.frequency.setTargetAtTime(220 + speed * 260, t, 0.1)
    e.gain.gain.setTargetAtTime(gain * (heavy ? 0.1 : 0.07) * (0.55 + speed * 0.45), t, 0.12)
    this.engineAt = performance.now()
  }

  /** Called every frame: let the engine die away when no vehicle is near. */
  public engineIdle(): void {
    if (this.engine && this.ctx && performance.now() - this.engineAt > 250) this.engine.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.15)
  }

  /** A short wooden knock. */
  private knock(when: number, freq: number, vol: number, dur: number): void {
    const ctx = this.ctx!
    const o = ctx.createOscillator()
    o.type = 'triangle'
    o.frequency.setValueAtTime(freq, when)
    o.frequency.exponentialRampToValueAtTime(freq * 0.5, when + dur)
    const g = ctx.createGain()
    g.gain.setValueAtTime(vol, when)
    g.gain.exponentialRampToValueAtTime(0.0008, when + dur)
    o.connect(g).connect(this.sfxBus)
    o.start(when)
    o.stop(when + dur + 0.02)
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const nf = ctx.createBiquadFilter()
    nf.type = 'bandpass'
    nf.frequency.value = freq * 2
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(vol * 0.5, when)
    ng.gain.exponentialRampToValueAtTime(0.0008, when + 0.025)
    n.connect(nf).connect(ng).connect(this.sfxBus)
    n.start(when, Math.random())
    n.stop(when + 0.04)
  }

  private chime(when: number, freq: number, vol: number, dur: number): void {
    const ctx = this.ctx!
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, when)
    g.gain.linearRampToValueAtTime(vol, when + 0.005)
    g.gain.exponentialRampToValueAtTime(0.0008, when + dur)
    g.connect(this.sfxBus)
    g.connect(this.reverbSend)
    for (const [m, a] of [[1, 1], [2.76, 0.25]] as const) {
      const o = ctx.createOscillator()
      o.type = 'sine'
      o.frequency.value = freq * m
      const og = ctx.createGain()
      og.gain.value = a
      o.connect(og).connect(g)
      o.start(when)
      o.stop(when + dur + 0.05)
    }
  }

  private bell(when: number, freq: number, vol: number, dur: number, bus: AudioNode = this.sfxBus): void {
    const ctx = this.ctx!
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, when)
    g.gain.linearRampToValueAtTime(vol, when + 0.01)
    g.gain.exponentialRampToValueAtTime(0.0005, when + dur)
    g.connect(bus)
    g.connect(this.reverbSend)
    for (const [m, a] of [[1, 1], [2.0, 0.5], [2.4, 0.35], [3.0, 0.25], [4.1, 0.15]] as const) {
      const o = ctx.createOscillator()
      o.type = 'sine'
      o.frequency.value = freq * m
      const og = ctx.createGain()
      og.gain.setValueAtTime(a, when)
      og.gain.exponentialRampToValueAtTime(0.001, when + dur / (1 + m * 0.4))
      o.connect(og).connect(g)
      o.start(when)
      o.stop(when + dur + 0.05)
    }
  }

  private paper(when: number): void {
    const ctx = this.ctx!
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = 'highpass'
    f.frequency.value = 2500
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, when)
    g.gain.linearRampToValueAtTime(0.1, when + 0.04)
    g.gain.linearRampToValueAtTime(0.04, when + 0.09)
    g.gain.linearRampToValueAtTime(0.09, when + 0.14)
    g.gain.exponentialRampToValueAtTime(0.0005, when + 0.3)
    n.connect(f).connect(g).connect(this.sfxBus)
    n.start(when, Math.random())
    n.stop(when + 0.35)
  }

  // ------------------------------------------------------------- driving

  /** Called every frame by the simulation; cheap. */
  public update(sample: AudioSample): void {
    this.sample = sample
    if (!this.ctx || this.ctx.state !== 'running' || this.settings.muted) return
    const wall = performance.now()
    if (wall - this.lastSampleAt < 250) return
    this.lastSampleAt = wall
    const now = this.ctx.currentTime
    this.updateFinale(sample, now)
    this.updateMusic(now)
    this.updateAmbience(now)
    this.reactToChanges(sample)
  }

  // A pause silences it, except at the ending itself, when the village stops and the music does not.
  private updateFinale(s: AudioSample, now: number): void {
    const on = !this.off.has('finale') && (this.forceFinale || s.ended || (s.endTimes && !s.paused))
    if (on !== this.finaleOn) {
      this.finaleOn = on
      if (on) this.finale.start(now + 0.1)
      this.applyVolumes()
    }
    if (on) this.finale.schedule(now + 0.8)
  }

  private reactToChanges(s: AudioSample): void {
    const p = this.prev
    this.prev = s
    if (!p) {
      if (s.churchConverted) { this.conv = 1; this.dread = Math.max(this.dread, 0.62) } // loaded into a fallen village
      return
    }
    if (s.churchConverted && !p.churchConverted) {
      // the church falls: the band stops dead, the score darkens at once, and the organ and the bell take over
      this.bandSilentUntil = this.ctx!.currentTime + 3.2
      this.dread = Math.max(this.dread, 0.62)
      this.play('church_fall')
    } else if (s.demon && !p.demon) this.play('demon')
    else if (s.crisis && !p.crisis) this.play('gong')
    else if (s.alive < p.alive) this.play('toll')
    else if (s.madCount > p.madCount) this.play('madness')
    else if (s.policyCount > p.policyCount) this.play('gavel')
    else if (s.storyReady > p.storyReady) this.play('chronicle')
    else if (p.hour === 5 && s.hour === 6 && !s.paused) this.play('dawn')
  }
}

export const audio = new AudioManager()
