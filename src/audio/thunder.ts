// One clap of thunder, synthesised: a tearing crack when the strike is close, a low boom, and a rolling
// rumble. The farther off it is, the later, quieter and duller it arrives.

/** `far` runs from 0 (overhead) to 1 (away over the hills). */
export function thunder(ctx: BaseAudioContext, out: AudioNode, noise: AudioBuffer, far: number, when: number): void {
  const near = 1 - Math.max(0, Math.min(1, far))
  // light first: the sound follows the flash by a moment, or by a few seconds
  const t = when + 0.08 + (1 - near) * 2.4
  // well above the rain it has to be heard through
  const bus = ctx.createGain()
  bus.gain.value = 2.6
  bus.connect(out)

  const burst = (at: number, dur: number, type: BiquadFilterType, freq: number, peak: number, attack: number): { filter: BiquadFilterNode; gain: GainNode } => {
    const src = ctx.createBufferSource()
    src.buffer = noise
    src.loop = true
    src.playbackRate.value = 0.8 + Math.random() * 0.4
    const filter = ctx.createBiquadFilter()
    filter.type = type
    filter.frequency.value = freq
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(peak, at + attack)
    gain.gain.exponentialRampToValueAtTime(0.0005, at + dur)
    src.connect(filter).connect(gain).connect(bus)
    src.start(at, Math.random() * noise.duration)
    src.stop(at + dur + 0.05)
    return { filter, gain }
  }

  // the crack: several jagged tears in quick succession, only heard from close by
  if (near > 0.45) {
    const sharp = (near - 0.45) / 0.55
    let at = t
    for (let i = 0; i < 4; i++) {
      burst(at, 0.07 + Math.random() * 0.12, 'highpass', 900 + Math.random() * 1400, sharp * (0.5 - i * 0.08), 0.004)
      at += 0.03 + Math.random() * 0.07
    }
    burst(t, 0.6, 'bandpass', 700, sharp * 0.6, 0.01)
  }

  // the rumble: low noise whose loudness rolls up and down as the sound comes back off the hills
  const length = 3.5 + Math.random() * 2 + (1 - near) * 1.5
  const level = 0.45 + near * 0.75
  const { filter, gain } = burst(t + 0.05, length, 'lowpass', 220 + near * 380, level, 0.08 + (1 - near) * 0.5)
  gain.gain.cancelScheduledValues(t + 0.05)
  gain.gain.setValueAtTime(0, t + 0.05)
  let at = t + 0.13 + (1 - near) * 0.5
  gain.gain.linearRampToValueAtTime(level, at)
  while (at < t + length - 0.7) {
    at += 0.18 + Math.random() * 0.35
    const fade = 1 - (at - t) / length
    gain.gain.linearRampToValueAtTime(level * fade * (0.35 + Math.random() * 0.75), at)
  }
  gain.gain.linearRampToValueAtTime(0, t + length)
  filter.frequency.setValueAtTime(220 + near * 380, t)
  filter.frequency.exponentialRampToValueAtTime(95, t + length)

  // the boom under it
  const boom = ctx.createOscillator()
  boom.frequency.setValueAtTime(62 + near * 18, t)
  boom.frequency.exponentialRampToValueAtTime(28, t + 1.2)
  const bg = ctx.createGain()
  bg.gain.setValueAtTime(0, t)
  bg.gain.linearRampToValueAtTime(0.15 + near * 0.35, t + 0.03)
  bg.gain.exponentialRampToValueAtTime(0.0005, t + 1.4)
  boom.connect(bg).connect(bus)
  boom.start(t)
  boom.stop(t + 1.5)
}
