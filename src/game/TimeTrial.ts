import type { CarSetup, CarVisual } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import {
  GhostRecorder, ghostFitsTrack, ghostTimeAtDistance, ghostVisual, loadBestGhost, loadRivalGhost, saveBestGhost,
  type GhostLap,
} from './Ghost';

/** Car ids the ghosts render with (never used by real cars). */
export const GHOST_BEST_ID = 900;
export const GHOST_RIVAL_ID = 901;

/**
 * Time trial bookkeeping for the local car: records every lap, keeps the
 * personal-best ghost on disk, and places the best and rival ghosts on track
 * in step with the lap you are driving.
 */
export class TimeTrial {
  best: GhostLap | null = null;
  rival: GhostLap | null = null;
  private recorder = new GhostRecorder();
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
    this.reset();
  }

  reset(): void {
    this.recorder.reset();
    this.lapStart = -1;
    this.lap = -1;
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
    const done = this.recorder.update(clock, car, track);
    if (!done || (this.best && this.best.lapTime <= done.lapTime)) return null;
    const ghost: GhostLap = {
      format: 'slotcar-ghost', version: 1, mapId: this.mapId, mapName: this.mapName,
      driver: driver.name, colorIndex: driver.colorIndex, design: driver.design, setup: driver.setup,
      lapTime: done.lapTime, date: Date.now(), frames: done.frames,
    };
    this.best = ghost;
    saveBestGhost(ghost);
    return ghost;
  }

  /** Time into the current lap, or null before the first crossing. */
  lapTime(clock: number): number | null {
    return this.lapStart >= 0 ? clock - this.lapStart : null;
  }

  /** The ghost the delta is measured against: your best, else the rival. */
  get target(): { ghost: GhostLap; label: string } | null {
    if (this.best) return { ghost: this.best, label: `best ${this.best.lapTime.toFixed(3)}` };
    if (this.rival) return { ghost: this.rival, label: this.rival.driver };
    return null;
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
    return out;
  }
}
