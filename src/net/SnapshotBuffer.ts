import type { CarVisual, RaceSnapshot, SafetyCarState } from '../core/types';
import { clamp, lerp, wrapAngle } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

/** Host-time deltas beyond this are a discontinuity (a fresh authority, a
 * long stall), not cadence. */
const MAX_TRACKED_GAP = 0.4;
/** History retained beyond the render delay, so brackets always exist. */
const KEEP_SECONDS = 0.6;
const MIN_DELAY = 0.05;
const MAX_DELAY = 0.25;
/**
 * Two snapshots further apart than this are a teleport (marshal respawn,
 * grid reset, session restart) and must be snapped across, not interpolated.
 */
const SNAP_DISTANCE = 25;
/** The playback clock may run at most this far from real time while it
 * re-centers on its target. The drift is invisible; the data stays bracketed. */
const MIN_RATE = 0.9;
const MAX_RATE = 1.1;
/** Gain (per second of error) steering the playback rate back to target. */
const STEER = 1;
/** Playback lagging its target by more than this has been starved (host
 * menu, hidden tab, connection hiccup): jump back into the buffered window
 * instead of crawling through history that no longer brackets the truth. */
const MAX_PLAYBACK_ERR = 0.3;

interface Entry {
  /** Host simulation time, straight from the snapshot's `t`. */
  t: number;
  cars: CarVisual[];
  safety: SafetyCarState;
}

/**
 * Guest-side rendering buffer that turns the host's periodic snapshots into
 * smooth motion.
 *
 * Interpolation runs on the HOST's own clock — every snapshot carries the
 * simulation time `t` it was taken at — never on local arrival times.
 * Arrival gaps are distorted by send-frame quantization, network transit and
 * this machine's event loop, so interpolating across them stretches and
 * compresses real motion into a permanent speed wobble: a car rendered across
 * an arrival gap of 50 ms that the host covered in 33 ms visibly surges. On
 * the host timeline every segment spans exactly the host time it covers, so
 * the reconstructed motion is wobble-free whatever the arrivals do.
 *
 * A playback clock — advanced by the guest's own frame time, steered to stay
 * `delay` seconds behind the newest snapshot's host time, rate-limited to
 * ±10 % — picks where to sample. Arrival jitter then only changes *when*
 * entries land in the history, never the smooth advance of the clock. The
 * delay is sized from the true snapshot cadence plus the observed arrival
 * lateness, clamped to [MIN_DELAY, MAX_DELAY].
 *
 * When arrivals stall (host menu open, connection hiccup) the clock consumes
 * what history remains and then holds the newest state — the simulation
 * itself is frozen in those cases, so inventing motion would be wrong.
 */
export class SnapshotBuffer {
  private entries: Entry[] = [];
  private primed = false;
  private lastT = 0;
  /** Local arrival time (seconds) of the newest entry; used only to size
   * the render delay from observed transit jitter. */
  private lastArrival = 0;
  private ewmaInterval = -1;
  private ewmaLateness = 0;
  private delay = 0.08;

  /** Render clock position in host-simulation time. */
  private playback = 0;
  private playbackPrimed = false;
  private rate = 1;

  /** Store one received snapshot; `atWallMs` is its local arrival time. */
  push(snapshot: RaceSnapshot, atWallMs: number): void {
    const at = atWallMs / 1000;
    const t = snapshot.t;
    if (this.primed) {
      // A repeated sim time is a frozen host; the snapshot adds nothing.
      // Its arrival still counts toward the cadence, though — the host's
      // send timer never stopped, only its simulation did.
      if (t <= this.lastT) {
        this.lastArrival = at;
        return;
      }
      if (t - this.lastT > MAX_TRACKED_GAP) {
        // A jump this large is a new timeline, not cadence: the history no
        // longer brackets the future, so drop it and re-prime the clock.
        this.entries = [];
        this.playbackPrimed = false;
      } else {
        const gap = t - this.lastT;
        // How far the arrival gap deviates from the true host-time gap is
        // pure transit/event-loop jitter: the delay must cover it.
        const lateness = Math.abs((at - this.lastArrival) - gap);
        this.ewmaInterval = this.ewmaInterval < 0
          ? gap
          : this.ewmaInterval * 0.85 + gap * 0.15;
        this.ewmaLateness = this.ewmaLateness * 0.85 + lateness * 0.15;
        this.delay = clamp(this.ewmaInterval + this.ewmaLateness * 3 + 0.02, MIN_DELAY, MAX_DELAY);
      }
    }
    this.primed = true;
    this.lastT = t;
    this.lastArrival = at;
    this.entries.push({ t, cars: snapshot.cars, safety: snapshot.safety });
    // Keep a window comfortably larger than the largest render delay.
    const cutoff = t - KEEP_SECONDS;
    while (this.entries.length > 2 && this.entries[0].t < cutoff) this.entries.shift();
  }

  /** Drop all history (new track, leave, reconnect). */
  clear(): void {
    this.entries = [];
    this.primed = false;
    this.lastT = 0;
    this.lastArrival = 0;
    this.ewmaInterval = -1;
    this.ewmaLateness = 0;
    this.delay = 0.08;
    this.playback = 0;
    this.playbackPrimed = false;
    this.rate = 1;
  }

  /** Current render delay in seconds; sized from cadence and transit jitter. */
  get currentDelay(): number {
    return this.delay;
  }

  /** Host-simulation instant the last sample() rendered. Diagnostic. */
  get playbackTime(): number {
    return this.playback;
  }

  /**
   * Visual state for the frame that advanced the playback clock by `dt`:
   * the newest state held (starved), the oldest clamped to (warming up), or
   * a wrap-aware interpolation between the snapshots bracketing the clock.
   */
  sample(dt: number, track: TrackModel): { cars: CarVisual[]; safety: SafetyCarState } | null {
    const entries = this.entries;
    if (entries.length === 0) return null;
    const last = entries[entries.length - 1];
    const step = clamp(dt, 0, 0.1);
    if (!this.playbackPrimed) {
      // Enter the buffered window one delay behind the newest data.
      this.playback = last.t - this.delay;
      this.playbackPrimed = true;
      this.rate = 1;
    } else {
      const err = (last.t - this.delay) - this.playback;
      if (err > MAX_PLAYBACK_ERR) {
        // Long starvation ended: re-enter the window at the safe depth.
        this.playback = last.t - this.delay;
        this.rate = 1;
      } else {
        this.playback += step * this.rate;
        // Never render ahead of the newest data; a late arrival just holds
        // the newest state for a moment, it never wobbles.
        if (this.playback > last.t) this.playback = last.t;
        this.rate = clamp(1 + err * STEER, MIN_RATE, MAX_RATE);
      }
    }

    const at = this.playback;
    if (at >= last.t) return { cars: last.cars, safety: last.safety };
    if (at <= entries[0].t) return { cars: entries[0].cars, safety: entries[0].safety };
    for (let i = entries.length - 1; i > 0; i--) {
      const a = entries[i - 1];
      const b = entries[i];
      if (at >= a.t && at <= b.t) {
        const span = b.t - a.t;
        const f = span > 1e-6 ? (at - a.t) / span : 1;
        return {
          cars: this.lerpCars(a.cars, b.cars, f, track),
          safety: this.lerpSafety(a.safety, b.safety, f, track),
        };
      }
    }
    return { cars: last.cars, safety: last.safety };
  }

  /**
   * Continuous fields interpolate; discrete ones (lane, lap, deslotted,
   * names, lap lists…) come from the newer snapshot. Positions are lerped the
   * short way around the loop, and a jump beyond SNAP_DISTANCE is treated as
   * a teleport. `world` is continuous in the host sim even while slotted, so
   * deslot transitions stay smooth through the same path.
   */
  private lerpCars(a: CarVisual[], b: CarVisual[], f: number, track: TrackModel): CarVisual[] {
    return b.map((bv) => {
      const av = a.find((c) => c.id === bv.id);
      if (!av) return bv;
      const ds = track.signedDistance(av.s, bv.s);
      const worldJump = Math.hypot(bv.world.x - av.world.x, bv.world.z - av.world.z);
      if (Math.abs(ds) > SNAP_DISTANCE || worldJump > SNAP_DISTANCE) return bv;
      return {
        ...bv,
        s: track.wrapS(av.s + ds * f),
        lateral: lerp(av.lateral, bv.lateral, f),
        speed: lerp(av.speed, bv.speed, f),
        slide: lerp(av.slide, bv.slide, f),
        gripLoad: lerp(av.gripLoad, bv.gripLoad, f),
        pitTimer: lerp(av.pitTimer, bv.pitTimer, f),
        worldY: lerp(av.worldY, bv.worldY, f),
        worldAngle: av.worldAngle + wrapAngle(bv.worldAngle - av.worldAngle) * f,
        yawOffset: av.yawOffset + wrapAngle(bv.yawOffset - av.yawOffset) * f,
        // A tumbling deslotted car: interpolate its roll and pitch the short
        // way round, so a car rolling onto its roof turns smoothly.
        ...(bv.roll !== undefined || bv.pitch !== undefined ? {
          roll: (av.roll ?? 0) + wrapAngle((bv.roll ?? 0) - (av.roll ?? 0)) * f,
          pitch: (av.pitch ?? 0) + wrapAngle((bv.pitch ?? 0) - (av.pitch ?? 0)) * f,
        } : {}),
        world: {
          x: lerp(av.world.x, bv.world.x, f),
          z: lerp(av.world.z, bv.world.z, f),
        },
      };
    });
  }

  private lerpSafety(a: SafetyCarState, b: SafetyCarState, f: number, track: TrackModel): SafetyCarState {
    const ds = track.signedDistance(a.s, b.s);
    if (Math.abs(ds) > SNAP_DISTANCE) return b;
    return {
      ...b,
      s: track.wrapS(a.s + ds * f),
      lateral: lerp(a.lateral, b.lateral, f),
      speed: lerp(a.speed, b.speed, f),
    };
  }
}
