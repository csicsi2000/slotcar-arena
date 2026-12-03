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

/** Rounds per pit stop. */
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
/** Pause showing a verdict before the next round starts. */
const RESULT_TIME = 0.55;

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
  /** Verdict of the round just played, shown for a moment. */
  result: number;
  /** Every round's verdict so far this stop. */
  results: number[];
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
  private resultTimer = 0;
  private lastResult = QTE_NONE;
  private results: number[] = [];
  private readonly random: () => number;

  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  /**
   * Advance one frame. `inBox` is true while the car is stopped for service;
   * `press` is true on the frame the driver presses. Returns a grade on the
   * frame a round is judged, otherwise QTE_NONE.
   */
  update(dt: number, inBox: boolean, press: boolean): number {
    if (!inBox) {
      this.active = false;
      return QTE_NONE;
    }
    if (!this.active) {
      this.active = true;
      this.results = [];
      this.startRound(0);
    }
    if (this.resultTimer > 0) {
      this.resultTimer -= dt;
      if (this.resultTimer <= 0 && this.round + 1 < PIT_QTE_ROUNDS) this.startRound(this.round + 1);
      return QTE_NONE;
    }
    if (this.results.length >= PIT_QTE_ROUNDS) return QTE_NONE;
    this.pointer = (this.pointer + SPIN[this.round] * dt) % 360;
    if (!press) return QTE_NONE;
    const grade = gradeQte(this.pointer, this.greenCenter, GREEN[this.round]);
    this.lastResult = grade;
    this.results.push(grade);
    this.resultTimer = RESULT_TIME;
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
      result: this.resultTimer > 0 ? this.lastResult : QTE_NONE,
      results: [...this.results],
    };
  }

  private startRound(round: number): void {
    this.round = round;
    this.resultTimer = 0;
    this.lastResult = QTE_NONE;
    // The pointer starts at 12 o'clock; the green sector sits at least a
    // third of a turn away so there is always time to read it.
    this.pointer = 0;
    this.greenCenter = 120 + this.random() * 200;
  }
}
