import type { ResultRow } from '../core/types';

/**
 * Party predictions: before lights out, phones and spectators pick the
 * winner, the first car to deslot and the fastest lap. The host locks the
 * picks at lights out, scores them when the race resolves and keeps a
 * running leaderboard for the evening. Plain data, no DOM, no transport.
 */

export type PredictionCategory = 'winner' | 'deslot' | 'fastest';
export const PREDICTION_CATEGORIES: readonly PredictionCategory[] = ['winner', 'deslot', 'fastest'];

/** Points for a correct pick. Calling the winner is the hardest. */
export const PREDICTION_POINTS: Readonly<Record<PredictionCategory, number>> = { winner: 3, deslot: 2, fastest: 2 };

/** A predictor's picks: a car id per category (any may still be open). */
export type PredictionPicks = Partial<Record<PredictionCategory, number>>;

export interface PredictionEntry {
  /** Stable identity of the predictor (persistent driver id or similar). */
  key: string;
  name: string;
  picks: PredictionPicks;
  /** The car this predictor drives, if any (shown on the big screen). */
  carId?: number;
}

/** How a race turned out, as far as predictions care. Null: nobody (no
 * finisher, nobody came off, no timed lap). */
export type RaceOutcome = Record<PredictionCategory, number | null>;

export interface PredictionScore {
  key: string;
  name: string;
  points: number;
  hits: PredictionCategory[];
}

export interface LeaderboardRow {
  key: string;
  name: string;
  points: number;
  /** Correct picks over the evening. */
  hits: number;
  /** Races this predictor had picks in. */
  races: number;
}

export type PickResult = 'ok' | 'locked' | 'invalid';

/** The race outcome from the classification and the first car to deslot. */
export function raceOutcome(results: readonly ResultRow[], firstDeslot: number | null): RaceOutcome {
  const winner = results.find((r) => r.position === 1 && r.finished) ?? null;
  let fastest: ResultRow | null = null;
  for (const row of results) {
    if (row.bestLap > 0 && (!fastest || row.bestLap < fastest.bestLap)) fastest = row;
  }
  return { winner: winner?.carId ?? null, deslot: firstDeslot, fastest: fastest?.carId ?? null };
}

/** Score one predictor's picks against an outcome. */
export function scorePicks(picks: PredictionPicks, outcome: RaceOutcome): { points: number; hits: PredictionCategory[] } {
  const hits = PREDICTION_CATEGORIES.filter((c) => picks[c] !== undefined && outcome[c] !== null && picks[c] === outcome[c]);
  return { points: hits.reduce((sum, c) => sum + PREDICTION_POINTS[c], 0), hits };
}

export class PredictionBook {
  /** Counts the races predicted this evening (1 = the first). */
  round = 1;
  /** Lights are out: picks are frozen until the race resolves. */
  locked = false;
  /** This round's picks, by predictor key. */
  readonly entries = new Map<string, PredictionEntry>();
  /** The evening's running totals, by predictor key. */
  private readonly totals = new Map<string, LeaderboardRow>();
  /** The last resolved race: its outcome and everybody's score. */
  lastOutcome: RaceOutcome | null = null;
  lastScores: PredictionScore[] = [];

  /**
   * Take a (partial) pick: only the categories given change. A car id must
   * be on the grid (`valid`). Refused once the lights are out.
   */
  pick(key: string, name: string, picks: PredictionPicks, valid: (carId: number) => boolean, carId?: number): PickResult {
    if (this.locked) return 'locked';
    const given = PREDICTION_CATEGORIES.filter((c) => picks[c] !== undefined);
    if (!key || given.length === 0) return 'invalid';
    for (const c of given) {
      const id = picks[c]!;
      if (!Number.isInteger(id) || !valid(id)) return 'invalid';
    }
    const entry = this.entries.get(key) ?? { key, name, picks: {} };
    entry.name = name;
    if (carId !== undefined) entry.carId = carId; else delete entry.carId;
    for (const c of given) entry.picks[c] = picks[c];
    this.entries.set(key, entry);
    return 'ok';
  }

  /** Lights out: no more picks for this race. */
  lock(): void {
    this.locked = true;
  }

  /** The race was abandoned (restarted, or the host went back to the lobby):
   * the picks stand for the next start. */
  unlock(): void {
    this.locked = false;
  }

  /**
   * The race is over: score the locked picks, add them to the evening and
   * open the next round with a clean sheet. Null if nothing was locked.
   */
  resolve(outcome: RaceOutcome): PredictionScore[] | null {
    if (!this.locked) return null;
    const scores: PredictionScore[] = [];
    for (const entry of this.entries.values()) {
      const { points, hits } = scorePicks(entry.picks, outcome);
      scores.push({ key: entry.key, name: entry.name, points, hits });
      const total = this.totals.get(entry.key) ?? { key: entry.key, name: entry.name, points: 0, hits: 0, races: 0 };
      total.name = entry.name;
      total.points += points;
      total.hits += hits.length;
      total.races++;
      this.totals.set(entry.key, total);
    }
    scores.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
    this.lastOutcome = outcome;
    this.lastScores = scores;
    this.entries.clear();
    this.locked = false;
    this.round++;
    return scores;
  }

  /** Points, then correct picks, then name. */
  leaderboard(): LeaderboardRow[] {
    return [...this.totals.values()].sort((a, b) => b.points - a.points || b.hits - a.hits || a.name.localeCompare(b.name));
  }

  /** The lobby closed: forget the evening. */
  reset(): void {
    this.round = 1;
    this.locked = false;
    this.entries.clear();
    this.totals.clear();
    this.lastOutcome = null;
    this.lastScores = [];
  }
}
