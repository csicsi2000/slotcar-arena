/**
 * Frame-time watchdog: steps rendering cost down before a struggling device
 * visibly stutters, and back up once it has headroom again.
 *
 * It watches an exponential moving average of frame time. Sustained frames
 * slower than ~50 fps step one level down (cheaper); sustained frames well
 * inside the budget step one level back up. Levels change at most every few
 * seconds, so a single hitch (a GC pause, a track load) never flips it.
 *
 * Level 0 is the chosen preset untouched; each level above trims pixel
 * density, smoke and shadow resolution further (see GameRenderer).
 */
export const MAX_ADAPTIVE_LEVEL = 3;

/** EMA time constant, seconds. */
const TAU = 1.2;
/** Slower than this (ms) for long enough: step down. */
const SLOW_MS = 21;
/** Holding the display's frame rate (≤ ~57 fps on a 60 Hz screen counts
 * as a miss) for long enough: try one level back up. A vsync-locked loop
 * never runs faster than the display, so "fast" can only mean "on time". */
const FAST_MS = 17.5;
/** Seconds on time before the first step back up; doubles each time a step
 * up had to be undone, so a device on the edge settles instead of
 * oscillating. */
const UP_HOLD = 8;
const MAX_UP_HOLD = 120;
/** Seconds the EMA must stay past a threshold before acting. */
const HOLD = 2.5;
/** Seconds after a change during which nothing else changes. */
const COOLDOWN = 4;
/** Frames longer than this are hitches or a background tab, not load. */
const IGNORE_MS = 120;

export class AdaptiveQuality {
  private ema = 16.7;
  private slowFor = 0;
  private fastFor = 0;
  private cooldown = 0;
  private upHold = UP_HOLD;
  /** Seconds since the last step up (a quick step back down undoes it). */
  private sinceUp = Infinity;
  level = 0;

  /** Back to the preset (quality changed, new track). */
  reset(): void {
    this.ema = 16.7;
    this.slowFor = 0;
    this.fastFor = 0;
    this.cooldown = COOLDOWN;
    this.upHold = UP_HOLD;
    this.sinceUp = Infinity;
    this.level = 0;
  }

  /** Smoothed frame time in ms. */
  get frameMs(): number {
    return this.ema;
  }

  /** Feed one frame's duration (ms). Returns true when the level changed. */
  sample(frameMs: number): boolean {
    if (!(frameMs > 0) || frameMs > IGNORE_MS) return false;
    const dt = frameMs / 1000;
    const a = 1 - Math.exp(-dt / TAU);
    this.ema += (frameMs - this.ema) * a;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.sinceUp += dt;
    // A fresh level is judged on its own frames: nothing counts while the
    // last change settles.
    if (this.cooldown > 0) {
      this.slowFor = 0;
      this.fastFor = 0;
      return false;
    }
    this.slowFor = this.ema > SLOW_MS ? this.slowFor + dt : 0;
    this.fastFor = this.ema < FAST_MS ? this.fastFor + dt : 0;
    if (this.slowFor >= HOLD && this.level < MAX_ADAPTIVE_LEVEL) {
      this.level++;
      this.slowFor = 0;
      this.cooldown = COOLDOWN;
      if (this.sinceUp < COOLDOWN * 3) this.upHold = Math.min(MAX_UP_HOLD, this.upHold * 2);
      return true;
    }
    // Stepping up is slower and more cautious than stepping down.
    if (this.fastFor >= this.upHold && this.level > 0) {
      this.level--;
      this.fastFor = 0;
      this.sinceUp = 0;
      this.cooldown = COOLDOWN;
      return true;
    }
    return false;
  }
}
