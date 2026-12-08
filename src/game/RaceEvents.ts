import type { Difficulty, SessionType } from '../core/types';

/**
 * Structured race events. `GameEvent` is a line of text for the ticker;
 * these are typed facts the game can reason about (achievements, awards).
 * The host's RaceManager emits them and they ride along in every snapshot
 * for a few seconds, so guests see exactly the same stream and can follow
 * their own car. Each event has an id (unique per authority) and the
 * simulation time it happened at; a receiver dedupes by both.
 */

export type MedalTier = 'bronze' | 'silver' | 'gold' | 'author';
export const MEDAL_TIERS: MedalTier[] = ['bronze', 'silver', 'gold', 'author'];
/** 1 = bronze … 4 = author; 0 = none. */
export function medalRank(tier: MedalTier | null | undefined): number {
  return tier ? MEDAL_TIERS.indexOf(tier) + 1 : 0;
}

export type PitGrade = 'none' | 'miss' | 'good' | 'perfect';

/** One line of a finished session, as carried by `sessionEnd`. */
export interface SessionResultLine {
  carId: number;
  position: number;
  /** Starting grid slot (races; 1 = pole). */
  grid?: number;
  finished: boolean;
  /** Completed laps. */
  laps: number;
  deslots: number;
  /** Penalty seconds. */
  penalty: number;
  bestLap: number;
  /** Demoted for a jump start at the lights. */
  jumpStart?: boolean;
  /** An AI driver, with its difficulty when known. */
  robot?: boolean;
  ai?: Difficulty;
}

export type RaceEventBody =
  /** A session was set up (grid staged, lights about to come on). */
  | { type: 'sessionStart'; session: SessionType; circuit: string; totalLaps: number; timed: boolean; weekend: boolean }
  /** A car crossed the line. `time` is the lap time (0 for the out-lap). */
  | { type: 'lap'; carId: number; lap: number; time: number; best: boolean }
  /** A car took the chequered flag in a race. */
  | {
    type: 'finish'; carId: number; position: number; grid: number | null; laps: number;
    deslots: number; penalty: number; jumpStart: boolean;
  }
  /** A car gained a place on track. `laneSwitch` is set when it happened
   * during (or just after) the overtaker's lane change; passes during the
   * same lane change share `switchId`. */
  | { type: 'overtake'; carId: number; passedId: number; position: number; lap: number; laneSwitch: boolean; switchId?: number }
  | { type: 'deslot'; carId: number; lap: number }
  /** Two cars touched. `atFault` is the car penalised for it, if any. */
  | { type: 'contact'; carId: number; otherId: number; atFault: number | null }
  /** A car left its box. `duration` is the time it stood there. */
  | { type: 'pitStop'; carId: number; duration: number; grade: PitGrade; lap: number }
  /** A car moved before the lights went out (sent to the back of the grid). */
  | { type: 'jumpStart'; carId: number }
  /** Lights-out reaction of a car. */
  | { type: 'reaction'; carId: number; time: number; jump: boolean }
  /** The session is over; `results` is the final classification. */
  | {
    type: 'sessionEnd'; session: SessionType; circuit: string; totalLaps: number; timed: boolean;
    /** The race closed a full race weekend. */
    weekend: boolean; results: SessionResultLine[];
  }
  /** A championship's final round was scored: standings by car id. */
  | { type: 'championshipEnd'; standings: { carId: number; position: number }[] }
  // ----- Emitted by features built elsewhere (wired up on merge) -----
  /** A medal earned against a circuit's target times. */
  | { type: 'medal'; carId: number; circuit: string; medal: MedalTier }
  /** Pursuit mode: the car won the pursuit. */
  | { type: 'pursuitWin'; carId: number }
  /** Pursuit mode: the car caught another; `count` is its catches so far this pursuit. */
  | { type: 'pursuitCatch'; carId: number; caughtId: number; count: number }
  /** Push-to-pass: an overtake made while boosting. */
  | { type: 'boostOvertake'; carId: number; passedId: number };

export type RaceEventType = RaceEventBody['type'];

/** An event as stored and sent: the body plus its id and simulation time. */
export type RaceEvent = RaceEventBody & { id: number; t: number };

/** The event of one type, for handlers. */
export type RaceEventOf<K extends RaceEventType> = Extract<RaceEvent, { type: K }>;

/** Seconds an event stays in the snapshot stream. */
export const EVENT_TTL = 9;
/** At most this many events ride in one snapshot. */
export const EVENT_CAP = 40;

/**
 * The host side: numbers events and keeps the recent ones for snapshots.
 * Ids never repeat within one log, even across sessions.
 */
export class RaceEventLog {
  private list: RaceEvent[] = [];
  private nextId = 1;
  /** Listeners get every event the moment it is pushed (host-side consumers). */
  private listeners: ((e: RaceEvent) => void)[] = [];

  push(body: RaceEventBody, t: number): RaceEvent {
    const event = { ...body, id: this.nextId++, t } as RaceEvent;
    this.list.push(event);
    if (this.list.length > EVENT_CAP) this.list.splice(0, this.list.length - EVENT_CAP);
    for (const l of this.listeners) l(event);
    return event;
  }

  /** Forget events older than the snapshot window. */
  prune(now: number): void {
    if (this.list.length && now - this.list[0].t > EVENT_TTL) {
      this.list = this.list.filter((e) => now - e.t <= EVENT_TTL);
    }
  }

  recent(): RaceEvent[] {
    return this.list.map((e) => structuredCloneEvent(e));
  }

  onEvent(listener: (e: RaceEvent) => void): () => void {
    this.listeners.push(listener);
    return () => { this.listeners = this.listeners.filter((l) => l !== listener); };
  }
}

function structuredCloneEvent(e: RaceEvent): RaceEvent {
  if (e.type === 'sessionEnd') return { ...e, results: e.results.map((r) => ({ ...r })) };
  if (e.type === 'championshipEnd') return { ...e, standings: e.standings.map((s) => ({ ...s })) };
  return { ...e };
}

/**
 * The receiving side (host and guests alike): picks the events it has not
 * seen yet out of each snapshot and keeps the current session's history.
 * Snapshots repeat events for a few seconds, and after a host migration
 * the ids start over, so an event is identified by id *and* time.
 */
export class RaceEventInbox {
  private seen = new Set<string>();
  private order: string[] = [];
  private history: RaceEvent[] = [];
  private mapId = '';

  /** New events in this batch, oldest first. */
  ingest(events: RaceEvent[] | undefined, mapId = ''): RaceEvent[] {
    if (mapId && mapId !== this.mapId) {
      this.mapId = mapId;
      this.history = [];
    }
    if (!events?.length) return [];
    const fresh: RaceEvent[] = [];
    for (const e of [...events].sort((a, b) => a.t - b.t || a.id - b.id)) {
      const key = `${e.id}@${e.t.toFixed(3)}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.order.push(key);
      if (e.type === 'sessionStart') this.history = [];
      this.history.push(e);
      fresh.push(e);
    }
    while (this.order.length > 400) this.seen.delete(this.order.shift()!);
    if (this.history.length > 2000) this.history.splice(0, this.history.length - 2000);
    return fresh;
  }

  /** Every event since the current session started (as far as we saw it). */
  sessionEvents(): RaceEvent[] {
    return this.history;
  }

  clear(): void {
    this.seen.clear();
    this.order = [];
    this.history = [];
  }
}

// ---------- Overtake detection ----------

export interface OvertakeCar {
  id: number;
  position: number;
  lap: number;
  inPit: boolean;
  deslotted: boolean;
  finished: boolean;
  parked?: boolean;
}

/**
 * Places gained on track since the last frame: a car moved up past a car
 * that is still racing (not boxed, not off, not finished). Positions
 * swapped in the pits or by a deslot are not overtakes. `cooldown` holds
 * pair keys "a>b" until a time, so two cars swapping back and forth on the
 * line do not produce a stream of passes.
 */
export function detectOvertakes(
  prev: ReadonlyMap<number, number>,
  cars: OvertakeCar[],
  now: number,
  cooldown: Map<string, number>,
): { carId: number; passedId: number; position: number; lap: number }[] {
  const out: { carId: number; passedId: number; position: number; lap: number }[] = [];
  const outOfPlay = (c: OvertakeCar) => c.inPit || c.deslotted || c.finished || !!c.parked;
  for (const car of cars) {
    const before = prev.get(car.id);
    if (before === undefined || car.position >= before || outOfPlay(car)) continue;
    // Everyone this car is now ahead of, that was ahead of it before.
    for (const other of cars) {
      if (other.id === car.id || outOfPlay(other)) continue;
      const otherBefore = prev.get(other.id);
      if (otherBefore === undefined) continue;
      if (otherBefore < before && other.position > car.position) {
        const pair = `${car.id}>${other.id}`;
        if ((cooldown.get(pair) ?? -Infinity) > now) continue;
        cooldown.set(pair, now + 6);
        cooldown.set(`${other.id}>${car.id}`, now + 3);
        out.push({ carId: car.id, passedId: other.id, position: car.position, lap: car.lap });
      }
    }
  }
  return out;
}

// ---------- Network validation ----------

const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard'];
const SESSIONS: SessionType[] = ['practice', 'qualifying', 'race'];

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function int(v: unknown, fallback = 0): number {
  return Math.trunc(num(v, fallback));
}
function pos(v: unknown): number {
  return Math.max(0, num(v));
}
function text(v: unknown, max = 80): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}
function session(v: unknown): SessionType {
  return SESSIONS.includes(v as SessionType) ? v as SessionType : 'practice';
}
function grade(v: unknown): PitGrade {
  return v === 'miss' || v === 'good' || v === 'perfect' ? v : 'none';
}

function resultLine(raw: unknown): SessionResultLine | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Number.isFinite(Number(r.carId))) return null;
  return {
    carId: int(r.carId),
    position: Math.max(1, int(r.position, 1)),
    ...(Number.isFinite(Number(r.grid)) ? { grid: Math.max(1, int(r.grid)) } : {}),
    finished: r.finished === true,
    laps: Math.max(0, int(r.laps)),
    deslots: Math.max(0, int(r.deslots)),
    penalty: pos(r.penalty),
    bestLap: pos(r.bestLap),
    ...(r.jumpStart === true ? { jumpStart: true } : {}),
    ...(r.robot === true ? { robot: true } : {}),
    ...(DIFFICULTIES.includes(r.ai as Difficulty) ? { ai: r.ai as Difficulty } : {}),
  };
}

/** Rebuild one event from untrusted JSON, or null if it makes no sense. */
export function sanitizeRaceEvent(raw: unknown): RaceEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Number.isFinite(Number(r.id)) || !Number.isFinite(Number(r.t))) return null;
  const head = { id: Math.max(0, int(r.id)), t: pos(r.t) };
  const carId = int(r.carId);
  const hasCar = Number.isFinite(Number(r.carId));
  let body: RaceEventBody | null = null;
  switch (r.type) {
    case 'sessionStart':
      body = {
        type: 'sessionStart', session: session(r.session), circuit: text(r.circuit), totalLaps: Math.max(0, int(r.totalLaps)),
        timed: r.timed === true, weekend: r.weekend === true,
      };
      break;
    case 'lap':
      if (hasCar) body = { type: 'lap', carId, lap: Math.max(0, int(r.lap)), time: pos(r.time), best: r.best === true };
      break;
    case 'finish':
      if (hasCar) {
        body = {
          type: 'finish', carId, position: Math.max(1, int(r.position, 1)),
          grid: Number.isFinite(Number(r.grid)) && r.grid !== null ? Math.max(1, int(r.grid)) : null,
          laps: Math.max(0, int(r.laps)), deslots: Math.max(0, int(r.deslots)), penalty: pos(r.penalty),
          jumpStart: r.jumpStart === true,
        };
      }
      break;
    case 'overtake':
      if (hasCar && Number.isFinite(Number(r.passedId))) {
        body = {
          type: 'overtake', carId, passedId: int(r.passedId), position: Math.max(1, int(r.position, 1)),
          lap: Math.max(0, int(r.lap)), laneSwitch: r.laneSwitch === true,
          ...(Number.isFinite(Number(r.switchId)) ? { switchId: int(r.switchId) } : {}),
        };
      }
      break;
    case 'deslot':
      if (hasCar) body = { type: 'deslot', carId, lap: Math.max(0, int(r.lap)) };
      break;
    case 'contact':
      if (hasCar && Number.isFinite(Number(r.otherId))) {
        body = {
          type: 'contact', carId, otherId: int(r.otherId),
          atFault: Number.isFinite(Number(r.atFault)) && r.atFault !== null ? int(r.atFault) : null,
        };
      }
      break;
    case 'pitStop':
      if (hasCar) body = { type: 'pitStop', carId, duration: pos(r.duration), grade: grade(r.grade), lap: Math.max(0, int(r.lap)) };
      break;
    case 'jumpStart':
      if (hasCar) body = { type: 'jumpStart', carId };
      break;
    case 'reaction':
      if (hasCar) body = { type: 'reaction', carId, time: pos(r.time), jump: r.jump === true };
      break;
    case 'sessionEnd':
      body = {
        type: 'sessionEnd', session: session(r.session), circuit: text(r.circuit), totalLaps: Math.max(0, int(r.totalLaps)),
        timed: r.timed === true, weekend: r.weekend === true,
        results: Array.isArray(r.results)
          ? r.results.slice(0, 64).map(resultLine).filter((x): x is SessionResultLine => !!x) : [],
      };
      break;
    case 'championshipEnd':
      body = {
        type: 'championshipEnd',
        standings: Array.isArray(r.standings)
          ? r.standings.slice(0, 64).map((s) => {
            const x = s && typeof s === 'object' ? s as Record<string, unknown> : null;
            return x && Number.isFinite(Number(x.carId))
              ? { carId: int(x.carId), position: Math.max(1, int(x.position, 1)) } : null;
          }).filter((x): x is { carId: number; position: number } => !!x)
          : [],
      };
      break;
    case 'medal':
      if (hasCar && MEDAL_TIERS.includes(r.medal as MedalTier)) {
        body = { type: 'medal', carId, circuit: text(r.circuit), medal: r.medal as MedalTier };
      }
      break;
    case 'pursuitWin':
      if (hasCar) body = { type: 'pursuitWin', carId };
      break;
    case 'pursuitCatch':
      if (hasCar) body = { type: 'pursuitCatch', carId, caughtId: int(r.caughtId), count: Math.max(0, int(r.count)) };
      break;
    case 'boostOvertake':
      if (hasCar) body = { type: 'boostOvertake', carId, passedId: int(r.passedId) };
      break;
    default:
      body = null;
  }
  return body ? { ...body, ...head } as RaceEvent : null;
}

export function sanitizeRaceEvents(raw: unknown): RaceEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, EVENT_CAP).map(sanitizeRaceEvent).filter((e): e is RaceEvent => !!e);
}
