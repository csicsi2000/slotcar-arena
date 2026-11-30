/** Fully synthesised audio — no external sound files or network requests. */
import { PHYSICS } from '../physics/CarPhysics';

export class SoundManager {
  enabled = true;
  private ctx?: AudioContext;
  private master?: GainNode;
  private engineGain?: GainNode;
  private engineOsc?: OscillatorNode;
  private engineFilter?: BiquadFilterNode;
  private squealGain?: GainNode;
  private sirenGain?: GainNode;
  private sirenOsc?: OscillatorNode;
  private noiseBuffer?: AudioBuffer;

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
      master.gain.value = this.enabled ? 0.32 : 0;
      master.connect(ctx.destination);
      this.master = master;

      // Engine: sawtooth through a low-pass filter, pitch tracks speed.
      const engineOsc = ctx.createOscillator();
      engineOsc.type = 'sawtooth';
      engineOsc.frequency.value = 70;
      const engineFilter = ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 800;
      const engineGain = ctx.createGain();
      engineGain.gain.value = 0;
      engineOsc.connect(engineFilter).connect(engineGain).connect(master);
      engineOsc.start();
      this.engineOsc = engineOsc;
      this.engineFilter = engineFilter;
      this.engineGain = engineGain;

      // Tyre squeal: filtered looping white noise.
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
      squealSource.connect(squealFilter).connect(squealGain).connect(master);
      squealSource.start();
      this.squealGain = squealGain;

      // Safety-car siren.
      const sirenOsc = ctx.createOscillator();
      sirenOsc.type = 'sine';
      sirenOsc.frequency.value = 700;
      const sirenGain = ctx.createGain();
      sirenGain.gain.value = 0;
      sirenOsc.connect(sirenGain).connect(master);
      sirenOsc.start();
      this.sirenOsc = sirenOsc;
      this.sirenGain = sirenGain;
    } catch (err) {
      console.warn('Audio unavailable', err);
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(enabled ? 0.32 : 0, this.ctx.currentTime, 0.05);
    }
  }

  update(speed: number, throttle: number, slide: number, safetyActive: boolean): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    if (this.engineOsc && this.engineGain && this.engineFilter) {
      this.engineOsc.frequency.setTargetAtTime(62 + speed * 5.6 + throttle * 24, t, 0.08);
      this.engineFilter.frequency.setTargetAtTime(560 + speed * 24, t, 0.1);
      this.engineGain.gain.setTargetAtTime(0.035 + throttle * 0.075 + Math.min(speed / PHYSICS.maxSpeed, 1) * 0.025, t, 0.08);
    }
    if (this.squealGain) {
      this.squealGain.gain.setTargetAtTime(Math.min(0.16, slide * 0.18), t, 0.05);
    }
    if (this.sirenOsc && this.sirenGain) {
      this.sirenOsc.frequency.setTargetAtTime(safetyActive ? 700 + Math.sin(t * 9) * 230 : 700, t, 0.02);
      this.sirenGain.gain.setTargetAtTime(safetyActive ? 0.10 : 0, t, 0.1);
    }
  }

  play(name: 'click' | 'countdown' | 'go' | 'crash' | 'penalty' | 'lane' | 'finish'): void {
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
      source.connect(filter).connect(gain).connect(this.master!);
      source.start(now);
      source.stop(now + 0.42);
      return;
    }

    const notes: Record<typeof name, number[]> = {
      click: [680], countdown: [880], go: [1180], penalty: [230, 180],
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
      osc.connect(gain).connect(this.master!);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    });
  }
}
