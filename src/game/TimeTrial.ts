import type { CarSetup, CarVisual } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import { LapTraceRecorder, type LapTrace } from './Coach';
import {
  GhostRecorder, HANDLING_VERSION, ghostFitsTrack, ghostTimeAtDistance, ghostVisual, loadBestGhost, loadRivalGhost, saveBestGhost,
  type GhostLap,
} from './Ghost';
import {
  MEDAL_LABEL, medalGhost, nextMedal, type Medal, type MedalTimes, type ReferenceLap,
} from './Medals';
import { SECTOR_COUNT, sectorBoundaries } from './Sectors';

/** Car ids the ghosts render with (never used by real cars). */
export const GHOST_BEST_ID = 900;
export const GHOST_RIVAL_ID = 901;
export const GHOST_MEDAL_ID = 902;

/** Which ghost the live delta (and the coach) measures against. */
export type GhostTarget = 'best' | 'rival' | 'medal';
export const GHOST_TARGETS: { id: GhostTarget; label: string }[] = [
  { id: 'best', label: 'Your best lap' },
  { id: 'rival', label: 'Rival ghost' },
  { id: 'medal', label: 'Next medal' },
];
const TARGET_KEY = 'slotcar.tt-target';

function loadTargetPref(): GhostTarget {
  try {
    const v = typeof localStorage === 'undefined' ? null : localStorage.getItem(TARGET_KEY);
    return v === 'rival' || v === 'medal' ? v : 'best';
  } catch {
    return 'best';
  }
}

/**
 * Time trial bookkeeping for the local car: records every lap, keeps the
 * personal-best ghost on disk, and places the best, rival and next-medal
 * ghosts on track in step with the lap you are driving.
 */
export class TimeTrial {
  best: GhostLap | null = null;
  rival: GhostLap | null = null;
  /** The medal reference lap replayed at the next medal's target time. */
  medal: GhostLap | null = null;
  /** The medal that ghost drives for. */
  medalTarget: Medal | null = null;
  /** The circuit's medal targets and reference lap, once known. */
  medals: MedalTimes | null = null;
  reference: ReferenceLap | null = null;
  /** The ghost the delta is measured against, when it exists. */
  targetPref: GhostTarget = loadTargetPref();
  /** Set by update(): the clean lap time that completed this frame. */
  lapDone: number | null = null;
  /** Set by update(): the speed trace of the lap that completed this frame
   * (deslots included), for the lift-off coach. */
  traceDone: LapTrace | null = null;
  /** The ghost `traceDone` should be coached against: the target as it
   * stood while that lap was driven (before the lap could replace it). */
  traceTarget: { ghost: GhostLap; label: string } | null = null;
  private recorder = new GhostRecorder();
  private traces = new LapTraceRecorder();
  private mapId = '';
  private mapName = '';
  /** Session clock when the current lap started (-1 before the first line crossing). */
  private lapStart = -1;
  private lap = -1;

  /** Load the circuit's ghosts. With `trackLength`, ghosts recorded on a
   * different layout of the same circuit are ignored. */
  load(mapId: string, mapName: string, trackLength?: number): void {
    this.mapId = mapId;
    this.mapName = mapName;
    const fits = (g: GhostLap | null) => (g && (trackLength === undefined || ghostFitsTrack(g, trackLength)) ? g : null);
    this.best = fits(loadBestGhost(mapId));
    this.rival = fits(loadRivalGhost(mapId));
    this.medal = null;
    this.medalTarget = null;
    this.medals = null;
    this.reference = null;
    this.reset();
  }

  reset(): void {
    this.recorder.reset();
    this.traces.reset();
    this.lapStart = -1;
    this.lap = -1;
    this.lapDone = null;
    this.traceDone = null;
  }

  /** Pick the ghost the delta is measured against (remembered). */
  setTarget(target: GhostTarget): void {
    this.targetPref = target;
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(TARGET_KEY, target);
    } catch { /* not remembered */ }
  }

  /**
   * The circuit's medals are known: build the next-medal ghost from the
   * reference lap. `held` is the best medal won so far; with every medal won
   * the ghost keeps driving the author time.
   */
  setMedals(times: MedalTimes | null, reference: ReferenceLap | null, held: Medal | null): void {
    this.medals = times;
    this.reference = reference;
    this.medalTarget = times ? nextMedal(held) ?? 'author' : null;
    this.medal = times && reference && this.medalTarget
      ? medalGhost({ id: this.mapId, name: this.mapName }, reference, this.medalTarget, times)
      : null;
  }

  /**
   * Feed the local car every frame of a running session. Returns the new
   * personal best when the lap just completed beat it.
   */
  update(
    clock: number,
    car: CarVisual,
    track: TrackModel,
    driver: { name: string; colorIndex: number; design: number; setup: CarSetup },
  ): GhostLap | null {
    if (car.lap !== this.lap) {
      this.lap = car.lap;
      this.lapStart = car.lap >= 1 ? clock : -1;
    }
    this.traceDone = this.traces.update(clock, car, track.length);
    this.traceTarget = this.traceDone ? this.target : null;
    const done = this.recorder.update(clock, car, track);
    this.lapDone = done ? done.lapTime : null;
    if (!done || (this.best && this.best.lapTime <= done.lapTime)) return null;
    const ghost: GhostLap = {
      format: 'slotcar-ghost', version: 1, mapId: this.mapId, mapName: this.mapName,
      driver: driver.name, colorIndex: driver.colorIndex, design: driver.design, setup: driver.setup,
      handling: HANDLING_VERSION, lapTime: done.lapTime, date: Date.now(), frames: done.frames,
    };
    this.best = ghost;
    saveBestGhost(ghost);
    return ghost;
  }

  /** Time into the current lap, or null before the first crossing. */
  lapTime(clock: number): number | null {
    return this.lapStart >= 0 ? clock - this.lapStart : null;
  }

  /** The ghost the delta is measured against: the chosen one if it exists,
   * else your best, the rival, then the medal ghost. */
  get target(): { ghost: GhostLap; label: string; kind: GhostTarget } | null {
    const options: Record<GhostTarget, { ghost: GhostLap; label: string; kind: GhostTarget } | null> = {
      best: this.best ? { ghost: this.best, label: `best ${this.best.lapTime.toFixed(3)}`, kind: 'best' } : null,
      rival: this.rival ? { ghost: this.rival, label: this.rival.driver, kind: 'rival' } : null,
      medal: this.medal && this.medalTarget
        ? { ghost: this.medal, label: `${MEDAL_LABEL[this.medalTarget].toLowerCase()} ${this.medal.lapTime.toFixed(2)}`, kind: 'medal' }
        : null,
    };
    return options[this.targetPref] ?? options.best ?? options.rival ?? options.medal;
  }

  /** Seconds behind (+) or ahead (−) of the target ghost at this point of the lap. */
  delta(clock: number, car: CarVisual, track: TrackModel): number | null {
    const t = this.lapTime(clock);
    const target = this.target;
    if (t === null || !target || car.deslotted) return null;
    // Just after the line the car's s is small; just before the first frame
    // of a lap it can still read as the end of the previous one.
    const distance = car.s > track.length * 0.75 && t < 3 ? car.s - track.length : car.s;
    const ghostT = ghostTimeAtDistance(target.ghost, distance);
    return ghostT === null ? null : t - ghostT;
  }

  /**
   * The latest sector against the target ghost: your split minus the
   * ghost's time for the same sector (− = you were quicker). After the line
   * it reports sector 3 of the lap just finished.
   */
  sectorDelta(car: CarVisual, track: TrackModel): { sector: number; delta: number } | null {
    const target = this.target;
    const sec = car.sectors;
    if (!target || !sec) return null;
    const ghost = target.ghost;
    const lines = [0, ...sectorBoundaries(track.length)];
    const ghostAt = (i: number): number | null => (i >= SECTOR_COUNT
      ? ghost.lapTime
      : i === 0 ? 0 : ghostTimeAtDistance(ghost, lines[i] - ghost.frames[0]));
    const live = sec.cur.length > 0;
    const splits = live ? sec.cur : sec.last;
    if (!splits.length) return null;
    const k = live ? splits.length - 1 : SECTOR_COUNT - 1;
    const a = ghostAt(k);
    const b = ghostAt(k + 1);
    if (a === null || b === null) return null;
    return { sector: k + 1, delta: splits[k] - (b - a) };
  }

  /** Ghost cars to draw this frame. */
  visuals(clock: number, track: TrackModel): CarVisual[] {
    const t = this.lapTime(clock);
    if (t === null) return [];
    const out: CarVisual[] = [];
    if (this.best && t <= this.best.lapTime) {
      const v = ghostVisual(this.best, t, track, GHOST_BEST_ID, 'Your ghost');
      if (v) out.push(v);
    }
    if (this.rival && t <= this.rival.lapTime) {
      const v = ghostVisual(this.rival, t, track, GHOST_RIVAL_ID, this.rival.driver);
      if (v) out.push(v);
    }
    // The medal ghost only joins in when it is the one you race against.
    if (this.medal && this.target?.kind === 'medal' && t <= this.medal.lapTime) {
      const v = ghostVisual(this.medal, t, track, GHOST_MEDAL_ID, this.medal.driver);
      if (v) out.push(v);
    }
    return out;
  }
}
