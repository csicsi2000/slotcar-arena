import type { ResultRow, SessionType } from '../core/types';
import type { RaceEvent } from './RaceEvents';

/**
 * Post-race awards, computed from the session statistics (the result rows)
 * and the structured race events of the session. Pure functions plus a
 * small holder, `AwardsBoard`, that keeps the Driver of the Day override:
 * a host decision or a phone-vote tally replaces the computed pick.
 */

export type AwardId =
  | 'driverOfTheDay' | 'hardCharger' | 'bestOvertake' | 'cleanestDriver'
  | 'gravelCollector' | 'fastestPitStop' | 'topSpeed';

export interface RaceAward {
  id: AwardId;
  icon: string;
  title: string;
  carId: number;
  name: string;
  colorIndex: number;
  /** The figure behind it ("+5 places", "1.84 s"). */
  value: string;
  /** Driver of the Day: how it was decided. */
  source?: 'computed' | 'override' | 'vote';
}

/** A vote tally: car id → votes. */
export type VoteTally = ReadonlyMap<number, number> | Readonly<Record<number, number>>;

export interface AwardOptions {
  /** Driver of the Day decided elsewhere (wins over everything). */
  driverOfTheDay?: number | null;
  /** Driver of the Day by votes (wins over the computed pick). */
  votes?: VoteTally | null;
}

const kmh = (ms: number) => `${Math.round(ms * 3.6)} km/h`;

function median(values: number[]): number {
  if (!values.length) return 0;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Laps within 15% of the driver's median (not slowed by a stop or an off). */
export function cleanLapCount(laps: number[]): number {
  const m = median(laps);
  return laps.filter((t) => t > 0 && t <= m * 1.15).length;
}

function tallyEntries(votes: VoteTally): [number, number][] {
  const entries = votes instanceof Map
    ? [...votes.entries()]
    : Object.entries(votes).map(([k, v]) => [Number(k), Number(v)] as [number, number]);
  return entries.filter(([id, n]) => Number.isFinite(id) && Number.isFinite(n) && n > 0);
}

/** Places gained from the grid (0 without a grid). */
export function placesGained(r: ResultRow): number {
  return r.grid !== undefined ? r.grid - r.position : 0;
}

function incidentsOf(rows: ResultRow[], events: RaceEvent[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of rows) out.set(r.carId, (r.deslots ?? 0) + (r.penaltyTime > 0 ? 1 : 0));
  for (const e of events) {
    if (e.type !== 'contact') continue;
    out.set(e.carId, (out.get(e.carId) ?? 0) + 1);
    out.set(e.otherId, (out.get(e.otherId) ?? 0) + 1);
  }
  return out;
}

/** Score for the computed Driver of the Day: places gained and clean laps,
 * less incidents. Exported for tests and the tie-break of a vote. */
export function driverOfTheDayScore(r: ResultRow, incidents: number): number {
  const laps = Math.max(1, r.lapTimes.length);
  return Math.max(0, placesGained(r)) * 3
    + (cleanLapCount(r.lapTimes) / laps) * 4
    + (r.position === 1 ? 1.5 : 0)
    - incidents * 1.5
    + (r.finished ? 1 : 0);
}

/** The Driver of the Day and how it was decided, or null without laps. */
export function pickDriverOfTheDay(
  rows: ResultRow[], events: RaceEvent[] = [], options: AwardOptions = {},
): { carId: number; source: 'computed' | 'override' | 'vote' } | null {
  if (options.driverOfTheDay !== undefined && options.driverOfTheDay !== null
    && rows.some((r) => r.carId === options.driverOfTheDay)) {
    return { carId: options.driverOfTheDay, source: 'override' };
  }
  const incidents = incidentsOf(rows, events);
  const score = (r: ResultRow) => driverOfTheDayScore(r, incidents.get(r.carId) ?? 0);
  if (options.votes) {
    const tally = tallyEntries(options.votes).filter(([id]) => rows.some((r) => r.carId === id));
    if (tally.length) {
      const top = Math.max(...tally.map(([, n]) => n));
      const tied = rows.filter((r) => tally.some(([id, n]) => id === r.carId && n === top));
      tied.sort((a, b) => score(b) - score(a) || a.position - b.position);
      return { carId: tied[0].carId, source: 'vote' };
    }
  }
  const candidates = rows.filter((r) => r.lapTimes.length > 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => score(b) - score(a) || a.position - b.position);
  return { carId: candidates[0].carId, source: 'computed' };
}

/** The overtake most worth a trophy: high up the order, at a lane switch,
 * late in the race. */
function bestOvertake(events: RaceEvent[], totalLaps: number) {
  let best: { e: Extract<RaceEvent, { type: 'overtake' }>; score: number } | null = null;
  const perSwitch = new Map<string, number>();
  for (const e of events) {
    if (e.type === 'overtake' && e.switchId !== undefined) {
      const k = `${e.carId}:${e.switchId}`;
      perSwitch.set(k, (perSwitch.get(k) ?? 0) + 1);
    }
  }
  for (const e of events) {
    if (e.type !== 'overtake') continue;
    const multi = e.switchId !== undefined ? perSwitch.get(`${e.carId}:${e.switchId}`) ?? 1 : 1;
    const score = Math.max(0, 12 - e.position) + (e.position === 1 ? 4 : 0) + (e.laneSwitch ? 2 : 0)
      + (multi - 1) * 2 + (totalLaps > 0 ? (e.lap / totalLaps) * 2 : 0);
    if (!best || score >= best.score) best = { e, score };
  }
  return best?.e ?? null;
}

/**
 * Every award this session earns. Race-only awards (Hard Charger, Best
 * Overtake) are skipped for practice and qualifying. A driver can collect
 * more than one award.
 */
export function computeAwards(
  rows: ResultRow[], type: SessionType, events: RaceEvent[] = [], options: AwardOptions = {},
): RaceAward[] {
  const out: RaceAward[] = [];
  const byId = new Map(rows.map((r) => [r.carId, r]));
  const add = (id: AwardId, icon: string, title: string, r: ResultRow, value: string, source?: RaceAward['source']) =>
    out.push({ id, icon, title, carId: r.carId, name: r.name, colorIndex: r.colorIndex, value, ...(source ? { source } : {}) });
  const race = type === 'race';
  const incidents = incidentsOf(rows, events);

  if (race) {
    const dotd = pickDriverOfTheDay(rows, events, options);
    const row = dotd ? byId.get(dotd.carId) : undefined;
    if (row && dotd) {
      const gained = placesGained(row);
      const value = dotd.source === 'vote' ? 'Voted by the fans'
        : dotd.source === 'override' ? 'Chosen by the stewards'
        : gained > 0 ? `+${gained} place${gained > 1 ? 's' : ''}, ${cleanLapCount(row.lapTimes)} clean laps`
        : `${cleanLapCount(row.lapTimes)} clean laps`;
      add('driverOfTheDay', '⭐', 'Driver of the Day', row, value, dotd.source);
    }
    const charger = rows.filter((r) => placesGained(r) > 0)
      .sort((a, b) => placesGained(b) - placesGained(a) || a.position - b.position)[0];
    if (charger) add('hardCharger', '📈', 'Hard Charger', charger, `P${charger.grid} → P${charger.position} (+${placesGained(charger)})`);
    const totalLaps = Math.max(0, ...rows.map((r) => r.laps));
    const pass = bestOvertake(events, totalLaps);
    const passer = pass ? byId.get(pass.carId) : undefined;
    if (pass && passer) {
      const victim = byId.get(pass.passedId);
      add('bestOvertake', '🔀', 'Best Overtake', passer,
        `${victim ? `on ${victim.name}, ` : ''}for P${pass.position} · lap ${Math.max(1, pass.lap)}${pass.laneSwitch ? ' · lane switch' : ''}`);
    }
  }
  const clean = rows.filter((r) => r.lapTimes.length > 0 && (incidents.get(r.carId) ?? 0) === 0)
    .sort((a, b) => a.position - b.position)[0];
  if (clean) add('cleanestDriver', '🧼', 'Cleanest Driver', clean, 'No offs, no contact, no penalties');
  const gravel = rows.filter((r) => (r.deslots ?? 0) > 0)
    .sort((a, b) => (b.deslots ?? 0) - (a.deslots ?? 0) || a.position - b.position)[0];
  if (gravel) add('gravelCollector', '🚧', 'Gravel Collector', gravel, `${gravel.deslots} off${gravel.deslots! > 1 ? 's' : ''}`);
  const stops = rows.flatMap((r) => (r.pitStops ?? []).map((t) => ({ r, t }))).sort((a, b) => a.t - b.t);
  if (stops.length) add('fastestPitStop', '🔧', 'Fastest Pit Stop', stops[0].r, `${stops[0].t.toFixed(2)} s`);
  const speedster = rows.filter((r) => (r.topSpeed ?? 0) > 0).sort((a, b) => (b.topSpeed ?? 0) - (a.topSpeed ?? 0))[0];
  if (speedster) add('topSpeed', '💨', 'Top Speed', speedster, kmh(speedster.topSpeed!));
  return out;
}

/**
 * The awards of the session on screen, with the Driver of the Day
 * override. `setDriverOfTheDay` / `setDriverOfTheDayVotes` are the hooks a
 * host decision or a phone vote calls; listeners re-render the results
 * screen and the party podium.
 */
export class AwardsBoard {
  private override: number | null = null;
  private votes: Map<number, number> | null = null;
  private listeners: (() => void)[] = [];
  /** Bumps on every change, for render caches. */
  version = 0;

  /** Name the Driver of the Day outright (a car id), or null to go back
   * to the vote / computed pick. */
  setDriverOfTheDay(driverId: number | null): void {
    this.override = driverId;
    this.changed();
  }

  /** Decide the Driver of the Day by votes (car id → votes); null clears. */
  setDriverOfTheDayVotes(tally: VoteTally | null): void {
    this.votes = tally ? new Map(tallyEntries(tally)) : null;
    this.changed();
  }

  /** A new session: forget the previous one's decision. */
  reset(): void {
    if (this.override === null && this.votes === null) return;
    this.override = null;
    this.votes = null;
    this.changed();
  }

  options(): AwardOptions {
    return { driverOfTheDay: this.override, votes: this.votes };
  }

  compute(rows: ResultRow[], type: SessionType, events: RaceEvent[] = []): RaceAward[] {
    return computeAwards(rows, type, events, this.options());
  }

  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  private changed(): void {
    this.version++;
    for (const l of this.listeners) l();
  }
}
