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

/** Another car as this listener hears it. */
export interface RivalSound {
  id: number;
  /** Metres away, and how fast that is shrinking (m/s, + = coming closer). */
  distance: number;
  approach: number;
  speed: number;
  /** -1 hard left … 1 hard right. */
  pan: number;
}

/** Motor loudness of a rival at a distance: beside you, clearly there; gone by 90 m. */
export function rivalLevel(distance: number): number {
  if (!Number.isFinite(distance) || distance > 90) return 0;
  const near = 1 / (1 + (distance / 9) ** 2);
  return near * (1 - distance / 90);
}

/** Pitch of a passing motor. Stretched beyond real physics (a slower speed of
 * sound), because the drop as a car goes by is the whole thrill of it. */
export function dopplerFactor(approach: number): number {
  return clamp(1 / (1 - clamp(approach, -60, 60) / 210), 0.72, 1.4);
}

interface RivalVoice { osc: OscillatorNode; filter: BiquadFilterNode; gain: GainNode; pan: StereoPannerNode; id: number | null }
const RIVAL_VOICES = 4;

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
  /** Motors of the nearest rivals. */
  private rivals: RivalVoice[] = [];
  private crowdGain?: GainNode;
  /** 0..1 excitement of the crowd, dying down over a couple of seconds. */
  private excitement = 0;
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

      for (let i = 0; i < RIVAL_VOICES; i++) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        // Slightly apart, so a pack never sums into one big buzz.
        osc.detune.value = (i - 1.5) * 9;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.Q.value = 2;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        const pan = ctx.createStereoPanner();
        osc.connect(filter).connect(gain).connect(pan).connect(this.engineBus);
        osc.start();
        this.rivals.push({ osc, filter, gain, pan, id: null });
      }

      // The crowd: a band of noise about where a few hundred voices sit.
      const crowd = ctx.createBufferSource();
      crowd.buffer = buffer;
      crowd.loop = true;
      crowd.playbackRate.value = 0.6;
      const crowdFilter = ctx.createBiquadFilter();
      crowdFilter.type = 'bandpass';
      crowdFilter.frequency.value = 760;
      crowdFilter.Q.value = 0.9;
      const crowdGain = ctx.createGain();
      crowdGain.gain.value = 0;
      crowd.connect(crowdFilter).connect(crowdGain).connect(this.fxBus);
      crowd.start();
      this.crowdGain = crowdGain;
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

  /** The rivals' motors this frame; an empty list silences them. */
  setRivals(list: RivalSound[]): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const heard = list.filter((r) => rivalLevel(r.distance) > 0)
      .sort((a, b) => a.distance - b.distance).slice(0, RIVAL_VOICES);
    // A car keeps its voice while it is heard, so no motor jumps in pitch.
    for (const voice of this.rivals) if (!heard.some((r) => r.id === voice.id)) voice.id = null;
    for (const r of heard) {
      if (this.rivals.some((v) => v.id === r.id)) continue;
      const free = this.rivals.find((v) => v.id === null);
      if (free) free.id = r.id;
    }
    for (const voice of this.rivals) {
      const r = heard.find((h) => h.id === voice.id);
      if (!r) {
        voice.gain.gain.setTargetAtTime(0, t, 0.08);
        continue;
      }
      const revs = (56 + r.speed * 5.7) * dopplerFactor(r.approach);
      voice.osc.frequency.setTargetAtTime(revs, t, 0.04);
      voice.filter.frequency.setTargetAtTime(420 + r.speed * 26, t, 0.06);
      voice.gain.gain.setTargetAtTime(0.13 * rivalLevel(r.distance), t, 0.05);
      voice.pan.pan.setTargetAtTime(clamp(r.pan, -1, 1) * 0.85, t, 0.05);
    }
  }

  /** The crowd this frame: `near` 0..1 is how close the stands are. */
  crowd(near: number, dt: number): void {
    this.excitement = Math.max(0, this.excitement - dt * 0.45);
    if (!this.ctx || this.ctx.state !== 'running') return;
    const level = clamp(near, 0, 1) * 0.045 + this.excitement * (0.05 + 0.1 * clamp(near, 0, 1));
    this.crowdGain?.gain.setTargetAtTime(level, this.ctx.currentTime, 0.18);
  }

  /** Something worth shouting about: a pass, a crash, the flag. */
  cheer(amount: number): void {
    this.excitement = clamp(this.excitement + amount, 0, 1);
  }

  /** Tyres over a joint between track pieces: a quick double tick. */
  joint(speedFrac: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.enabled || ctx.state !== 'running' || !this.noiseBuffer) return;
    const gap = clamp(0.09 - speedFrac * 0.05, 0.03, 0.09);
    for (const [i, level] of [1, 0.7].entries()) this.tick(ctx.currentTime + i * gap, 2100 + speedFrac * 900, 0.05 * level * (0.4 + speedFrac * 0.6), 0.018);
  }

  /** One short click of filtered noise. */
  private tick(at: number, freq: number, level: number, length: number): void {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer!;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = 1.6;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    source.connect(filter).connect(gain).connect(this.fxBus!);
    source.start(at, Math.random() * 0.8);
    source.stop(at + length + 0.01);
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

  play(name: 'click' | 'countdown' | 'light' | 'go' | 'crash' | 'penalty' | 'lane' | 'finish' | 'boost', volume = 1): void {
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
      gain.gain.setValueAtTime(0.5 * volume, now);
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
      thudGain.gain.setValueAtTime(0.42 * volume, now);
      thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      thud.connect(thudGain).connect(this.fxBus!);
      thud.start(now);
      thud.stop(now + 0.28);
      // Shards of bodywork skittering off.
      for (let i = 0; i < 6; i++) this.tick(now + 0.08 + Math.random() * 0.45, 2400 + Math.random() * 2600, 0.12 * volume, 0.03);
      return;
    }

    const notes: Record<typeof name, number[]> = {
      click: [680], countdown: [880], light: [540], go: [1180], penalty: [230, 180],
      lane: [520, 760], boost: [620, 930], finish: [660, 880, 1180],
    };
    notes[name].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = name === 'penalty' ? 'square' : 'sine';
      osc.frequency.value = freq;
      const gain = ctx.createGain();
      const start = now + i * 0.09;
      const duration = name === 'go' ? 0.32 : name === 'finish' ? 0.22 : 0.09;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.3 * volume, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain).connect(this.fxBus!);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    });
  }
}
