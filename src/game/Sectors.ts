import { TIMING_LOOPS } from './Broadcast';

/**
 * Sector times: every lap is split into three sectors at the broadcast
 * timing loops a third and two thirds of the way round, and every split is
 * coloured the way F1 timing does it — purple for the fastest of anyone in
 * the session, green for the driver's own best, yellow otherwise.
 *
 * The host measures them inside the race simulation (SectorTimer, driven by
 * RaceManager) and ships them in the snapshot as slow fields, so online
 * guests and the party-mode big screen show exactly the host's numbers.
 */

export const SECTOR_COUNT = 3;

/** Split colour: 0 yellow, 1 green (personal best), 2 purple (session best). */
export type SectorColor = 0 | 1 | 2;
export const SECTOR_COLOR_NAME = ['yellow', 'green', 'purple'] as const;

/** One car's sector times, as the snapshot carries them. */
export interface SectorTimes {
  /** Splits of the lap in progress, in order (0–2 of them). */
  cur: number[];
  /** Colour of each `cur` split. */
  curC: SectorColor[];
  /** The last complete lap's three splits and their colours (empty before one). */
  last: number[];
  lastC: SectorColor[];
  /** The driver's best per sector this session (0 = none yet). */
  best: number[];
  /** Splits recorded so far this session: a change means a new split. */
  n: number;
}

/** Timing loop at the end of each sector (the last is the line). */
export function sectorLoops(): number[] {
  return Array.from({ length: SECTOR_COUNT }, (_, i) => Math.round((TIMING_LOOPS * (i + 1)) / SECTOR_COUNT));
}

/** Distances into the lap of the two intermediate split lines. */
export function sectorBoundaries(trackLength: number): number[] {
  return sectorLoops().slice(0, -1).map((loop) => (loop / TIMING_LOOPS) * trackLength);
}

/** Colour of a split against the bests that stood before it. */
export function sectorColor(time: number, personalBest: number, sessionBest: number): SectorColor {
  if (!(time > 0)) return 0;
  if (!(sessionBest > 0) || time < sessionBest) return 2;
  if (!(personalBest > 0) || time < personalBest) return 1;
  return 0;
}

/** A split just recorded on the host. */
export interface SplitEvent {
  carId: number;
  sector: number;
  time: number;
  color: SectorColor;
  /** Beat (or set the first) personal best of this sector. */
  personalBest: boolean;
  previousBest: number | null;
}

interface CarSectors extends SectorTimes {
  /** Simulation time the running sector began, or -1 until the car has
   * crossed the line once (a lap has to be seen from its start). */
  splitStart: number;
}

/** What the timer needs to know about a car each step. */
export interface SectorCar {
  id: number;
  s: number;
  prevS: number;
  deslotted: boolean;
  recoverGrace: number;
}

/** Host-side sector timing for every car of one session. */
export class SectorTimer {
  /** Fastest split of anyone per sector this session (0 = none yet). */
  sessionBest: number[] = new Array(SECTOR_COUNT).fill(0);
  private cars = new Map<number, CarSectors>();

  reset(): void {
    this.cars.clear();
    this.sessionBest = new Array(SECTOR_COUNT).fill(0);
  }

  remove(carId: number): void {
    this.cars.delete(carId);
  }

  private stateOf(carId: number): CarSectors {
    let st = this.cars.get(carId);
    if (!st) {
      st = { cur: [], curC: [], last: [], lastC: [], best: new Array(SECTOR_COUNT).fill(0), n: 0, splitStart: -1 };
      this.cars.set(carId, st);
    }
    return st;
  }

  private record(carId: number, st: CarSectors, sector: number, time: number): SplitEvent {
    const previous = st.best[sector] > 0 ? st.best[sector] : null;
    const color = sectorColor(time, st.best[sector], this.sessionBest[sector]);
    const personalBest = previous === null || time < previous;
    if (personalBest) st.best[sector] = time;
    if (color === 2) this.sessionBest[sector] = time;
    st.n++;
    return { carId, sector, time, color, personalBest, previousBest: previous };
  }

  /**
   * After the car moved this step: record an intermediate split when it
   * crossed the next sector line. `time` is the simulation clock at the end
   * of the step; the crossing is interpolated inside it.
   */
  update(car: SectorCar, time: number, dt: number, trackLength: number): SplitEvent | null {
    const st = this.cars.get(car.id);
    if (!st || st.splitStart < 0 || car.deslotted || car.recoverGrace > 0) return null;
    if (st.cur.length >= SECTOR_COUNT - 1) return null;
    const L = trackLength;
    const travelled = ((car.s - car.prevS) % L + L) % L;
    if (travelled <= 1e-9 || travelled >= L * 0.4) return null;
    const line = sectorBoundaries(L)[st.cur.length];
    const toLine = ((line - car.prevS) % L + L) % L;
    if (toLine > travelled) return null;
    const at = time - dt + dt * Math.min(1, toLine / travelled);
    const split = at - st.splitStart;
    st.splitStart = at;
    const ev = this.record(car.id, st, st.cur.length, split);
    st.cur.push(split);
    st.curC.push(ev.color);
    return ev;
  }

  /**
   * The car crossed the start line at `at`. `timed` says whether the lap it
   * finished counts (the first crossing from the grid does not). Returns
   * the closing sector-3 split, if the whole lap was seen.
   */
  lineCrossed(carId: number, at: number, timed: boolean): SplitEvent | null {
    const st = this.stateOf(carId);
    let ev: SplitEvent | null = null;
    if (timed && st.splitStart >= 0 && st.cur.length === SECTOR_COUNT - 1) {
      const split = at - st.splitStart;
      ev = this.record(carId, st, SECTOR_COUNT - 1, split);
      st.last = [...st.cur, split];
      st.lastC = [...st.curC, ev.color];
    }
    st.cur = [];
    st.curC = [];
    st.splitStart = at;
    return ev;
  }

  /** A copy for the snapshot, or undefined before the car's first split line. */
  times(carId: number): SectorTimes | undefined {
    const st = this.cars.get(carId);
    if (!st) return undefined;
    return {
      cur: [...st.cur], curC: [...st.curC], last: [...st.last], lastC: [...st.lastC], best: [...st.best], n: st.n,
    };
  }

  /** Host migration: carry a car's finished splits and bests over from a
   * snapshot. The lap in progress restarts at its next line crossing. */
  restore(carId: number, times: SectorTimes | undefined, sessionBest?: number[]): void {
    if (sessionBest) this.sessionBest = sessionBest.slice(0, SECTOR_COUNT).map((v) => (v > 0 ? v : 0));
    if (!times) return;
    const st = this.stateOf(carId);
    st.last = times.last.slice(0, SECTOR_COUNT);
    st.lastC = times.lastC.slice(0, SECTOR_COUNT);
    st.best = Array.from({ length: SECTOR_COUNT }, (_, i) => times.best[i] ?? 0);
    st.n = times.n;
  }
}

// ---------- Reading the splits (client side) ----------

/** The splits a display should show for a car right now: the lap in
 * progress once it has a split, otherwise the last complete lap. */
export function displaySplits(t: SectorTimes | undefined): { times: number[]; colors: SectorColor[]; live: boolean } {
  if (!t) return { times: [], colors: [], live: false };
  if (t.cur.length > 0 || t.last.length === 0) return { times: t.cur, colors: t.curC, live: true };
  return { times: t.last, colors: t.lastC, live: false };
}

/** A new split seen by a client watching one car's snapshots. */
export interface SeenSplit {
  sector: number;
  time: number;
  color: SectorColor;
  personalBest: boolean;
  previousBest: number | null;
}

/** Turns a car's snapshot sector data into "a split just happened" events,
 * for HUD flashes and the personal-best hook. */
export class SplitWatcher {
  private n = -1;
  private best: number[] = [];

  reset(): void {
    this.n = -1;
    this.best = [];
  }

  update(t: SectorTimes | undefined): SeenSplit | null {
    if (!t) return null;
    const first = this.n < 0;
    const fresh = !first && t.n > this.n;
    // A counter that went backwards is a new session.
    if (!first && t.n < this.n) this.best = [];
    this.n = t.n;
    const before = this.best;
    this.best = [...t.best];
    if (!fresh) return null;
    const sector = t.cur.length > 0 ? t.cur.length - 1 : SECTOR_COUNT - 1;
    const time = t.cur.length > 0 ? t.cur[sector] : t.last[sector];
    const color = (t.cur.length > 0 ? t.curC[sector] : t.lastC[sector]) ?? 0;
    if (!(time > 0)) return null;
    const prev = before[sector] > 0 ? before[sector] : null;
    return { sector, time, color, personalBest: color >= 1, previousBest: prev };
  }
}

/** "23.41" for a split. */
export function formatSplit(t: number): string {
  if (!(t > 0)) return '—';
  return t >= 60 ? `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}` : t.toFixed(2);
}
