import type { RaceSnapshot } from '../core/types';

/**
 * Slow-field deltas for the 30 Hz snapshot stream.
 *
 * Most of a snapshot changes every frame (positions, speeds, the clock), but
 * a good part of its bytes do not: names, setups, lap lists, the event feed,
 * session results, the grid. The host leaves those out of a snapshot unless
 * they changed recently, and every KEY_EVERY frames sends everything (a key
 * frame), so a guest that joins or loses packets is whole again within half
 * a second. Snapshots ride an unordered, no-retransmit channel, so a changed
 * value is repeated for REPEAT frames: a lost packet or two never loses it.
 *
 * The guest fills the omitted fields back in from what it last saw, before
 * validation, so everything downstream still sees complete snapshots.
 */

/** Per-car fields that rarely change. */
const SLOW_CAR = [
  'name', 'colorIndex', 'design', 'cosmetics', 'setup', 'laps', 'bestLap', 'lastLap',
  'penalties', 'jumpStart', 'jokerDone', 'parked', 'boostLeft', 'drsArmed', 'sectors', 'pursuit',
] as const;
/** Top-level fields that rarely change. */
const SLOW_TOP = ['events', 'raceEvents', 'grid', 'mapId', 'weekend'] as const;
/** Session fields that rarely change (the pursuit's roles and eliminations
 * change on a catch; its distances ride as the fast `pursuitDist`). */
const SLOW_SESSION = ['results', 'bestSectors', 'pursuit'] as const;

/** Every this many frames everything is sent. */
export const KEY_EVERY = 15;
/** A changed value is repeated for this many frames. */
export const REPEAT = 6;

type Rec = Record<string, unknown>;

/** The wire form: a snapshot with slow fields possibly left out. Every
 * object that lost fields lists them in `_o`, so a field that is simply
 * absent (an optional one) is never mistaken for an omitted one. */
export type WireSnapshot = Rec;

/** Drop `fields` from `target` where `drop` says so, and mark them in `_o`
 * as a bitmask of their index in `fields`: listing names cost bytes for
 * every slow field on every car in every frame, even unused ones. */
function omit(target: Rec, fields: readonly string[], drop: (field: string) => boolean): void {
  let o = 0;
  fields.forEach((field, i) => {
    if (drop(field)) {
      delete target[field];
      o |= 1 << i;
    }
  });
  if (o) target._o = o;
}

/** The fields a wire record omitted: a bitmask, or a name list from older hosts. */
function omittedFields(raw: unknown, fields: readonly string[]): string[] {
  if (Array.isArray(raw)) return raw.filter((f): f is string => typeof f === 'string');
  const mask = Number(raw);
  if (!Number.isInteger(mask) || mask <= 0) return [];
  return fields.filter((_, i) => (mask & (1 << i)) !== 0);
}

export class SnapshotEncoder {
  private frame = 0;
  /** path → [serialised value, frame it last changed]. */
  private seen = new Map<string, [string, number]>();

  /** Forget the baseline (new session, new room). */
  reset(): void {
    this.frame = 0;
    this.seen.clear();
  }

  /** Make the next frame a key frame (a guest just joined). */
  forceKey(): void {
    this.frame = Math.ceil(this.frame / KEY_EVERY) * KEY_EVERY;
  }

  encode(snapshot: RaceSnapshot): WireSnapshot {
    const frame = this.frame++;
    const key = frame % KEY_EVERY === 0;
    const keep = (path: string, value: unknown): boolean => {
      const text = JSON.stringify(value ?? null);
      const prev = this.seen.get(path);
      if (!prev || prev[0] !== text) this.seen.set(path, [text, frame]);
      return key || frame - (this.seen.get(path)![1]) < REPEAT;
    };
    const out: WireSnapshot = { ...(snapshot as unknown as Rec) };
    omit(out, SLOW_TOP, (field) => !keep(field, out[field]));
    const session: Rec = { ...(snapshot.session as unknown as Rec) };
    omit(session, SLOW_SESSION, (field) => !keep(`session.${field}`, session[field]));
    out.session = session;
    out.cars = snapshot.cars.map((car) => {
      const c: Rec = { ...(car as unknown as Rec) };
      omit(c, SLOW_CAR, (field) => !keep(`car${car.id}.${field}`, c[field]));
      return c;
    });
    return out;
  }
}

export class SnapshotDecoder {
  /** path → last value seen. */
  private cache = new Map<string, unknown>();
  /** Highest frame counter the cache was filled from. */
  private newest = -1;

  reset(): void {
    this.cache.clear();
    this.newest = -1;
  }

  /**
   * Fill the slow fields back into a wire snapshot. Returns null when a
   * delta frame needs a value this guest has never seen (joined between
   * key frames): it simply waits for the next key frame.
   */
  decode(raw: unknown, n?: number): unknown {
    if (!raw || typeof raw !== 'object') return raw;
    const wire = raw as WireSnapshot;
    // A counter far below the newest is a new host: start over.
    if (n !== undefined && this.newest - n > 300) this.reset();
    const fresh = n === undefined || n > this.newest;
    if (n !== undefined && fresh) this.newest = n;
    let missing = false;
    const fill = (source: Rec, fields: readonly string[], prefix: string): Rec => {
      const target: Rec = { ...source };
      const omitted = omittedFields(source._o, fields);
      delete target._o;
      for (const field of fields) {
        const path = prefix + field;
        if (omitted.includes(field)) {
          if (this.cache.has(path)) {
            const value = this.cache.get(path);
            if (value !== undefined) target[field] = value;
          } else missing = true;
        } else if (fresh) {
          this.cache.set(path, target[field]);
        }
      }
      return target;
    };
    const out = fill(wire, SLOW_TOP, '');
    if (out.session && typeof out.session === 'object') {
      out.session = fill(out.session as Rec, SLOW_SESSION, 'session.');
    }
    if (Array.isArray(out.cars)) {
      out.cars = out.cars.map((item) => (item && typeof item === 'object'
        ? fill(item as Rec, SLOW_CAR, `car${String((item as Rec).id)}.`)
        : item));
    }
    return missing ? null : out;
  }
}
