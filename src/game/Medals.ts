import { DEFAULT_SETUP, type CarInput, type MapDefinition } from '../core/types';
import { PHYSICS } from '../physics/CarPhysics';
import { TrackModel } from '../track/TrackModel';
import { AI_PROFILES, AIDriver } from './AIDriver';
import { GHOST_STEP, GhostRecorder, type GhostLap } from './Ghost';
import { RaceManager } from './RaceManager';
import { PINNED_MEDALS } from './medalTable';

/**
 * Lap-time medals for every circuit, built-in or custom.
 *
 * Each circuit's targets come from one reference lap: the Hard AI driving
 * its profile exactly as written (no talent spread, no mistakes, no form
 * swings), on the neutral setup, with no fuel burn or tyre wear, simulated
 * headlessly. The flying lap it sets is the hidden *author* time; gold,
 * silver and bronze are that lap plus a growing margin (MEDAL_GAPS).
 *
 * The built-in circuits ship their values in medalTable.ts (regenerate with
 * `npx vite-node scripts/medal-table.ts`, a test fails when physics moves
 * them). Every other circuit is simulated on demand and cached in local
 * storage under a key made of the layout hash and the physics fingerprint,
 * so editing a track or retuning the cars recomputes it by itself.
 */

/** Medals from the easiest to the hardest. */
export type Medal = 'bronze' | 'silver' | 'gold' | 'author';
export const MEDALS: readonly Medal[] = ['bronze', 'silver', 'gold', 'author'];

export const MEDAL_LABEL: Record<Medal, string> = {
  bronze: 'Bronze', silver: 'Silver', gold: 'Gold', author: 'Author',
};

/** Bump to throw every cached reference lap away (a change to how the
 * reference is driven or measured that the physics fingerprint misses). */
export const MEDAL_VERSION = 1;

/**
 * Medal target = reference lap × gap. Why these numbers (measured with
 * scripts/medal-calibrate.ts over the built-in circuits, where the Medium
 * AI's flying lap averages ×1.11 of the reference and the Easy AI's ×1.23):
 * - author ×1.00: the Hard AI plans corners at 1.32× the available grip
 *   with an 80 ms reaction, close to the deslot edge — matching it takes a
 *   near-perfect lap, so it stays hidden until gold.
 * - gold ×1.04: most lift points right, a corner or two a few metres early.
 * - silver ×1.10: Medium-AI pace, a tidy lap with safe lift points.
 * - bronze ×1.20: between Easy and Medium AI — any clean lap without a
 *   deslot gets there once the circuit is learnt (a deslot costs the
 *   marshal's fixed delay and rules every medal out on that lap).
 */
export const MEDAL_GAPS: Record<Medal, number> = {
  author: 1,
  gold: 1.04,
  silver: 1.1,
  bronze: 1.2,
};

export interface MedalTimes {
  bronze: number;
  silver: number;
  gold: number;
  author: number;
}

/** A reference lap: its time and (when the lap was clean) the ghost frames
 * it drove, for the next-medal ghost and the lift-off coach. */
export interface ReferenceLap {
  lapTime: number;
  frames: number[] | null;
}

const ceilTo = (v: number, step: number) => Math.ceil(v / step - 1e-9) * step;

/** Medal targets from a reference lap time. Author keeps hundredths; the
 * other targets are rounded up to tenths (never harder than the gap). */
export function medalTimesFromReference(reference: number): MedalTimes {
  return {
    author: round3(ceilTo(reference, 0.01)),
    gold: round3(ceilTo(reference * MEDAL_GAPS.gold, 0.1)),
    silver: round3(ceilTo(reference * MEDAL_GAPS.silver, 0.1)),
    bronze: round3(ceilTo(reference * MEDAL_GAPS.bronze, 0.1)),
  };
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/** Rank of a medal: 0 none, 1 bronze … 4 author. */
export function medalRank(medal: Medal | null | undefined): number {
  return medal ? MEDALS.indexOf(medal) + 1 : 0;
}

/** The best medal a lap time earns, or null. */
export function medalForLap(lapTime: number, times: MedalTimes): Medal | null {
  if (!(lapTime > 0)) return null;
  for (let i = MEDALS.length - 1; i >= 0; i--) {
    if (lapTime <= times[MEDALS[i]] + 1e-9) return MEDALS[i];
  }
  return null;
}

/** The medal to chase after `current` (author after gold), or null when
 * every medal is won. */
export function nextMedal(current: Medal | null): Medal | null {
  const rank = medalRank(current);
  return rank >= MEDALS.length ? null : MEDALS[rank];
}

/** The author time stays hidden until gold is won. */
export function authorRevealed(best: Medal | null): boolean {
  return medalRank(best) >= medalRank('gold');
}

// ---------- Identity: layout hash and physics fingerprint ----------

/** JSON with sorted keys, so two copies of one layout hash the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).filter((k) => obj[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Map fields that never change how the car drives. */
const COSMETIC = new Set(['format', 'version', 'id', 'name', 'author', 'description', 'theme']);

/** Hash of everything about a layout that can change a lap time: points,
 * width, lanes, pit, banking, elevations, crossings… — not its name,
 * author, description or theme. */
export function mapLayoutHash(map: MapDefinition): string {
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(map)) if (!COSMETIC.has(k)) rest[k] = v;
  return fnv(canonical(rest));
}

/** Fingerprint of the car physics and the reference driver: a retune of
 * either changes it, which retires every cached custom-track reference. */
export function physicsFingerprint(): string {
  return fnv(canonical({ PHYSICS, hard: AI_PROFILES.hard, setup: DEFAULT_SETUP, v: MEDAL_VERSION }));
}

/** Local-storage key of a layout's reference lap under the current physics. */
export function referenceKey(map: MapDefinition): string {
  return `slotcar.medal-ref.${mapLayoutHash(map)}.${physicsFingerprint()}`;
}

// ---------- Headless reference lap ----------

/** Simulation step of the reference lap (seconds). */
export const REFERENCE_DT = 1 / 60;
/** Laps the reference car drives: the first is a standing start, the
 * best of the flying laps after it is the reference. */
const REFERENCE_LAPS = 3;
/** Give up after this much simulated time (a car that cannot lap). */
const REFERENCE_MAX_TIME = 900;

/** Small seeded PRNG (mulberry32): the reference never depends on luck. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The reference lap as a resumable simulation, so the browser can spread it
 * over several frames (see computeReferenceLapAsync). Math.random is swapped
 * for a seeded generator only while a chunk runs.
 */
export class ReferenceLapSim {
  private track: TrackModel;
  private race: RaceManager;
  private driver: AIDriver;
  private recorder = new GhostRecorder();
  private rng = mulberry32(0x5107ca5);
  private best: ReferenceLap | null = null;
  private elapsed = 0;
  private done = false;

  constructor(map: MapDefinition) {
    this.track = new TrackModel(map);
    this.race = new RaceManager(this.track);
    this.race.timeTrial = true;
    this.driver = this.seeded(() => {
      this.race.addCar(0, 'Reference', 2, true, 0, { ...DEFAULT_SETUP });
      this.race.startSession('practice');
      return new AIDriver(0, 'hard', { neutral: true });
    });
  }

  private seeded<T>(fn: () => T): T {
    const original = Math.random;
    Math.random = this.rng;
    try {
      return fn();
    } finally {
      Math.random = original;
    }
  }

  get finished(): boolean {
    return this.done;
  }

  /** Run up to `steps` simulation steps; true once the reference is known. */
  step(steps = Infinity): boolean {
    if (this.done) return true;
    this.seeded(() => {
      const car = this.race.cars[0];
      const inputs = new Map<number, CarInput>();
      for (let i = 0; i < steps && !this.done; i++) {
        inputs.set(0, this.driver.update(car, this.track, this.race.cars, REFERENCE_DT, this.race.session));
        this.race.update(REFERENCE_DT, inputs);
        this.elapsed += REFERENCE_DT;
        const lap = this.recorder.update(this.race.session.clock, car, this.track);
        // Lap 1 starts from the grid; only flying laps (2+) count.
        if (lap && car.laps.length >= 2) {
          if (!this.best || lap.lapTime < this.best.lapTime) this.best = { lapTime: lap.lapTime, frames: lap.frames };
        }
        if (car.laps.length >= REFERENCE_LAPS || this.elapsed > REFERENCE_MAX_TIME) this.done = true;
      }
      if (this.done && !this.best) {
        // Every flying lap had a deslot: still give the circuit targets.
        const flying = car.laps.slice(1);
        if (flying.length) this.best = { lapTime: Math.min(...flying), frames: null };
      }
    });
    return this.done;
  }

  result(): ReferenceLap | null {
    return this.done ? this.best : null;
  }
}

/** Drive the reference lap in one go (scripts, tests). */
export function computeReferenceLap(map: MapDefinition): ReferenceLap | null {
  const sim = new ReferenceLapSim(map);
  sim.step();
  return sim.result();
}

/** Drive the reference lap in chunks, yielding to the browser between them. */
export async function computeReferenceLapAsync(map: MapDefinition, chunk = 1200): Promise<ReferenceLap | null> {
  const sim = new ReferenceLapSim(map);
  while (!sim.step(chunk)) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return sim.result();
}

// ---------- Storage ----------

/** Minimal storage surface (localStorage in the browser, a stub in tests). */
export interface MedalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function safeStorage(): MedalStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readJson(storage: MedalStorage | null, key: string): unknown {
  if (!storage) return null;
  try {
    const text = storage.getItem(key);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function writeJson(storage: MedalStorage | null, key: string, value: unknown): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch { /* storage full or blocked: recomputed next time */ }
}

function sanitizeReference(raw: unknown): ReferenceLap | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<ReferenceLap>;
  if (typeof r.lapTime !== 'number' || !(r.lapTime > 0) || !Number.isFinite(r.lapTime)) return null;
  const frames = Array.isArray(r.frames) && r.frames.length >= 4 && r.frames.length % 2 === 0
    && r.frames.every((v) => typeof v === 'number' && Number.isFinite(v)) ? r.frames : null;
  return { lapTime: r.lapTime, frames };
}

const memory = new Map<string, ReferenceLap>();

/** The cached reference lap of a layout, from memory or storage. */
export function loadReference(map: MapDefinition, storage: MedalStorage | null = safeStorage()): ReferenceLap | null {
  const key = referenceKey(map);
  const hit = memory.get(key);
  if (hit) return hit;
  const stored = sanitizeReference(readJson(storage, key));
  if (stored) memory.set(key, stored);
  return stored;
}

export function saveReference(map: MapDefinition, ref: ReferenceLap, storage: MedalStorage | null = safeStorage()): void {
  const key = referenceKey(map);
  memory.set(key, ref);
  pruneReferences(storage);
  writeJson(storage, key, ref);
}

/** Drop cached references made under another physics fingerprint: they can
 * never be read again. Only storages that can list their keys are pruned. */
function pruneReferences(storage: MedalStorage | null): void {
  const list = storage as (MedalStorage & { length?: number; key?(i: number): string | null }) | null;
  if (!list || typeof list.key !== 'function' || typeof list.length !== 'number' || !list.removeItem) return;
  const current = `.${physicsFingerprint()}`;
  const stale: string[] = [];
  try {
    for (let i = 0; i < list.length; i++) {
      const k = list.key(i);
      if (k && k.startsWith('slotcar.medal-ref.') && !k.endsWith(current)) stale.push(k);
    }
    for (const k of stale) list.removeItem(k);
  } catch { /* storage blocked: nothing to tidy */ }
}

/** Forget the in-memory cache (tests). */
export function clearReferenceMemory(): void {
  memory.clear();
}

/** The pinned reference time of a built-in circuit, when its layout is the
 * one the table was generated from. */
export function pinnedReference(map: MapDefinition): number | null {
  const row = PINNED_MEDALS[map.id];
  return row && row.hash === mapLayoutHash(map) ? row.reference : null;
}

/** Medal targets of a circuit if they are known without simulating: the
 * pinned table for built-ins, else the cached reference. */
export function knownMedalTimes(map: MapDefinition, storage: MedalStorage | null = safeStorage()): MedalTimes | null {
  const pinned = pinnedReference(map);
  if (pinned !== null) return medalTimesFromReference(pinned);
  const ref = loadReference(map, storage);
  return ref ? medalTimesFromReference(ref.lapTime) : null;
}

const pending = new Map<string, Promise<ReferenceLap | null>>();

/**
 * The reference lap of a circuit, simulated (in chunks) the first time it
 * is needed and cached after that. Built-ins also simulate here when the
 * ghost frames are wanted; their medal times stay the pinned ones.
 */
export function ensureReference(map: MapDefinition, storage: MedalStorage | null = safeStorage()): Promise<ReferenceLap | null> {
  const cached = loadReference(map, storage);
  if (cached) return Promise.resolve(cached);
  const key = referenceKey(map);
  let job = pending.get(key);
  if (!job) {
    job = computeReferenceLapAsync(map).then((ref) => {
      pending.delete(key);
      if (ref) saveReference(map, ref, storage);
      return ref;
    }, () => {
      pending.delete(key);
      return null;
    });
    pending.set(key, job);
  }
  return job;
}

/** Medal targets of a circuit, simulating its reference lap if needed. */
export async function medalTimesFor(map: MapDefinition, storage: MedalStorage | null = safeStorage()): Promise<MedalTimes | null> {
  const known = knownMedalTimes(map, storage);
  if (known) return known;
  const ref = await ensureReference(map, storage);
  return ref ? medalTimesFromReference(ref.lapTime) : null;
}

// ---------- The player's medals ----------

export const BEST_MEDALS_KEY = 'slotcar.medals';

/** The best medal won on one circuit, for the layout it was won on. */
export interface MedalRecord {
  medal: Medal;
  lapTime: number;
  /** mapLayoutHash at the time: an edited layout starts over. */
  hash: string;
  date: number;
}

export type MedalBook = Record<string, MedalRecord>;

function isMedal(v: unknown): v is Medal {
  return typeof v === 'string' && (MEDALS as readonly string[]).includes(v);
}

export function loadMedalBook(storage: MedalStorage | null = safeStorage()): MedalBook {
  const raw = readJson(storage, BEST_MEDALS_KEY);
  const out: MedalBook = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [mapId, rec] of Object.entries(raw as Record<string, unknown>)) {
    if (!rec || typeof rec !== 'object') continue;
    const r = rec as Partial<MedalRecord>;
    if (!isMedal(r.medal) || typeof r.hash !== 'string' || typeof r.lapTime !== 'number') continue;
    out[mapId.slice(0, 80)] = { medal: r.medal, lapTime: r.lapTime, hash: r.hash, date: typeof r.date === 'number' ? r.date : 0 };
  }
  return out;
}

/** The best medal held on this circuit's current layout, or null. */
export function bestMedal(map: MapDefinition, book: MedalBook = loadMedalBook()): Medal | null {
  const rec = book[map.id];
  return rec && rec.hash === mapLayoutHash(map) ? rec.medal : null;
}

/**
 * Record a lap: returns the medal it newly earned (better than the one held
 * before), or null. The book in storage is only touched on an upgrade or
 * a faster lap for the same medal.
 */
export function recordMedalLap(
  map: MapDefinition,
  lapTime: number,
  times: MedalTimes,
  storage: MedalStorage | null = safeStorage(),
  now = Date.now(),
): { medal: Medal; previous: Medal | null } | null {
  const medal = medalForLap(lapTime, times);
  if (!medal) return null;
  const book = loadMedalBook(storage);
  const previous = bestMedal(map, book);
  const hash = mapLayoutHash(map);
  const held = book[map.id]?.hash === hash ? book[map.id] : undefined;
  const upgrade = medalRank(medal) > medalRank(previous);
  if (upgrade || (held && medal === held.medal && lapTime < held.lapTime)) {
    book[map.id] = { medal, lapTime, hash, date: now };
    writeJson(storage, BEST_MEDALS_KEY, book);
  }
  return upgrade ? { medal, previous } : null;
}

/** How many circuits carry each medal (only layouts that still match). */
export function medalCounts(maps: MapDefinition[], book: MedalBook = loadMedalBook()): Record<Medal, number> {
  const out: Record<Medal, number> = { bronze: 0, silver: 0, gold: 0, author: 0 };
  for (const map of maps) {
    const medal = bestMedal(map, book);
    if (medal) out[medal]++;
  }
  return out;
}

// ---------- The next-medal ghost ----------

/**
 * A copy of a ghost replayed at a different lap time: every frame is
 * resampled so the car covers the same line, uniformly faster or slower.
 */
export function scaleGhostFrames(frames: number[], fromTime: number, toTime: number): number[] {
  const n = frames.length / 2;
  if (n < 2 || !(fromTime > 0) || !(toTime > 0)) return frames.slice();
  const ratio = fromTime / toTime;
  const count = Math.max(2, Math.round((n - 1) / ratio) + 1);
  const out: number[] = [];
  for (let j = 0; j < count; j++) {
    const f = Math.min(n - 1, j * ratio);
    const i = Math.min(n - 2, Math.floor(f));
    const u = f - i;
    out.push(
      Math.round((frames[i * 2] + (frames[i * 2 + 2] - frames[i * 2]) * u) * 100) / 100,
      Math.round((frames[i * 2 + 1] + (frames[i * 2 + 3] - frames[i * 2 + 1]) * u) * 100) / 100,
    );
  }
  return out;
}

/** Paint of each medal ghost (index into CAR_COLORS). */
const MEDAL_PAINT: Record<Medal, number> = { bronze: 5, silver: 1, gold: 2, author: 4 };

/** The reference lap as a ghost driving exactly at `medal`'s target. */
export function medalGhost(map: Pick<MapDefinition, 'id' | 'name'>, ref: ReferenceLap, medal: Medal, times: MedalTimes): GhostLap | null {
  if (!ref.frames) return null;
  const lapTime = times[medal];
  // The recorded frames run a hair past the line; scale them by the lap they
  // were recorded on, so the ghost crosses the line on the target time.
  const recorded = (ref.frames.length / 2 - 1) * GHOST_STEP;
  const target = lapTime * (recorded / ref.lapTime);
  return {
    format: 'slotcar-ghost', version: 1, mapId: map.id, mapName: map.name,
    driver: `${MEDAL_LABEL[medal]} ghost`, colorIndex: MEDAL_PAINT[medal], design: 0,
    setup: { ...DEFAULT_SETUP }, lapTime, date: 0,
    frames: scaleGhostFrames(ref.frames, recorded, target),
  };
}
