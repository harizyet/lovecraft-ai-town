// The end-of-the-world theme: an original dirge for a rite, a Latin choir chanting over a low drone and a
// tolling bell, in E with a flattened second. Synthesised like the rest of the sound, and scheduled a little ahead
// on the audio clock. The words are our own.

const E2 = 82.41
const BPM = 60
const STEP = 60 / BPM / 4 // a sixteenth
const hz = (semi: number): number => E2 * Math.pow(2, semi / 12)

// one chord to a bar: root (semitones above E) and its third
const BARS: { root: number; third: number; fifth?: number }[] = [
  { root: 0, third: 3 }, { root: 1, third: 4 }, { root: 0, third: 3 }, { root: -4, third: 4 },
  { root: 5, third: 3 }, { root: 1, third: 4 }, { root: -5, third: 3, fifth: 6 }, { root: 0, third: 3 },
]
// The words are a congregation's, to whatever it has found to worship.
// The choir's line, a bar at a time: [step, semitones above E3, length in steps, syllable]
// Veni domine, qui sub terra dormis, te adoramus, audi nos, tibi sanguinem damus, surge surge, accipe nos:
// come lord, you who sleep beneath the earth, we adore you, hear us, to you we give our blood, rise, receive us.
const CHANT: [number, number, number, string][][] = [
  [[0, 12, 4, 've'], [4, 13, 4, 'ni'], [8, 12, 3, 'do'], [11, 8, 2, 'mi'], [13, 12, 3, 'ne']],
  [[0, 13, 4, 'qui'], [4, 12, 3, 'sub'], [7, 8, 3, 'ter'], [10, 8, 2, 'ra'], [12, 10, 2, 'dor'], [14, 8, 2, 'mis']],
  [[0, 7, 3, 'te'], [3, 7, 2, 'a'], [5, 10, 3, 'do'], [8, 12, 5, 'ra'], [13, 8, 3, 'mus']],
  [[0, 8, 5, 'au'], [5, 10, 3, 'di'], [8, 12, 8, 'nos']],
  [[0, 17, 4, 'ti'], [4, 17, 2, 'bi'], [6, 15, 4, 'san'], [10, 13, 3, 'gui'], [13, 12, 3, 'nem']],
  [[0, 13, 8, 'da'], [8, 17, 8, 'mus']],
  [[0, 19, 4, 'sur'], [4, 17, 4, 'ge'], [8, 19, 4, 'sur'], [12, 17, 4, 'ge']],
  [[0, 14, 4, 'ac'], [4, 12, 4, 'ci'], [8, 13, 4, 'pe'], [12, 12, 4, 'nos']],
]
// Under the singing, and alone before it, the rite: a call in the first half of a bar, the answer in the second.
// Veni, veni. Audi nos. Surge, surge. Accipe nos.
const CALLS: [number, string][][] = [
  [[0, 've'], [2, 'ni'], [4, 've'], [6, 'ni']],
  [[0, 'au'], [2, 'di'], [4, 'nos']],
  [[0, 'sur'], [2, 'ge'], [4, 'sur'], [6, 'ge']],
  [[0, 'ac'], [2, 'ci'], [4, 'pe'], [6, 'nos']],
]
const CHANTING: [number, string][][] = CALLS.map((call) => [...call, ...call.map(([at, syllable]): [number, string] => [at + 8, syllable])])
// where the mouth sits for each vowel: its first three resonances
const VOWELS: Record<string, [number, number, number]> = {
  a: [750, 1150, 2600], e: [450, 1800, 2550], i: [320, 2150, 2900], o: [480, 820, 2600], u: [350, 680, 2500],
}
// consonants made of breath: [band, how long, how loud]
const BREATH: Record<string, [number, number, number]> = {
  s: [6000, 0.11, 0.05], x: [4500, 0.13, 0.05], f: [3800, 0.1, 0.03],
  t: [4200, 0.035, 0.09], c: [1900, 0.04, 0.09], g: [1500, 0.035, 0.07], d: [2800, 0.03, 0.06],
}
const INTRO_BARS = 4
const LOOP_BARS = 16 // after the introduction: the choir twice through

export class FinaleTheme {
  private next = 0
  private step = 0

  constructor(
    private ctx: BaseAudioContext,
    private out: AudioNode,
    private reverb: AudioNode,
    private noise: AudioBuffer,
  ) {}

  /** Begin again from the introduction. */
  public start(at: number): void {
    this.next = at
    this.step = 0
  }

  /** Lay down every note that falls before `until`. */
  public schedule(until: number): void {
    // after a stall (a hidden tab, a pause) carry on from here, not all at once
    if (this.next < this.ctx.currentTime) this.next = this.ctx.currentTime + 0.05
    while (this.next < until) {
      this.play(this.step, this.next)
      this.step++
      this.next += STEP
    }
  }

  private play(step: number, t: number): void {
    const inBar = step % 16
    const played = Math.floor(step / 16)
    const bar = played < INTRO_BARS ? played : (played - INTRO_BARS) % LOOP_BARS
    const full = played >= INTRO_BARS
    const chord = BARS[bar % BARS.length]

    // no running line and no stabs: a drone, a slow throb like breathing, and horns that swell and die
    if (inBar === 0) {
      this.drone(hz(chord.root - 12), t, STEP * 16, 0.17)
      for (const n of [0, chord.third, chord.fifth ?? 7]) this.drone(hz(chord.root + n), t, STEP * 16, full ? 0.028 : 0.016)
    }
    if (inBar === 0 || inBar === 8) this.drone(hz(chord.root), t, STEP * 5, 0.07)
    if (inBar === 0) {
      for (const n of [0, chord.third, chord.fifth ?? 7, 12]) this.sing(hz(chord.root + n), t, STEP * 15.5, full ? 0.03 : 0.035, 'o', 1.2)
    }

    for (const [at, syllable] of CHANTING[bar % CHANTING.length]) {
      if (at !== inBar) continue
      // in unison on the root, rising a semitone for the last answer of every fourth bar
      const note = chord.root + (bar % 4 === 3 && at >= 8 ? 1 : 0)
      const length = STEP * (syllable === 'nos' ? 3.2 : 1.7)
      if (!full && at < 8) {
        // before the singing starts, one voice leads and the rest answer
        this.sing(hz(note + 12), t, length, 0.11, syllable, 0.08)
      } else {
        const loud = full ? 0.085 : 0.17
        this.sing(hz(note - 12), t, length, loud * 0.9, syllable, 0.05)
        this.sing(hz(note), t, length, loud, syllable, 0.05)
      }
      this.consonants(t, length, syllable)
    }
    if (full) {
      for (const [at, semi, length, syllable] of CHANT[bar % CHANT.length]) {
        if (at !== inBar) continue
        // the deep voices and the men; a few women join, faintly, the second time through
        this.sing(hz(semi - 12), t, length * STEP, 0.08, syllable, 0.18)
        this.sing(hz(semi), t, length * STEP, 0.1, syllable, 0.18)
        if (bar >= 8) this.sing(hz(semi + 12), t, length * STEP, 0.03, syllable, 0.4)
        this.consonants(t, length * STEP, syllable)
      }
    }
    if (inBar === 0) this.bell(t, hz(bar % 2 ? 1 : 0))
  }

  private envelope(t: number, peak: number, attack: number, length: number, wet: number): GainNode {
    const gain = this.ctx.createGain()
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.linearRampToValueAtTime(peak, t + attack)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length)
    gain.connect(this.out)
    if (wet > 0) {
      const send = this.ctx.createGain()
      send.gain.value = wet
      gain.connect(send).connect(this.reverb)
    }
    return gain
  }

  private tone(type: OscillatorType, freq: number, t: number, length: number, into: AudioNode, detune = 0): void {
    const osc = this.ctx.createOscillator()
    osc.type = type
    osc.frequency.value = freq
    osc.detune.value = detune
    osc.connect(into)
    osc.start(t)
    osc.stop(t + length + 0.05)
  }

  private filtered(type: BiquadFilterType, freq: number, q: number, into: AudioNode): BiquadFilterNode {
    const filter = this.ctx.createBiquadFilter()
    filter.type = type
    filter.frequency.value = freq
    filter.Q.value = q
    filter.connect(into)
    return filter
  }

  // a held low note that comes and goes without any edge to it
  private drone(freq: number, t: number, length: number, peak: number): void {
    const low = this.filtered('lowpass', 420, 1, this.envelope(t, peak, length * 0.4, length * 1.1, 0.4))
    this.tone('sawtooth', freq, t, length * 1.1, low, -11)
    this.tone('sawtooth', freq, t, length * 1.1, low, 11)
  }

  // One syllable from a section of the choir: several slightly different throats shaped to its vowel.
  private sing(freq: number, t: number, length: number, peak: number, syllable: string, attack = 0.06): void {
    const vowels = syllable.match(/[aeiou]/g) ?? ['a']
    const gain = this.ctx.createGain()
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.linearRampToValueAtTime(peak, t + attack)
    gain.gain.setValueAtTime(peak, t + Math.max(attack, length * 0.75))
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length + 0.12)
    gain.connect(this.out)
    const send = this.ctx.createGain()
    send.gain.value = 0.9
    gain.connect(send).connect(this.reverb)

    const throat = this.ctx.createGain()
    VOWELS[vowels[0]].forEach((resonance, k) => {
      const level = this.ctx.createGain()
      level.gain.value = [1.3, 0.9, 0.45][k]
      level.connect(gain)
      const formant = this.filtered('bandpass', resonance, [5, 8, 10][k], level)
      // a diphthong ("cae") slides to its second vowel near the end
      if (vowels.length > 1) {
        formant.frequency.setValueAtTime(resonance, t + length * 0.6)
        formant.frequency.linearRampToValueAtTime(VOWELS[vowels[1]][k], t + length * 0.9)
      }
      throat.connect(formant)
    })
    throat.connect(this.filtered('lowpass', 420, 0.7, gain)) // chest
    // an m or an n is hummed before the mouth opens
    if (/^[mn]/.test(syllable)) {
      throat.gain.setValueAtTime(0.25, t)
      throat.gain.setValueAtTime(0.25, t + 0.08)
      throat.gain.linearRampToValueAtTime(1, t + 0.13)
    }
    for (const detune of [-19, -7, 6, 17]) {
      const wobble = this.ctx.createOscillator()
      wobble.frequency.value = 4.6 + Math.random() * 1.2
      const depth = this.ctx.createGain()
      depth.gain.value = 11
      const osc = this.ctx.createOscillator()
      osc.type = 'sawtooth'
      osc.frequency.value = freq
      osc.detune.value = detune
      wobble.connect(depth).connect(osc.detune)
      osc.connect(throat)
      for (const node of [wobble, osc]) {
        node.start(t)
        node.stop(t + length + 0.2)
      }
    }
  }

  private consonants(t: number, length: number, syllable: string): void {
    const [, before = '', after = ''] = /^([^aeiou]*)[aeiou]+(.*)$/.exec(syllable) ?? []
    const say = (letters: string, at: number): void => {
      for (const letter of letters) {
        const breath = BREATH[letter]
        if (breath) this.hiss(Math.max(this.ctx.currentTime, at), breath[1], 'bandpass', breath[0], breath[2])
      }
    }
    say(before, t - 0.03)
    say(after, t + length - 0.07)
  }

  private hiss(t: number, length: number, type: BiquadFilterType, freq: number, peak: number): void {
    const source = this.ctx.createBufferSource()
    source.buffer = this.noise
    source.connect(this.filtered(type, freq, 0.8, this.envelope(t, peak, 0.002, length, 0.3)))
    source.start(t)
    source.stop(t + length + 0.02)
  }

  private bell(t: number, freq: number): void {
    for (const [mult, peak] of [[1, 0.12], [2.4, 0.06], [5.1, 0.03]]) {
      this.tone('sine', freq * mult, t, 6, this.envelope(t, peak, 0.005, 6, 0.8))
    }
  }
}
