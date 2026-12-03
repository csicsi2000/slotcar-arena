/**
 * Pit-stop quick-time event. While the car stands in its box, a pointer
 * spins round a dial and the driver stops it with the lane-change control
 * (or a tap on the dial). Stopping inside the green sector speeds the crew
 * up, the bright middle of it even more; a miss costs a little time. Each
 * stop has a few rounds — fuel, tyres, release — and the pointer spins
 * faster every round.
 *
 * The dial is judged on the driver's own screen, so network lag never
 * decides a hit: only the grade (CarInput.pitQte) travels to the host.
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

export class PitQte {
  private active = false;
  private round = 0;
  private pointer = 0;
  private greenCenter = 0;
  private pause = 0;
  private verdictTimer = 0;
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
      this.pointer = 0;
      this.verdictTimer = 0;
      this.lastResult = QTE_NONE;
      this.startRound(0);
    }
    this.verdictTimer = Math.max(0, this.verdictTimer - dt);
    if (this.results.length >= PIT_QTE_ROUNDS) return QTE_NONE;
    if (this.pause > 0) {
      this.pause -= dt;
      return QTE_NONE;
    }
    // Judge the press against the pointer the driver saw on screen, then
    // move it on: advancing first would push every press a frame late.
    if (!press) {
      this.pointer = (this.pointer + SPIN[this.round] * dt) % 360;
      return QTE_NONE;
    }
    const grade = gradeQte(this.pointer, this.greenCenter, GREEN[this.round]);
    this.lastResult = grade;
    this.verdictTimer = VERDICT_TIME;
    if (grade === QTE_MISS) {
      this.misses++;
      this.pause = MISS_PAUSE;
      this.placeGreen();
    } else {
      this.results.push(grade);
      if (this.round + 1 < PIT_QTE_ROUNDS) this.startRound(this.round + 1);
      this.pause = HIT_PAUSE;
    }
    return grade;
  }

  /** What the dial shows, or null when there is nothing to show. */
  view(): PitQteView | null {
    if (!this.active) return null;
    return {
      round: this.round,
      label: PIT_QTE_LABELS[this.round],
      pointer: this.pointer,
      greenCenter: this.greenCenter,
      greenWidth: GREEN[this.round],
      perfectWidth: PERFECT,
      result: this.verdictTimer > 0 ? this.lastResult : QTE_NONE,
      results: [...this.results],
      misses: this.misses,
      paused: this.pause > 0,
    };
  }

  private startRound(round: number): void {
    this.round = round;
    this.placeGreen();
  }

  /** The pointer keeps going from where it stopped; the green lands a
   * quarter to two-thirds of a turn ahead, so there is time to read it
   * but never a long wait. */
  private placeGreen(): void {
    this.greenCenter = (this.pointer + 90 + this.random() * 150) % 360;
  }
}
