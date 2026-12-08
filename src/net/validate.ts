import { cleanProfileId } from '../core/Profile';
import { isReactionId } from './Reactions';
import type { WirePicks } from './socialMessages';
import type {
  CarPursuit, CarSetup, CarVisual, GameEvent, MapDefinition, PursuitGap, PursuitState, RaceSnapshot, ResultRow,
  SafetyCarState, SessionState, SessionType, WeekendStage,
} from '../core/types';
import { sanitizeSetup } from '../core/types';
import { sanitizeCosmetics } from '../core/Cosmetics';
import { sanitizeRaceEvents } from '../game/RaceEvents';
import { validateMap } from '../track/MapFormat';
import { SECTOR_COUNT, type SectorColor, type SectorTimes } from '../game/Sectors';
import type { NetMessage } from './P2P';

/**
 * The transport boundary: everything that arrives over the wire is untrusted.
 * A modified or broken client must never be able to put `NaN` into the host's
 * simulation, flip a string where a boolean belongs, or send a byte count the
 * game will act on. Every message is rebuilt field by field (never passed
 * through), numbers must be finite and are clamped, and anything that cannot
 * be understood is dropped.
 */

const MAX_NAME = 40;
const MAX_TEXT = 120;

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function int(value: unknown, fallback = 0): number {
  return Math.trunc(num(value, fallback));
}

function str(value: unknown, fallback = '', max = MAX_NAME): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback;
}

function bool(value: unknown): boolean {
  return value === true;
}

function unit(value: unknown, fallback = 0.5): number {
  return Math.max(0, Math.min(1, num(value, fallback)));
}

function obj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function carSetup(value: unknown): CarSetup {
  return sanitizeSetup(value);
}

function sessionType(value: unknown): SessionType {
  return value === 'practice' || value === 'qualifying' || value === 'race' ? value : 'practice';
}

function sessionPhase(value: unknown): SessionState['phase'] {
  return value === 'countdown' || value === 'running' || value === 'finished' || value === 'idle'
    ? value : 'idle';
}

function weekendStage(value: unknown): WeekendStage | null {
  return value === 'practice' || value === 'qualifying' || value === 'grid'
    || value === 'race' || value === 'done' ? value : null;
}

function eventKind(value: unknown): GameEvent['kind'] {
  return value === 'warn' || value === 'penalty' || value === 'good' ? value : 'info';
}

// ---------- Pursuit race ----------

/** Cars in a room never exceed this; arrays longer than it are cut. */
const MAX_PURSUIT_CARS = 64;

function idList(value: unknown): number[] {
  return Array.isArray(value) ? value.slice(0, MAX_PURSUIT_CARS).map((v) => int(v)) : [];
}

function sanitizePursuitState(raw: unknown): PursuitState | undefined {
  const r = obj(raw);
  if (!r) return undefined;
  const order = [...new Set(idList(r.order))];
  if (!order.length) return undefined;
  const start = Array.isArray(r.start) ? r.start.slice(0, order.length).map((v) => num(v)) : [];
  while (start.length < order.length) start.push(0);
  const setback = Array.isArray(r.setback) ? r.setback.slice(0, order.length).map((v) => Math.max(0, num(v))) : [];
  while (setback.length < order.length) setback.push(0);
  const out = Array.isArray(r.out)
    ? r.out.slice(0, order.length).map((item) => {
      const x = obj(item);
      return x && order.includes(int(x.id))
        ? { id: int(x.id), by: Math.max(-1, int(x.by, -1)), lap: Math.max(0, int(x.lap)), at: Math.max(0, num(x.at)) }
        : null;
    }).filter((x): x is NonNullable<typeof x> => !!x)
    : [];
  return {
    order,
    start,
    setback,
    spacing: Math.max(0, num(r.spacing)),
    lapLimit: Math.max(1, int(r.lapLimit, 1)),
    lap: Math.max(1, int(r.lap, 1)),
    out,
    ...(Number.isFinite(Number(r.winner)) && order.includes(int(r.winner)) ? { winner: int(r.winner) } : {}),
    ...(r.timeout === true ? { timeout: true } : {}),
  };
}

function sanitizeCarPursuit(raw: unknown): CarPursuit | undefined {
  const r = obj(raw);
  if (!r) return undefined;
  return {
    target: Math.max(-1, int(r.target, -1)),
    chaser: Math.max(-1, int(r.chaser, -1)),
    ...(Number.isFinite(Number(r.out)) ? { out: Math.max(1, int(r.out, 1)) } : {}),
  };
}

function sanitizePursuitGap(raw: unknown): PursuitGap | undefined {
  const r = obj(raw);
  if (!r) return undefined;
  return { gap: Math.max(0, num(r.gap)), time: Math.max(0, num(r.time)), gained: num(r.gained) };
}

function sanitizeResultPursuit(raw: unknown): ResultRow['pursuit'] {
  const r = obj(raw);
  if (!r) return undefined;
  return {
    ...(Number.isFinite(Number(r.out)) ? { out: Math.max(1, int(r.out, 1)) } : {}),
    ...(Number.isFinite(Number(r.by)) ? { by: int(r.by) } : {}),
    ...(typeof r.byName === 'string' ? { byName: str(r.byName) } : {}),
    ...(Number.isFinite(Number(r.lap)) ? { lap: Math.max(0, int(r.lap)) } : {}),
    ...(Number.isFinite(Number(r.gained)) ? { gained: num(r.gained) } : {}),
    ...(r.timeout === true ? { timeout: true } : {}),
  };
}

function sanitizeResult(raw: unknown): ResultRow | null {
  const r = obj(raw);
  if (!r) return null;
  return {
    carId: int(r.carId),
    name: str(r.name),
    colorIndex: int(r.colorIndex),
    position: int(r.position, 1),
    bestLap: Math.max(0, num(r.bestLap)),
    totalTime: Math.max(0, num(r.totalTime)),
    penaltyTime: Math.max(0, num(r.penaltyTime)),
    finishTime: Math.max(0, num(r.finishTime)),
    finished: bool(r.finished),
    laps: Math.max(0, int(r.laps)),
    lapTimes: Array.isArray(r.lapTimes) ? r.lapTimes.map((t) => Math.max(0, num(t))) : [],
    ...(Number.isFinite(Number(r.grid)) ? { grid: Math.max(1, int(r.grid)) } : {}),
    ...(Array.isArray(r.lapPositions) ? { lapPositions: r.lapPositions.map((p) => int(p)) } : {}),
    ...(Array.isArray(r.pitStops) ? { pitStops: r.pitStops.map((p) => Math.max(0, num(p))) } : {}),
    ...(Number.isFinite(Number(r.topSpeed)) ? { topSpeed: Math.max(0, num(r.topSpeed)) } : {}),
    ...(Number.isFinite(Number(r.deslots)) ? { deslots: Math.max(0, int(r.deslots)) } : {}),
    ...(obj(r.pursuit) ? { pursuit: sanitizeResultPursuit(r.pursuit) } : {}),
  };
}

/** Up to three finite, non-negative split times. */
function splitList(value: unknown): number[] {
  return Array.isArray(value) ? value.slice(0, SECTOR_COUNT).map((t) => Math.max(0, Math.min(3600, num(t)))) : [];
}

function splitColors(value: unknown): SectorColor[] {
  return Array.isArray(value)
    ? value.slice(0, SECTOR_COUNT).map((c) => (c === 2 ? 2 : c === 1 ? 1 : 0) as SectorColor)
    : [];
}

function sanitizeSectors(raw: unknown): SectorTimes | undefined {
  const r = obj(raw);
  if (!r) return undefined;
  return {
    cur: splitList(r.cur),
    curC: splitColors(r.curC),
    last: splitList(r.last),
    lastC: splitColors(r.lastC),
    best: splitList(r.best),
    n: Math.max(0, int(r.n)),
  };
}

function sanitizeSession(raw: unknown): SessionState | null {
  const r = obj(raw);
  if (!r) return null;
  const reactions = Array.isArray(r.reactions)
    ? r.reactions.map((item) => {
      const x = obj(item);
      return x ? {
        carId: int(x.carId), time: Math.max(0, num(x.time)), ...(x.jump === true ? { jump: true } : {}),
      } : null;
    }).filter((x): x is NonNullable<typeof x> => !!x)
    : undefined;
  return {
    type: sessionType(r.type),
    phase: sessionPhase(r.phase),
    countdown: Math.max(0, num(r.countdown)),
    clock: Math.max(0, num(r.clock)),
    timeLimit: Math.max(0, num(r.timeLimit)),
    totalLaps: Math.max(0, int(r.totalLaps)),
    results: Array.isArray(r.results)
      ? r.results.map(sanitizeResult).filter((row): row is ResultRow => !!row)
      : [],
    startTime: Math.max(0, num(r.startTime)),
    startLights: Math.max(0, Math.min(5, int(r.startLights))),
    ...(Number.isFinite(Number(r.consumption)) ? { consumption: Math.max(0, num(r.consumption)) } : {}),
    ...(reactions ? { reactions } : {}),
    ...(r.joker === true ? { joker: true } : {}),
    ...(r.pushToPass === 'boost' || r.pushToPass === 'drs' ? { pushToPass: r.pushToPass } : {}),
    ...(Number.isFinite(Number(r.boostBudget)) ? { boostBudget: Math.max(0, Math.min(600, num(r.boostBudget))) } : {}),
    ...(Array.isArray(r.bestSectors) ? { bestSectors: splitList(r.bestSectors) } : {}),
    ...pursuitSession(r),
  };
}

function pursuitSession(r: Record<string, unknown>): Pick<SessionState, 'pursuit' | 'pursuitDist'> {
  const pursuit = sanitizePursuitState(r.pursuit);
  if (!pursuit) return {};
  const dist = Array.isArray(r.pursuitDist)
    ? r.pursuitDist.slice(0, pursuit.order.length).map((v) => num(v))
    : undefined;
  return { pursuit, ...(dist ? { pursuitDist: dist } : {}) };
}

function sanitizeCar(raw: unknown): CarVisual | null {
  const r = obj(raw);
  if (!r) return null;
  const world = obj(r.world);
  if (!world || !Number.isFinite(Number(r.id))) return null;
  const laps = Array.isArray(r.laps) ? r.laps.map((t) => Math.max(0, num(t))) : [];
  return {
    id: int(r.id),
    name: str(r.name),
    colorIndex: int(r.colorIndex),
    ...(Number.isFinite(Number(r.design)) ? { design: int(r.design) } : {}),
    ...(obj(r.cosmetics) ? { cosmetics: sanitizeCosmetics(r.cosmetics) } : {}),
    horn: bool(r.horn),
    ...(Number.isFinite(Number(r.ping)) ? { ping: Math.max(0, num(r.ping)) } : {}),
    ...(r.setup && typeof r.setup === 'object' ? { setup: carSetup(r.setup) } : {}),
    ...(r.ghost === true ? { ghost: true } : {}),
    ...(r.human === true ? { human: true } : {}),
    s: num(r.s),
    lateral: num(r.lateral),
    speed: Math.max(0, num(r.speed)),
    inPit: bool(r.inPit),
    deslotted: bool(r.deslotted),
    world: { x: num(world.x), z: num(world.z) },
    worldY: num(r.worldY),
    falling: bool(r.falling),
    worldAngle: num(r.worldAngle),
    ...(Number.isFinite(Number(r.roll)) ? { roll: num(r.roll) } : {}),
    ...(Number.isFinite(Number(r.pitch)) ? { pitch: num(r.pitch) } : {}),
    gripLoad: Math.max(0, num(r.gripLoad)),
    lane: int(r.lane),
    ...(Number.isFinite(Number(r.targetLane)) ? { targetLane: int(r.targetLane) } : {}),
    ...(Number.isFinite(Number(r.laneT)) ? { laneT: unit(r.laneT) } : {}),
    ...(Number.isFinite(Number(r.laneCooldown)) ? { laneCooldown: Math.max(0, num(r.laneCooldown)) } : {}),
    ...(Number.isFinite(Number(r.laneWish)) ? { laneWish: Math.max(0, num(r.laneWish)) } : {}),
    ...(typeof r.laneLatch === 'boolean' ? { laneLatch: r.laneLatch } : {}),
    ...(typeof r.serviced === 'boolean' ? { serviced: r.serviced } : {}),
    lap: int(r.lap),
    position: Math.max(1, int(r.position, 1)),
    bestLap: Math.max(0, num(r.bestLap)),
    lastLap: Math.max(0, num(r.lastLap)),
    laps,
    penalties: Math.max(0, num(r.penalties)),
    wear: unit(r.wear),
    slide: unit(r.slide),
    finished: bool(r.finished),
    fuel: unit(r.fuel, 1),
    pitRequest: bool(r.pitRequest),
    pitTimer: Math.max(0, num(r.pitTimer)),
    ...(r.jokerDone === true ? { jokerDone: true } : {}),
    yawOffset: num(r.yawOffset),
    jumpStart: bool(r.jumpStart),
    ...(r.parked === true ? { parked: true } : {}),
    ...(Number.isFinite(Number(r.draft)) ? { draft: unit(r.draft) } : {}),
    ...(Number.isFinite(Number(r.tandem)) ? { tandem: unit(r.tandem) } : {}),
    ...(Number.isFinite(Number(r.ack)) ? { ack: Math.max(0, int(r.ack)) } : {}),
    ...(Number.isFinite(Number(r.scLimit)) ? {
      scLimit: Math.max(0, Math.min(100, num(r.scLimit))),
      scRole: r.scRole === 'train' || r.scRole === 'wave' || r.scRole === 'restart' ? r.scRole : 'delta' as const,
      scPlace: Math.max(0, int(r.scPlace)),
    } : {}),
    ...(Number.isFinite(Number(r.tyreTemp)) ? { tyreTemp: unit(r.tyreTemp, 1) } : {}),
    ...(Number.isFinite(Number(r.boostLeft)) ? { boostLeft: Math.max(0, Math.min(600, num(r.boostLeft))) } : {}),
    ...(typeof r.drsArmed === 'boolean' ? { drsArmed: r.drsArmed } : {}),
    ...(r.push === 'boost' || r.push === 'drs' ? { push: r.push } : {}),
    ...(obj(r.sectors) ? { sectors: sanitizeSectors(r.sectors) } : {}),
    ...(obj(r.pursuit) ? { pursuit: sanitizeCarPursuit(r.pursuit) } : {}),
    ...(obj(r.pursuitGap) ? { pursuitGap: sanitizePursuitGap(r.pursuitGap) } : {}),
  };
}

function sanitizeSafety(raw: unknown): SafetyCarState | null {
  const r = obj(raw);
  if (!r) return null;
  const phase = r.phase === 'deploying' || r.phase === 'pacing' || r.phase === 'returning'
    ? r.phase : 'parked';
  return {
    active: bool(r.active),
    s: num(r.s),
    speed: Math.max(0, num(r.speed)),
    duration: Math.max(0, num(r.duration)),
    remaining: Math.max(0, num(r.remaining)),
    reason: str(r.reason, '', MAX_TEXT),
    spotS: num(r.spotS),
    deploying: bool(r.deploying),
    lateral: num(r.lateral),
    phase,
    enabled: bool(r.enabled),
    ...(r.hold === true ? { hold: true } : {}),
    ...(r.restart === true ? { restart: true } : {}),
  };
}

function sanitizeEvents(raw: unknown): GameEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 24).map((item) => {
    const e = obj(item);
    if (!e) return null;
    return {
      id: int(e.id), text: str(e.text, '', MAX_TEXT * 2), kind: eventKind(e.kind),
      time: Math.max(0, num(e.time)),
    };
  }).filter((e): e is GameEvent => !!e);
}

function sanitizeSnapshot(raw: unknown): RaceSnapshot | null {
  const r = obj(raw);
  if (!r || !Array.isArray(r.cars) || !Array.isArray(r.grid)) return null;
  const cars = r.cars.map(sanitizeCar).filter((c): c is CarVisual => !!c);
  const session = sanitizeSession(r.session);
  const safety = sanitizeSafety(r.safety);
  const weekend = obj(r.weekend);
  if (!session || !safety || !weekend) return null;
  return {
    t: num(r.t),
    cars,
    session,
    safety,
    events: sanitizeEvents(r.events),
    grid: r.grid.map((id) => int(id)),
    mapId: str(r.mapId, '', MAX_TEXT),
    ...(Array.isArray(r.raceEvents) ? { raceEvents: sanitizeRaceEvents(r.raceEvents) } : {}),
    weekend: {
      active: bool(weekend.active),
      stage: weekendStage(weekend.stage),
      readyCarIds: Array.isArray(weekend.readyCarIds) ? weekend.readyCarIds.map((id) => int(id)) : [],
      humanCarIds: Array.isArray(weekend.humanCarIds) ? weekend.humanCarIds.map((id) => int(id)) : [],
      autoIn: Number.isFinite(Number(weekend.autoIn)) ? Math.max(0, num(weekend.autoIn)) : null,
    },
  };
}

function sanitizeMap(raw: unknown): MapDefinition | null {
  const result = validateMap(raw);
  return result.ok && result.map ? result.map : null;
}

/** Social lists (picks, leaderboards, candidates) never run longer than this. */
const MAX_LIST = 32;

/** A car id from the wire: a finite, non-negative integer, or undefined. */
function carId(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(9999, Math.trunc(n))) : undefined;
}

/** The prediction categories that carry a valid car id. */
function wirePicks(r: Record<string, unknown> | null): WirePicks {
  const out: WirePicks = {};
  if (!r) return out;
  for (const key of ['winner', 'deslot', 'fastest'] as const) {
    const id = carId(r[key]);
    if (id !== undefined) out[key] = id;
  }
  return out;
}

function list<T>(value: unknown, map: (item: Record<string, unknown>) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_LIST).map((item) => {
    const o = obj(item);
    return o ? map(o) : null;
  }).filter((x): x is T => x !== null);
}

/**
 * Rebuild a message from untrusted JSON, or return null when it cannot be
 * understood. Optional fields are only kept when they are valid.
 */
export function validateNetMessage(raw: unknown): NetMessage | null {
  const r = obj(raw);
  if (!r || typeof r.type !== 'string') return null;

  switch (r.type) {
    case 'hello': {
      if (typeof r.name !== 'string') return null;
      return {
        type: 'hello',
        name: str(r.name),
        ...(Number.isFinite(Number(r.colorIndex)) ? { colorIndex: int(r.colorIndex) } : {}),
        ...(Number.isFinite(Number(r.design)) ? { design: int(r.design) } : {}),
        ...(r.setup && typeof r.setup === 'object' ? { setup: carSetup(r.setup) } : {}),
        ...(obj(r.cosmetics) ? { cosmetics: sanitizeCosmetics(r.cosmetics) } : {}),
        ...(typeof r.token === 'string' ? { token: str(r.token, '', 80) } : {}),
        ...(cleanProfileId(r.pid) ? { pid: cleanProfileId(r.pid) } : {}),
        ...(r.spectator === true ? { spectator: true } : {}),
        ...(Number.isFinite(Number(r.resume)) ? { resume: Math.max(0, int(r.resume)) } : {}),
        ...(typeof r.pin === 'string' ? { pin: str(r.pin, '', 12) } : {}),
        ...(Number.isFinite(Number(r.claim)) ? { claim: int(r.claim) } : {}),
      };
    }
    case 'reject':
      return { type: 'reject', reason: str(r.reason, 'The host refused the connection', MAX_TEXT) };
    case 'notice':
      if (typeof r.text !== 'string') return null;
      return {
        type: 'notice', text: str(r.text, '', MAX_TEXT),
        kind: r.kind === 'warn' || r.kind === 'good' ? r.kind : 'info',
      };
    case 'missed':
      return {
        type: 'missed',
        events: Array.isArray(r.events)
          ? r.events.slice(0, 30).map((item) => {
            const e = obj(item);
            return e && typeof e.text === 'string'
              ? { text: str(e.text, '', MAX_TEXT * 2), kind: eventKind(e.kind) } : null;
          }).filter((e): e is { text: string; kind: GameEvent['kind'] } => !!e)
          : [],
      };
    case 'profile':
      if (typeof r.name !== 'string') return null;
      return {
        type: 'profile',
        name: str(r.name),
        colorIndex: int(r.colorIndex),
        design: int(r.design),
        ...(r.setup && typeof r.setup === 'object' ? { setup: carSetup(r.setup) } : {}),
        ...(obj(r.cosmetics) ? { cosmetics: sanitizeCosmetics(r.cosmetics) } : {}),
      };
    case 'welcome':
      if (!Number.isFinite(Number(r.carId))) return null;
      return {
        type: 'welcome',
        carId: int(r.carId),
        hostName: str(r.hostName, '', MAX_TEXT),
        ...(r.spectator === true ? { spectator: true } : {}),
        ...(r.rejoined === true ? { rejoined: true } : {}),
        ...(r.party === true ? { party: true } : {}),
      };
    case 'setup':
      return {
        type: 'setup',
        setup: carSetup(r.setup),
        ...(r.shared === false ? { shared: false } : {}),
      };
    case 'lobby-ready':
      return { type: 'lobby-ready', ready: bool(r.ready) };
    case 'lobby':
      return {
        type: 'lobby',
        ready: Array.isArray(r.ready)
          ? r.ready.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).map((n) => Math.trunc(n))
          : [],
        ...(r.nudge === true ? { nudge: true } : {}),
      };
    case 'ping':
      if (!Number.isFinite(Number(r.t))) return null;
      return { type: 'ping', t: num(r.t) };
    case 'pong':
      if (!Number.isFinite(Number(r.t))) return null;
      return { type: 'pong', t: num(r.t) };
    case 'rematch':
      return { type: 'rematch', want: bool(r.want) };
    case 'map': {
      const map = sanitizeMap(r.map);
      return map ? {
        type: 'map', map, ...(typeof r.checksum === 'string' ? { checksum: str(r.checksum, '', 16) } : {}),
      } : null;
    }
    case 'input': {
      if (!Number.isFinite(Number(r.seq))) return null;
      const qte = Array.isArray(r.qte) && r.qte.length >= 2
        && Number.isFinite(Number(r.qte[0])) && Number.isFinite(Number(r.qte[1]))
        ? [Math.max(0, int(r.qte[0])), Math.max(0, Math.min(3, int(r.qte[1])))] as [number, number]
        : undefined;
      const press = Array.isArray(r.press) && r.press.length >= 2
        && Number.isFinite(Number(r.press[0])) && Number.isFinite(Number(r.press[1]))
        ? [Math.max(0, int(r.press[0])), Math.max(0, Math.min(600_000, num(r.press[1])))] as [number, number]
        : undefined;
      return {
        type: 'input',
        seq: Math.max(0, int(r.seq)),
        throttle: unit(r.throttle, 0),
        laneChangeHeld: bool(r.laneChangeHeld),
        horn: bool(r.horn),
        ...(r.boost === true ? { boost: true } : {}),
        ...(qte ? { qte } : {}),
        ...(press ? { press } : {}),
      };
    }
    case 'ready':
      return { type: 'ready', ready: bool(r.ready) };
    case 'state': {
      const snapshot = sanitizeSnapshot(r.snapshot);
      return snapshot ? {
        type: 'state', snapshot, ...(Number.isFinite(Number(r.n)) ? { n: Math.max(0, int(r.n)) } : {}),
      } : null;
    }
    // ----- Social: predictions, reactions, Driver of the Day -----
    case 'predict': {
      const picks = wirePicks(r);
      return Object.keys(picks).length ? { type: 'predict', ...picks } : null;
    }
    case 'predict-state': {
      const last = obj(r.last);
      return {
        type: 'predict-state',
        open: bool(r.open),
        round: Math.max(1, Math.min(1e6, int(r.round, 1))),
        picks: list(r.picks, (p) => (typeof p.name === 'string' ? { name: str(p.name), ...wirePicks(p) } : null)),
        board: list(r.board, (b) => (typeof b.name === 'string' ? {
          name: str(b.name),
          points: Math.max(0, Math.min(1e6, int(b.points))),
          races: Math.max(0, Math.min(1e6, int(b.races))),
        } : null)),
        ...(obj(r.mine) ? { mine: wirePicks(obj(r.mine)) } : {}),
        ...(last ? {
          last: {
            winner: str(last.winner), deslot: str(last.deslot), fastest: str(last.fastest),
            scores: list(last.scores, (x) => (typeof x.name === 'string'
              ? { name: str(x.name), points: Math.max(0, Math.min(1e6, int(x.points))) } : null)),
          },
        } : {}),
      };
    }
    case 'react':
      return isReactionId(r.id) ? { type: 'react', id: r.id } : null;
    case 'reaction':
      if (!isReactionId(r.id) || typeof r.name !== 'string') return null;
      return {
        type: 'reaction', id: r.id, name: str(r.name),
        ...(Number.isFinite(Number(r.colorIndex)) ? { colorIndex: Math.max(0, Math.min(63, int(r.colorIndex))) } : {}),
      };
    case 'dotd-vote': {
      const id = carId(r.carId);
      return id === undefined ? null : { type: 'dotd-vote', carId: id };
    }
    case 'dotd': {
      const mine = carId(r.mine);
      const winner = carId(r.winner);
      return {
        type: 'dotd',
        open: bool(r.open),
        endsIn: Math.max(0, Math.min(60, num(r.endsIn))),
        candidates: list(r.candidates, (c) => {
          const id = carId(c.carId);
          return id === undefined || typeof c.name !== 'string' ? null
            : { carId: id, name: str(c.name), colorIndex: Math.max(0, Math.min(63, int(c.colorIndex))) };
        }),
        ...(mine !== undefined ? { mine } : {}),
        ...(winner !== undefined ? { winner } : {}),
        ...(Array.isArray(r.tally) ? {
          tally: list(r.tally, (t) => {
            const id = carId(t.carId);
            return id === undefined ? null : { carId: id, votes: Math.max(0, Math.min(1e4, int(t.votes))) };
          }),
        } : {}),
      };
    }
    case 'drivers':
      return {
        type: 'drivers',
        list: list(r.list, (d) => {
          const id = carId(d.carId);
          const pid = cleanProfileId(d.pid);
          return id === undefined || !pid ? null : { carId: id, pid, name: str(d.name) };
        }),
      };
    default:
      return null;
  }
}
