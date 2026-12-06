import type { CarVisual, ResultRow, SafetyCarState } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

/** Frames are kept at this rate (seconds between frames). */
export const REPLAY_STEP = 1 / 30;
/** Seconds of history kept for the instant replay. */
export const REPLAY_SECONDS = 25;

export interface ReplayFrame {
  t: number;
  cars: CarVisual[];
  safety?: SafetyCarState;
}

/** Ring buffer of the last REPLAY_SECONDS of the race, as rendered. */
export class ReplayRecorder {
  private frames: ReplayFrame[] = [];
  private nextAt = 0;

  clear(): void {
    this.frames = [];
    this.nextAt = 0;
  }

  record(t: number, cars: CarVisual[], safety?: SafetyCarState): void {
    // A clock that jumps backwards is a new session: start over. This must run
    // *before* the cadence check, otherwise a backwards jump is simply less
    // than `nextAt` and the old session's frames are kept forever.
    const last = this.frames[this.frames.length - 1];
    if (last && t < last.t) {
      this.frames = [];
      this.nextAt = 0;
    }
    if (t < this.nextAt) return;
    this.nextAt = t + REPLAY_STEP;
    this.frames.push({
      t,
      cars: cars.map((c) => ({ ...c, world: { ...c.world }, laps: [] })),
      safety: safety ? { ...safety } : undefined,
    });
    const cutoff = t - REPLAY_SECONDS;
    let drop = 0;
    while (drop < this.frames.length && this.frames[drop].t < cutoff) drop++;
    if (drop) this.frames.splice(0, drop);
  }

  get length(): number {
    return this.frames.length;
  }

  /** A frozen copy for playback. */
  take(): ReplayFrame[] {
    return this.frames.slice();
  }
}

/** When each car first shows up as finished in the recording. */
export function finishMoments(frames: ReplayFrame[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const frame of frames) {
    for (const car of frame.cars) if (car.finished && !out.has(car.id)) out.set(car.id, frame.t);
  }
  return out;
}

/**
 * A photo finish: the first two cars took the flag within `margin` seconds
 * of each other. Returns the pair, the moment to freeze on and the gap.
 *
 * Frames are only 30 Hz, so two cars crossing within one frame would show
 * a gap of 0.000 s. With the session's results the gap comes from the
 * exact, sub-frame line crossings the race recorded instead (penalties
 * taken back out: a photo finish is about who reached the line first).
 */
export function photoFinish(
  frames: ReplayFrame[], results?: readonly ResultRow[], margin = 0.25,
): { first: number; second: number; t: number; gap: number } | null {
  const moments = finishMoments(frames);
  const crossings = (results ?? [])
    .filter((r) => r.finished && r.finishTime > 0 && moments.has(r.carId))
    .map((r) => ({ id: r.carId, at: r.finishTime - r.penaltyTime }))
    .sort((a, b) => a.at - b.at);
  if (crossings.length >= 2) {
    const [a, b] = crossings;
    const gap = b.at - a.at;
    if (gap > margin) return null;
    return { first: a.id, second: b.id, t: moments.get(a.id)!, gap };
  }
  const ordered = [...moments.entries()].sort((x, y) => x[1] - y[1]);
  if (ordered.length < 2) return null;
  const [[first, t1], [second, t2]] = ordered;
  if (t2 - t1 > margin) return null;
  return { first, second, t: t1, gap: t2 - t1 };
}

/** A photo-finish gap for display: thousandths, and never a bare zero. */
export function formatPhotoGap(gap: number): string {
  return gap < 0.0005 ? '< 0.001 s' : `${gap.toFixed(3)} s`;
}

/** Playback of recorded frames with interpolation between them. */
export class ReplayPlayer {
  private frames: ReplayFrame[];
  time: number;
  speed = 1;
  paused = false;

  constructor(frames: ReplayFrame[], startAt?: number) {
    this.frames = frames;
    this.time = startAt ?? frames[0]?.t ?? 0;
  }

  get start(): number { return this.frames[0]?.t ?? 0; }
  get end(): number { return this.frames[this.frames.length - 1]?.t ?? 0; }
  get done(): boolean { return this.time >= this.end; }

  advance(dt: number): void {
    if (!this.paused) this.time = Math.min(this.end, this.time + dt * this.speed);
  }

  seek(t: number): void {
    this.time = Math.max(this.start, Math.min(this.end, t));
  }

  /** Cars at the current playback time. */
  sample(track: TrackModel): { cars: CarVisual[]; safety?: SafetyCarState } {
    const frames = this.frames;
    if (!frames.length) return { cars: [] };
    let i = 0;
    while (i < frames.length - 2 && frames[i + 1].t <= this.time) i++;
    const a = frames[i];
    const b = frames[Math.min(frames.length - 1, i + 1)];
    const u = b.t > a.t ? Math.max(0, Math.min(1, (this.time - a.t) / (b.t - a.t))) : 0;
    const cars = a.cars.map((ca) => {
      const cb = b.cars.find((c) => c.id === ca.id);
      if (!cb || ca.deslotted || cb.deslotted) return u < 0.5 || !cb ? ca : cb;
      const ds = track.signedDistance(ca.s, cb.s);
      // A huge jump (marshal, grid reset) is not interpolated.
      if (Math.abs(ds) > 30) return u < 0.5 ? ca : cb;
      const s = track.wrapS(ca.s + ds * u);
      const lateral = ca.lateral + (cb.lateral - ca.lateral) * u;
      return {
        ...ca, s, lateral, speed: ca.speed + (cb.speed - ca.speed) * u,
        slide: ca.slide + (cb.slide - ca.slide) * u,
        yawOffset: ca.yawOffset + (cb.yawOffset - ca.yawOffset) * u,
        world: track.pointAt(s, lateral),
      };
    });
    return { cars, safety: u < 0.5 ? a.safety : b.safety };
  }
}
