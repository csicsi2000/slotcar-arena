import { sanitizeDesign, sanitizeSetup, type CarSetup, type CarVisual } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

/**
 * Bumped when the handling changes enough to move lap times. A best lap set
 * on older handling may be out of reach, so it stops being the one to beat.
 */
export const HANDLING_VERSION = 2;

/** Ghost frames are recorded this often (seconds). */
export const GHOST_STEP = 1 / 30;

/**
 * A recorded lap: the car's position along the track sampled at a fixed
 * rate from the moment it crossed the line. Stored per circuit in local
 * storage and exportable as a `.slotcar-ghost.json` file to trade.
 */
export interface GhostLap {
  format: 'slotcar-ghost';
  version: 1;
  mapId: string;
  mapName: string;
  driver: string;
  colorIndex: number;
  design: number;
  setup: CarSetup;
  lapTime: number;
  /** HANDLING_VERSION the lap was driven on; absent = before versions. */
  handling?: number;
  /** When the lap was set (ms since epoch). */
  date: number;
  /** Packed frames: s0, lateral0, s1, lateral1, … every GHOST_STEP. s is
   * unwrapped (keeps growing past the lap length) so it is monotonic. */
  frames: number[];
}

/** Records the local car and turns each completed lap into a GhostLap. */
export class GhostRecorder {
  private frames: number[] = [];
  private lapStart = -1;
  private nextAt = 0;
  private lastS = 0;
  private unwrapped = 0;
  private lastLap = -1;

  reset(): void {
    this.frames = [];
    this.lapStart = -1;
    this.lastLap = -1;
  }

  /**
   * Feed the car every simulation step. Returns the lap that just ended
   * (when the car crossed the line this step), else null.
   */
  update(
    time: number,
    car: { s: number; lateral: number; lap: number; lastLap: number; deslotted: boolean },
    track: TrackModel,
  ): { lapTime: number; frames: number[] } | null {
    let finished: { lapTime: number; frames: number[] } | null = null;
    if (car.lap !== this.lastLap) {
      // A new lap started. The one just completed is only a clean ghost if
      // we saw it from its very first frame.
      if (this.lapStart >= 0 && this.lastLap >= 1 && car.lap === this.lastLap + 1 && car.lastLap > 0) {
        finished = { lapTime: car.lastLap, frames: this.frames };
      }
      this.frames = [];
      this.lapStart = time;
      this.nextAt = time;
      this.unwrapped = car.s > track.length / 2 ? car.s - track.length : car.s;
      this.lastS = car.s;
      this.lastLap = car.lap;
    }
    if (this.lapStart < 0) return finished;
    // A deslot ruins the lap for ghost purposes: stop recording it.
    if (car.deslotted) { this.lapStart = -1; return finished; }
    this.unwrapped += track.signedDistance(this.lastS, car.s);
    this.lastS = car.s;
    while (time >= this.nextAt) {
      this.frames.push(round(this.unwrapped, 100), round(car.lateral, 100));
      this.nextAt += GHOST_STEP;
    }
    return finished;
  }
}

function round(v: number, scale: number): number {
  return Math.round(v * scale) / scale;
}

/** Position of a ghost `t` seconds into its lap. */
export function ghostAt(ghost: GhostLap, t: number): { s: number; lateral: number; speed: number } | null {
  const n = ghost.frames.length / 2;
  if (n < 2) return null;
  const f = Math.max(0, t / GHOST_STEP);
  const i = Math.min(n - 2, Math.floor(f));
  const u = Math.min(1, f - i);
  const s0 = ghost.frames[i * 2];
  const s1 = ghost.frames[i * 2 + 2];
  const l0 = ghost.frames[i * 2 + 1];
  const l1 = ghost.frames[i * 2 + 3];
  return { s: s0 + (s1 - s0) * u, lateral: l0 + (l1 - l0) * u, speed: Math.max(0, (s1 - s0) / GHOST_STEP) };
}

/** Lap time at which the ghost reached distance `s` into its lap (for the
 * live delta), or null if out of range. */
export function ghostTimeAtDistance(ghost: GhostLap, distance: number): number | null {
  const n = ghost.frames.length / 2;
  if (n < 2) return null;
  const start = ghost.frames[0];
  const target = start + distance;
  let lo = 0;
  let hi = n - 1;
  if (target < ghost.frames[0] || target > ghost.frames[hi * 2]) return null;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ghost.frames[mid * 2] <= target) lo = mid;
    else hi = mid;
  }
  const a = ghost.frames[lo * 2];
  const b = ghost.frames[hi * 2];
  const u = b > a ? (target - a) / (b - a) : 0;
  return (lo + u) * GHOST_STEP;
}

/** A renderable car for the ghost at lap time t. */
export function ghostVisual(ghost: GhostLap, t: number, track: TrackModel, id: number, label: string): CarVisual | null {
  const at = ghostAt(ghost, t);
  if (!at) return null;
  const s = track.wrapS(at.s);
  return {
    id, name: label, colorIndex: ghost.colorIndex, design: ghost.design, s, lateral: at.lateral,
    speed: at.speed, inPit: false, deslotted: false, world: track.pointAt(s, at.lateral), worldY: 0,
    falling: false, worldAngle: track.headingAt(s), gripLoad: 0, lane: 0, lap: 0, position: 0,
    bestLap: ghost.lapTime, lastLap: 0, laps: [], penalties: 0, wear: 0, slide: 0, finished: false,
    fuel: 1, pitRequest: false, pitTimer: 0, yawOffset: 0, jumpStart: false, ghost: true,
  };
}

export function sanitizeGhost(raw: unknown): GhostLap | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<GhostLap>;
  if (r.format !== 'slotcar-ghost' || typeof r.mapId !== 'string') return null;
  if (typeof r.lapTime !== 'number' || !(r.lapTime > 0) || !Array.isArray(r.frames)) return null;
  if (r.frames.length < 4 || r.frames.length % 2 !== 0 || r.frames.length > 200000) return null;
  if (!r.frames.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  return {
    format: 'slotcar-ghost',
    version: 1,
    mapId: r.mapId,
    mapName: typeof r.mapName === 'string' ? r.mapName.slice(0, 60) : r.mapId,
    driver: typeof r.driver === 'string' ? r.driver.slice(0, 18) : 'Ghost',
    colorIndex: Number.isInteger(r.colorIndex) ? (r.colorIndex as number) % 8 : 0,
    design: sanitizeDesign(r.design),
    setup: sanitizeSetup(r.setup),
    lapTime: r.lapTime,
    ...(Number.isInteger(r.handling) ? { handling: r.handling } : {}),
    date: typeof r.date === 'number' ? r.date : 0,
    frames: r.frames,
  };
}

/** True when the ghost was recorded on a lap of this length. A layout
 * change (a rebuilt built-in circuit, an edited custom track) keeps its id,
 * so a ghost from the old shape is told apart by the distance it covers. */
export function ghostFitsTrack(ghost: GhostLap, trackLength: number): boolean {
  const f = ghost.frames;
  if (f.length < 4) return false;
  const span = f[f.length - 2] - f[0];
  return Math.abs(span - trackLength) <= Math.max(4, trackLength * 0.02);
}

const OWN_KEY = (mapId: string) => `slotcar.ghost.${mapId}`;
const OLD_KEY = (mapId: string) => `slotcar.ghost-old.${mapId}`;
const RIVAL_KEY = (mapId: string) => `slotcar.ghost-rival.${mapId}`;

function read(key: string): GhostLap | null {
  try {
    const text = localStorage.getItem(key);
    return text ? sanitizeGhost(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

function write(key: string, ghost: GhostLap | null): void {
  try {
    if (ghost) localStorage.setItem(key, JSON.stringify(ghost));
    else localStorage.removeItem(key);
  } catch { /* storage full or blocked */ }
}

/** True when a lap was driven on the handling the game has now. */
export const ghostIsCurrent = (ghost: GhostLap): boolean => ghost.handling === HANDLING_VERSION;

/** Your personal best ghost on a circuit, set on today's handling. */
export const loadBestGhost = (mapId: string): GhostLap | null => {
  const ghost = read(OWN_KEY(mapId));
  return ghost && ghostIsCurrent(ghost) ? ghost : null;
};
/** Save a new best. A best from older handling is moved aside, not lost. */
export const saveBestGhost = (ghost: GhostLap): void => {
  const old = read(OWN_KEY(ghost.mapId));
  if (old && !ghostIsCurrent(old)) write(OLD_KEY(ghost.mapId), old);
  write(OWN_KEY(ghost.mapId), ghost);
};
/** A ghost imported from a friend's file. */
export const loadRivalGhost = (mapId: string) => read(RIVAL_KEY(mapId));
export const saveRivalGhost = (ghost: GhostLap | null, mapId?: string) => write(RIVAL_KEY(ghost?.mapId ?? mapId ?? ''), ghost);

export function downloadGhost(ghost: GhostLap): void {
  const blob = new Blob([JSON.stringify(ghost)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${ghost.mapName.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${ghost.lapTime.toFixed(3)}.slotcar-ghost.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function readGhostFile(file: File): Promise<GhostLap | null> {
  try {
    return sanitizeGhost(JSON.parse(await file.text()));
  } catch {
    return null;
  }
}
