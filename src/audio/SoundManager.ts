/** Fully synthesised audio — no external sound files or network requests. */
import { clamp, skidIntensity } from '../core/types';
import { PHYSICS } from '../physics/CarPhysics';
import type { HornId } from '../core/Cosmetics';

/** The two notes of the horn (a major third: G4 + B4). */
const HORN_LOW = 392;
const HORN_HIGH = 494;

/**
 * A synthesised horn: a chord of oscillators through a resonant low-pass,
 * optionally wobbled by an LFO (pitch for sirens and squeeze horns,
 * loudness for a chirping beep). No samples, like every other sound.
 */
export interface HornVoice {
  notes: number[];
  wave: OscillatorType;
  cutoff: number;
  q: number;
  /** Loudness relative to the classic horn. */
  gain: number;
  lfo?: { target: 'pitch' | 'amp'; rate: number; depth: number; wave: OscillatorType };
}

export const HORN_VOICES: Record<HornId, HornVoice> = {
  classic: { notes: [HORN_LOW, HORN_HIGH], wave: 'square', cutoff: 1800, q: 4, gain: 1 },
  air: { notes: [233, 294, 349], wave: 'sawtooth', cutoff: 2600, q: 2, gain: 0.8 },
  truck: { notes: [110, 139], wave: 'sawtooth', cutoff: 650, q: 2.5, gain: 1.4 },
  squeeze: { notes: [520], wave: 'triangle', cutoff: 2400, q: 6, gain: 1.6, lfo: { target: 'pitch', rate: 9, depth: 70, wave: 'sine' } },
  twotone: { notes: [660], wave: 'square', cutoff: 2200, q: 3, gain: 0.9, lfo: { target: 'pitch', rate: 2.4, depth: 110, wave: 'square' } },
  beep: { notes: [1318, 1568], wave: 'triangle', cutoff: 4200, q: 1, gain: 1.2, lfo: { target: 'amp', rate: 7, depth: 1, wave: 'square' } },
};

/**
 * How loud another car's horn is for this listener: full in your own car,
 * fading with distance for rivals so a toot across the circuit is a whisper.
 */
export function hornLevel(own: boolean, distance: number): number {
  if (own) return 1;
  if (!Number.isFinite(distance)) return 0.25;
  return clamp(1 / (1 + distance / 22), 0.08, 0.8);
}

/** Mixer levels, each 0..1 (1 = the designed level). */
export interface SoundLevels {
  master: number;
  engine: number;
  effects: number;
  horn: number;
}

export class SoundManager {
  enabled = true;
  private ctx?: AudioContext;
  private master?: GainNode;
  /** Sub-mixes: engine + tyres, one-shot effects and the horn. */
  private engineBus?: GainNode;
  private fxBus?: GainNode;
  private hornBus?: GainNode;
  levels: SoundLevels = { master: 1, engine: 1, effects: 1, horn: 1 };
  private engineGain?: GainNode;
  private engineOsc?: OscillatorNode;
  private engineFilter?: BiquadFilterNode;
  private engineSub?: OscillatorNode;
  private subGain?: GainNode;
  private engineWhine?: OscillatorNode;
  private whineGain?: GainNode;
  private squealGain?: GainNode;
  private squealFilter?: BiquadFilterNode;
  private sirenGain?: GainNode;
  private sirenOsc?: OscillatorNode;
  private noiseBuffer?: AudioBuffer;
  /** One voice per horn sound in use, built the first time it sounds. */
  private hornVoices = new Map<HornId, GainNode>();
  /** Push-to-pass layer: a bright motor overtone while boosting and an air
   * rush while the DRS flap is open. */
  private boostOsc?: OscillatorNode;
  private boostGain?: GainNode;
  private airGain?: GainNode;
  /** What is pushing the heard car, and when that was last reported. */
  private pushKind: 'boost' | 'drs' | null = null;
  private pushAt = -Infinity;
  /** Smoothed 0..1 boost level, which bends the motor pitch up. */
  private boostLevel = 0;

  /** Must be called from a user gesture. Safe to call repeatedly. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      const ctx = new AudioContext();
      this.ctx = ctx;
      const master = ctx.createGain();
      master.gain.value = this.enabled ? 0.32 * this.levels.master : 0;
      master.connect(ctx.destination);
      this.master = master;
      const bus = (level: number) => {
        const g = ctx.createGain();
        g.gain.value = level;
        g.connect(master);
        return g;
      };
      this.engineBus = bus(this.levels.engine);
      this.fxBus = bus(this.levels.effects);
      this.hornBus = bus(this.levels.horn);

      // A single sawtooth buzzed like a lawnmower. Layer a square sub-octave
      // for low-end punch, a resonant low-pass for the "electric motor" body,
      // and a quiet high whine that rises with revs like a slot-car motor.
      const engineFilter = ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 800;
      engineFilter.Q.value = 3.2;

      const engineOsc = ctx.createOscillator();
      engineOsc.type = 'sawtooth';
      engineOsc.frequency.value = 70;
      const engineGain = ctx.createGain();
      engineGain.gain.value = 0;
      engineOsc.connect(engineFilter);
      engineFilter.connect(engineGain);
      engineGain.connect(this.engineBus);

      const engineSub = ctx.createOscillator();
      engineSub.type = 'square';
      engineSub.frequency.value = 35;
      const subGain = ctx.createGain();
      subGain.gain.value = 0;
      engineSub.connect(subGain).connect(engineFilter);

      const engineWhine = ctx.createOscillator();
      engineWhine.type = 'sine';
      engineWhine.frequency.value = 200;
      const whineGain = ctx.createGain();
      whineGain.gain.value = 0;
      engineWhine.connect(whineGain).connect(this.engineBus);

      engineOsc.start();
      engineSub.start();
      engineWhine.start();
      this.engineOsc = engineOsc;
      this.engineFilter = engineFilter;
      this.engineGain = engineGain;
      this.engineSub = engineSub;
      this.subGain = subGain;
      this.engineWhine = engineWhine;
      this.whineGain = whineGain;

      // Tyre squeal: filtered looping white noise. Its centre frequency rises
      // with grip load so the strain reads as a rising, scrubby scream.
      const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buffer;
      const squealSource = ctx.createBufferSource();
      squealSource.buffer = buffer;
      squealSource.loop = true;
      const squealFilter = ctx.createBiquadFilter();
      squealFilter.type = 'bandpass';
      squealFilter.frequency.value = 1900;
      squealFilter.Q.value = 6;
      const squealGain = ctx.createGain();
      squealGain.gain.value = 0;
      squealSource.connect(squealFilter).connect(squealGain).connect(this.engineBus);
      squealSource.start();
      this.squealGain = squealGain;
      this.squealFilter = squealFilter;

      // Safety-car siren.
      const sirenOsc = ctx.createOscillator();
      sirenOsc.type = 'sine';
      sirenOsc.frequency.value = 700;
      const sirenGain = ctx.createGain();
      sirenGain.gain.value = 0;
      sirenOsc.connect(sirenGain).connect(this.fxBus);
      sirenOsc.start();
      this.sirenOsc = sirenOsc;
      this.sirenGain = sirenGain;

      // Horn: two detuned square waves a major third apart through a
      // resonant low-pass — the classic two-tone "beep-beep" of a car horn.
      // The unlockable horns are built the same way on first use.
      this.hornVoice('classic');

      // Push-to-pass: boost is an extra, higher motor overtone through a
      // resonant band-pass (the motor straining on the extra voltage); DRS
      // is a soft rush of air through a high-pass, the flap opening.
      const boostFilter = ctx.createBiquadFilter();
      boostFilter.type = 'bandpass';
      boostFilter.frequency.value = 1400;
      boostFilter.Q.value = 2.5;
      const boostOsc = ctx.createOscillator();
      boostOsc.type = 'sawtooth';
      boostOsc.frequency.value = 300;
      const boostGain = ctx.createGain();
      boostGain.gain.value = 0;
      boostOsc.connect(boostFilter).connect(boostGain).connect(this.engineBus);
      boostOsc.start();
      this.boostOsc = boostOsc;
      this.boostGain = boostGain;
      const air = ctx.createBufferSource();
      air.buffer = buffer;
      air.loop = true;
      const airFilter = ctx.createBiquadFilter();
      airFilter.type = 'highpass';
      airFilter.frequency.value = 2400;
      const airGain = ctx.createGain();
      airGain.gain.value = 0;
      air.connect(airFilter).connect(airGain).connect(this.engineBus);
      air.start();
      this.airGain = airGain;
    } catch (err) {
      console.warn('Audio unavailable', err);
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.applyLevels();
  }

  /** Set the mixer (Settings → Sound). Values are clamped to 0..1. */
  setLevels(levels: Partial<SoundLevels>): void {
    for (const key of ['master', 'engine', 'effects', 'horn'] as const) {
      const v = levels[key];
      if (typeof v === 'number' && Number.isFinite(v)) this.levels[key] = clamp(v, 0, 1);
    }
    this.applyLevels();
  }

  private applyLevels(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.master?.gain.setTargetAtTime(this.enabled ? 0.32 * this.levels.master : 0, t, 0.05);
    this.engineBus?.gain.setTargetAtTime(this.levels.engine, t, 0.05);
    this.fxBus?.gain.setTargetAtTime(this.levels.effects, t, 0.05);
    this.hornBus?.gain.setTargetAtTime(this.levels.horn, t, 0.05);
  }

  /** `gripLoad` is demand / available grip — passed in by the game each frame. */
  update(speed: number, throttle: number, slide: number, safetyActive: boolean, gripLoad = 0): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const speedFrac = clamp(speed / PHYSICS.maxSpeed, 0, 1);
    // A push report goes stale unless it is renewed every frame.
    const pushing = t - this.pushAt < 0.2 ? this.pushKind : null;
    this.boostLevel += ((pushing === 'boost' ? 1 : 0) - this.boostLevel) * 0.25;
    // Boost bends the motor note up, like a motor on extra voltage.
    const revs = (52 + speed * 5.9 + throttle * 20) * (1 + 0.14 * this.boostLevel);
    if (this.boostOsc && this.boostGain) {
      this.boostOsc.frequency.setTargetAtTime(revs * 3.1, t, 0.05);
      this.boostGain.gain.setTargetAtTime(pushing === 'boost' ? 0.035 + speedFrac * 0.02 : 0, t, 0.06);
    }
    this.airGain?.gain.setTargetAtTime(pushing === 'drs' ? 0.02 + speedFrac * 0.05 : 0, t, 0.12);

    if (this.engineOsc && this.engineGain && this.engineFilter) {
      this.engineOsc.frequency.setTargetAtTime(revs, t, 0.07);
      this.engineFilter.frequency.setTargetAtTime(380 + speed * 30 + throttle * 260, t, 0.09);
      this.engineGain.gain.setTargetAtTime(0.045 + throttle * 0.085 + speedFrac * 0.03, t, 0.08);
    }
    if (this.engineSub && this.subGain) {
      this.engineSub.frequency.setTargetAtTime(revs * 0.5, t, 0.07);
      this.subGain.gain.setTargetAtTime(0.014 + throttle * 0.024, t, 0.08);
    }
    if (this.engineWhine && this.whineGain) {
      this.engineWhine.frequency.setTargetAtTime(revs * 2.4 + 120, t, 0.06);
      this.whineGain.gain.setTargetAtTime((0.004 + throttle * 0.012) * (0.3 + speedFrac * 0.7), t, 0.08);
    }

    const squeal = skidIntensity(slide, gripLoad, speed);
    // Louder overall with a wider frequency sweep: the screech should be an
    // unmissable, rising scream as the corner eats up the grip budget.
    if (this.squealGain) this.squealGain.gain.setTargetAtTime(Math.min(0.23, squeal * 0.21), t, 0.04);
    if (this.squealFilter) this.squealFilter.frequency.setTargetAtTime(1250 + squeal * 1150, t, 0.06);

    if (this.sirenOsc && this.sirenGain) {
      this.sirenOsc.frequency.setTargetAtTime(safetyActive ? 700 + Math.sin(t * 9) * 230 : 700, t, 0.02);
      this.sirenGain.gain.setTargetAtTime(safetyActive ? 0.10 : 0, t, 0.1);
    }
  }

  /** Push-to-pass on the heard car this frame (call every frame; it goes
   * quiet by itself when the calls stop). */
  push(kind: 'boost' | 'drs' | null): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.pushKind = kind;
    if (kind) this.pushAt = ctx.currentTime;
  }

  /** Horn loudness this frame, 0 (silent) … 1 (your own horn). */
  horn(level: number): void {
    this.hornMix({ classic: level });
  }

  /** Loudness of every horn sound this frame (0 … 1 each); sounds not
   * listed fall silent. */
  hornMix(levels: Partial<Record<HornId, number>>): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    for (const id of Object.keys(levels) as HornId[]) {
      if ((levels[id] ?? 0) > 0) this.hornVoice(id);
    }
    for (const [id, gain] of this.hornVoices) {
      const voice = HORN_VOICES[id];
      // Fast attack and release: a horn is on or off, not a swell.
      gain.gain.setTargetAtTime(clamp(levels[id] ?? 0, 0, 1) * 0.11 * voice.gain, ctx.currentTime, 0.012);
    }
  }

  private hornVoice(id: HornId): GainNode | undefined {
    const ctx = this.ctx;
    const voice = HORN_VOICES[id];
    if (!ctx || !this.hornBus || !voice) return undefined;
    const existing = this.hornVoices.get(id);
    if (existing) return existing;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = voice.cutoff;
    filter.Q.value = voice.q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    let tail: AudioNode = gain;
    let lfo: OscillatorNode | null = null;
    let depth: GainNode | null = null;
    if (voice.lfo) {
      lfo = ctx.createOscillator();
      lfo.type = voice.lfo.wave;
      lfo.frequency.value = voice.lfo.rate;
      depth = ctx.createGain();
      depth.gain.value = voice.lfo.target === 'amp' ? voice.lfo.depth * 0.5 : voice.lfo.depth;
      lfo.connect(depth);
      if (voice.lfo.target === 'amp') {
        // Chop the level between 0 and 1 around a 0.5 bias.
        const chop = ctx.createGain();
        chop.gain.value = 0.5;
        depth.connect(chop.gain);
        gain.connect(chop);
        tail = chop;
      }
      lfo.start();
    }
    filter.connect(gain);
    tail.connect(this.hornBus);
    for (const freq of voice.notes) {
      const osc = ctx.createOscillator();
      osc.type = voice.wave;
      osc.frequency.value = freq;
      if (depth && voice.lfo?.target === 'pitch') depth.connect(osc.frequency);
      osc.connect(filter);
      osc.start();
    }
    this.hornVoices.set(id, gain);
    return gain;
  }

  play(name: 'click' | 'countdown' | 'light' | 'go' | 'crash' | 'penalty' | 'lane' | 'finish'): void {
    const ctx = this.ctx;
    if (!ctx || !this.enabled || ctx.state !== 'running') return;
    const now = ctx.currentTime;

    if (name === 'crash') {
      const source = ctx.createBufferSource();
      source.buffer = this.noiseBuffer ?? null;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2600, now);
      filter.frequency.exponentialRampToValueAtTime(180, now + 0.35);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.5, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
      source.connect(filter).connect(gain).connect(this.fxBus!);
      source.start(now);
      source.stop(now + 0.42);
      // Low thud under the noise so a deslot feels like a physical impact.
      const thud = ctx.createOscillator();
      thud.type = 'sine';
      thud.frequency.setValueAtTime(150, now);
      thud.frequency.exponentialRampToValueAtTime(48, now + 0.22);
      const thudGain = ctx.createGain();
      thudGain.gain.setValueAtTime(0.32, now);
      thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      thud.connect(thudGain).connect(this.fxBus!);
      thud.start(now);
      thud.stop(now + 0.28);
      return;
    }

    const notes: Record<typeof name, number[]> = {
      click: [680], countdown: [880], light: [540], go: [1180], penalty: [230, 180],
      lane: [520, 760], finish: [660, 880, 1180],
    };
    notes[name].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = name === 'penalty' ? 'square' : 'sine';
      osc.frequency.value = freq;
      const gain = ctx.createGain();
      const start = now + i * 0.09;
      const duration = name === 'go' ? 0.32 : name === 'finish' ? 0.22 : 0.09;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.3, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain).connect(this.fxBus!);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    });
  }
}
