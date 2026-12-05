/**
 * Pit-stop quick-time event. While the car stands in its box, a pointer
 * spins round a dial and the driver stops it with the lane-change control
 * (or a tap on the dial). Stopping inside the green sector speeds the crew
 * up, the bright middle of it even more; a miss costs a little time. Each
 * stop has a few rounds — fuel, tyres, release — and the pointer spins
 * faster every round.
 *
 * The dial is a pure function of time and a seed: the pointer turns at a
 * fixed rate between presses, and the green sectors come from a seeded
 * generator. A guest sends *when* it pressed (on its own dial clock), never
 * a grade: the host runs a mirror of the same dial (`pressAt`) and grades
 * the press itself, inside a lag window and after the pause that follows
 * every press, so a modified client cannot award itself perfect stops.
 */

/** Crew events per pit stop: each must be hit before the car may leave. */
export const PIT_QTE_ROUNDS = 3;
export const PIT_QTE_LABELS = ['Refuel', 'Tyres', 'Release'] as const;

/** Grades, as carried in CarInput.pitQte. */
export const QTE_NONE = 0;
export const QTE_MISS = 1;
export const QTE_GOOD = 2;
export const QTE_PERFECT = 3;

/** Pointer speed per round, degrees per second. */
const SPIN = [290, 360, 430];
/** Full width of the green sector per round, degrees. */
const GREEN = [70, 58, 48];
/** Full width of the bright "perfect" band in the middle of it. */
const PERFECT = 16;
/** After a hit the next event starts almost at once … */
const HIT_PAUSE = 0.12;
/** … after a miss the pointer stalls a moment, so mashing never pays. */
const MISS_PAUSE = 0.45;
/** How long a verdict stays on the dial (it overlaps the next round). */
const VERDICT_TIME = 0.6;

export interface PitQteView {
  /** Round being played (0-based), or the one just judged. */
  round: number;
  label: string;
  /** Pointer angle, degrees clockwise from 12 o'clock. */
  pointer: number;
  /** Centre and full width of the green sector, degrees. */
  greenCenter: number;
  greenWidth: number;
  perfectWidth: number;
  /** Verdict of the last press, shown for a moment. */
  result: number;
  /** The grade each event was finally hit with (misses are not kept). */
  results: number[];
  /** Misses so far this stop. */
  misses: number;
  /** True while the pointer is stalled after a press. */
  paused: boolean;
}

/** Shortest unsigned angle between two bearings, degrees. */
export function angleGap(a: number, b: number): number {
  const d = (((a - b) % 360) + 540) % 360 - 180;
  return Math.abs(d);
}

/** Grade a pointer stopped at `pointer` against a sector. */
export function gradeQte(pointer: number, greenCenter: number, greenWidth: number, perfectWidth = PERFECT): number {
  const gap = angleGap(pointer, greenCenter);
  if (gap <= perfectWidth / 2) return QTE_PERFECT;
  if (gap <= greenWidth / 2) return QTE_GOOD;
  return QTE_MISS;
}

/** A small deterministic generator: host and guest draw the same greens. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The seed of one pit stop's dial, from data both ends of a link share. */
export function pitQteSeed(carId: number, lap: number): number {
  return (Math.imul(carId + 1, 0x9e3779b1) ^ Math.imul(lap + 7, 0x85ebca6b)) >>> 0;
}

/** Host: how far behind its own dial clock a guest's press may be stamped
 * (one round trip plus the snapshot delay), in seconds. */
export function qteLagWindow(pingMs: number | undefined): number {
  return Math.max(0.15, Math.min(0.5, ((pingMs ?? 120) * 1.5) / 1000 + 0.12));
}

export class PitQte {
  private active = false;
  private round = 0;
  private greenCenter = 0;
  /** Dial clock: seconds since the car stopped in its box. */
  private elapsed = 0;
  /** The pointer stands at `spinPointer` until `spinStart`, then turns. */
  private spinStart = 0;
  private spinPointer = 0;
  private verdictUntil = 0;
  private lastPress = -Infinity;
  private lastResult = QTE_NONE;
  private results: number[] = [];
  private misses = 0;
  private readonly random: () => number;

  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  /**
   * Advance one frame. `inBox` is true while the car is stopped for service;
   * `press` is true on the frame the driver presses. Returns a grade on the
   * frame a press is judged, otherwise QTE_NONE. A miss replays the same
   * event; only hits move on to the next one.
   */
  update(dt: number, inBox: boolean, press: boolean): number {
    if (!inBox) {
      this.active = false;
      return QTE_NONE;
    }
    if (!this.active) {
      this.active = true;
      this.results = [];
      this.misses = 0;
      this.elapsed = 0;
      this.spinStart = 0;
      this.spinPointer = 0;
      this.verdictUntil = 0;
      this.lastPress = -Infinity;
      this.lastResult = QTE_NONE;
      this.startRound(0, 0);
    }
    // Judge the press against the pointer the driver saw on screen, then
    // move the clock on: advancing first would push every press a frame late.
    const grade = press ? this.judge(this.elapsed) : QTE_NONE;
    this.elapsed += dt;
    return grade;
  }

  /** The dial clock, in seconds since the stop began. */
  get clock(): number { return this.elapsed; }

  get isActive(): boolean { return this.active; }

  /**
   * Host: grade a press a guest stamped at `t` on its own dial clock. The
   * press must fall inside the lag window behind this mirror's clock, after
   * the pause of the previous press, and inside the box stop at all.
   */
  pressAt(t: number, lagWindow: number): number {
    if (!this.active || !Number.isFinite(t)) return QTE_NONE;
    if (t > this.elapsed + 0.05 || t < this.elapsed - lagWindow) return QTE_NONE;
    return this.judge(Math.min(t, this.elapsed));
  }

  private judge(t: number): number {
    if (this.results.length >= PIT_QTE_ROUNDS) return QTE_NONE;
    // Cooldown: the pointer stalls after every press, and presses must move
    // forward in time.
    if (t < this.spinStart - 1e-9 || t <= this.lastPress) return QTE_NONE;
    const pointer = this.pointerAt(t);
    const grade = gradeQte(pointer, this.greenCenter, GREEN[this.round]);
    this.lastResult = grade;
    this.lastPress = t;
    this.verdictUntil = t + VERDICT_TIME;
    this.spinPointer = pointer;
    if (grade === QTE_MISS) {
      this.misses++;
      this.spinStart = t + MISS_PAUSE;
      this.placeGreen(pointer);
    } else {
      this.results.push(grade);
      if (this.round + 1 < PIT_QTE_ROUNDS) this.startRound(this.round + 1, pointer);
      this.spinStart = t + HIT_PAUSE;
    }
    return grade;
  }

  private pointerAt(t: number): number {
    if (t <= this.spinStart) return this.spinPointer;
    return (this.spinPointer + SPIN[this.round] * (t - this.spinStart)) % 360;
  }

  /** What the dial shows, or null when there is nothing to show. */
  view(): PitQteView | null {
    if (!this.active) return null;
    return {
      round: this.round,
      label: PIT_QTE_LABELS[this.round],
      pointer: this.pointerAt(this.elapsed),
      greenCenter: this.greenCenter,
      greenWidth: GREEN[this.round],
      perfectWidth: PERFECT,
      result: this.elapsed < this.verdictUntil ? this.lastResult : QTE_NONE,
      results: [...this.results],
      misses: this.misses,
      paused: this.elapsed < this.spinStart,
    };
  }

  private startRound(round: number, pointer: number): void {
    this.round = round;
    this.placeGreen(pointer);
  }

  /** The pointer keeps going from where it stopped; the green lands a
   * quarter to two-thirds of a turn ahead, so there is time to read it
   * but never a long wait. */
  private placeGreen(pointer: number): void {
    this.greenCenter = (pointer + 90 + this.random() * 150) % 360;
  }
}
