import type { ResultRow } from '../core/types';

/** F1 points for P1…P10. */
export const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
/** Bonus for the fastest lap of the race, if set by a top-10 finisher. */
export const FASTEST_LAP_POINT = 1;

export type RoundFormat = 'race' | 'weekend';

export interface ChampionshipDriver {
  /** Stable across sessions: humans by their persistent driver id (older
   * saves: by lower-cased name), robots by their seat. */
  key: string;
  name: string;
  colorIndex: number;
  robot: boolean;
  points: number;
  wins: number;
  podiums: number;
  /** Finishing position per round (null = did not take part). */
  results: (number | null)[];
}

export interface ChampionshipState {
  format: 'slotcar-championship';
  version: 1;
  name: string;
  /** Map ids, one per round, in calendar order. */
  rounds: string[];
  /** Each round is a single race, or a full practice → qualifying → race weekend. */
  roundFormat: RoundFormat;
  /** Index of the round being run next (rounds.length once finished). */
  round: number;
  drivers: ChampionshipDriver[];
  /** Every round is a pursuit race, chosen when the season was created.
   * Without it rounds never run as a pursuit, and a pursuit result that
   * reaches the table anyway scores no points. */
  pursuit?: boolean;
}

export const CHAMPIONSHIP_KEY = 'slotcar.championship';

export function createChampionship(
  name: string, rounds: string[], roundFormat: RoundFormat = 'race', options: { pursuit?: boolean } = {},
): ChampionshipState {
  if (!rounds.length) throw new Error('A championship needs at least one round');
  return {
    format: 'slotcar-championship', version: 1, name, rounds: [...rounds], roundFormat, round: 0, drivers: [],
    ...(options.pursuit ? { pursuit: true } : {}),
  };
}

export function driverKey(row: { name: string; carId: number }, robot: boolean, id?: string): string {
  if (robot) return `ai:${row.carId}`;
  return id ? `human:id:${id}` : legacyKey(row.name);
}

/** How humans were keyed before driver ids: by lower-cased display name. */
function legacyKey(name: string): string {
  return `human:${name.toLowerCase()}`;
}

export function isFinished(state: ChampionshipState): boolean {
  return state.round >= state.rounds.length;
}

export function currentRoundMap(state: ChampionshipState): string | null {
  return isFinished(state) ? null : state.rounds[state.round];
}

/**
 * Score a race into the championship and advance to the next round.
 * `robots` lists the car ids driven by the AI. Returns a new state.
 */
export function recordRound(
  state: ChampionshipState,
  results: ResultRow[],
  robots: Set<number>,
  /** Persistent driver id per human car, where known. */
  ids: ReadonlyMap<number, string> = new Map(),
): ChampionshipState {
  if (isFinished(state)) return state;
  const next: ChampionshipState = JSON.parse(JSON.stringify(state));
  const roundIndex = next.round;
  // A pursuit only scores in a championship that chose pursuit rounds: its
  // classification (elimination order) is not comparable with a race.
  const scores = state.pursuit === true || !results.some((r) => r.pursuit);
  // Fastest lap among the top ten *finishers*: a retirement's best lap is
  // not eligible for the bonus.
  let fastest: ResultRow | null = null;
  for (const row of results.slice(0, POINTS.length)) {
    if (row.finished && row.bestLap > 0 && (!fastest || row.bestLap < fastest.bestLap)) fastest = row;
  }
  for (const row of results) {
    const robot = robots.has(row.carId);
    const key = driverKey(row, robot, ids.get(row.carId));
    let driver = next.drivers.find((d) => d.key === key);
    if (!driver && !robot && key !== legacyKey(row.name)) {
      // A save from before driver ids: this driver's history sits under
      // their name. Adopt it once; from now on the id is what counts.
      driver = next.drivers.find((d) => d.key === legacyKey(row.name));
      if (driver) driver.key = key;
    }
    if (!driver) {
      driver = {
        key, name: row.name, colorIndex: row.colorIndex, robot,
        points: 0, wins: 0, podiums: 0, results: new Array(state.rounds.length).fill(null),
      };
      next.drivers.push(driver);
    }
    driver.name = row.name;
    driver.colorIndex = row.colorIndex;
    driver.results[roundIndex] = row.position;
    // Only classified finishers score. A retirement keeps its classification
    // position for history but takes no points, and cannot take the
    // fastest-lap bonus either.
    if (!row.finished || !scores) continue;
    driver.points += POINTS[row.position - 1] ?? 0;
    if (fastest && fastest.carId === row.carId) driver.points += FASTEST_LAP_POINT;
    if (row.position === 1) driver.wins++;
    if (row.position <= 3) driver.podiums++;
  }
  next.round++;
  return next;
}

/** Standings: points, then wins, then best finishes (count-back). */
export function standings(state: ChampionshipState): ChampionshipDriver[] {
  const countBack = (d: ChampionshipDriver) => d.results
    .filter((r): r is number => r !== null)
    .sort((a, b) => a - b);
  return [...state.drivers].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.wins !== a.wins) return b.wins - a.wins;
    const ca = countBack(a);
    const cb = countBack(b);
    for (let i = 0; i < Math.max(ca.length, cb.length); i++) {
      const diff = (ca[i] ?? 99) - (cb[i] ?? 99);
      if (diff) return diff;
    }
    return a.name.localeCompare(b.name);
  });
}

export function sanitizeChampionship(raw: unknown): ChampionshipState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<ChampionshipState>;
  if (r.format !== 'slotcar-championship' || !Array.isArray(r.rounds) || !r.rounds.length) return null;
  if (!r.rounds.every((id) => typeof id === 'string')) return null;
  const round = typeof r.round === 'number' && Number.isInteger(r.round) ? Math.max(0, Math.min(r.rounds.length, r.round)) : 0;
  const drivers = Array.isArray(r.drivers) ? r.drivers.filter((d) => d && typeof d.key === 'string' && typeof d.name === 'string') : [];
  return {
    format: 'slotcar-championship',
    version: 1,
    name: typeof r.name === 'string' ? r.name.slice(0, 60) : 'Championship',
    rounds: r.rounds,
    roundFormat: r.roundFormat === 'weekend' ? 'weekend' : 'race',
    round,
    ...(r.pursuit === true ? { pursuit: true } : {}),
    drivers: drivers.map((d) => ({
      key: d.key,
      name: d.name,
      colorIndex: Number(d.colorIndex) || 0,
      robot: !!d.robot,
      points: Number(d.points) || 0,
      wins: Number(d.wins) || 0,
      podiums: Number(d.podiums) || 0,
      results: Array.isArray(d.results) ? d.results.map((x) => (typeof x === 'number' ? x : null)) : [],
    })),
  };
}

export function loadChampionship(): ChampionshipState | null {
  try {
    const text = localStorage.getItem(CHAMPIONSHIP_KEY);
    return text ? sanitizeChampionship(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

export function saveChampionship(state: ChampionshipState | null): void {
  try {
    if (state) localStorage.setItem(CHAMPIONSHIP_KEY, JSON.stringify(state));
    else localStorage.removeItem(CHAMPIONSHIP_KEY);
  } catch { /* storage blocked */ }
}
