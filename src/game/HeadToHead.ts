/**
 * Head-to-head records between human drivers, keyed by their persistent
 * driver ids (never the display name, which can change). A race counts for a
 * pair only when both of them finished it; the better position wins. Kept
 * in local storage.
 */

export interface H2HPair {
  /** The two driver ids, `a` < `b`. */
  a: string;
  b: string;
  aWins: number;
  bWins: number;
  /** Wall-clock ms of the last race that counted (for trimming). */
  updated: number;
}

export interface H2HStore {
  format: 'slotcar-h2h';
  version: 1;
  /** Pairs by `a|b`. */
  pairs: Record<string, H2HPair>;
  /** The latest name seen for each driver id. */
  names: Record<string, string>;
  /** Keys of races already counted, newest last (a resend never counts twice). */
  races: string[];
}

/** One human in a race classification. */
export interface H2HRacer {
  driverId: string;
  name: string;
  position: number;
  finished: boolean;
}

export interface H2HLine {
  /** The opponent's driver id and latest name. */
  id: string;
  name: string;
  mine: number;
  theirs: number;
}

export const H2H_KEY = 'slotcar.h2h';
const MAX_PAIRS = 400;
const MAX_RACES = 40;

export function emptyH2H(): H2HStore {
  return { format: 'slotcar-h2h', version: 1, pairs: {}, names: {}, races: [] };
}

function pairKey(x: string, y: string): string {
  return x < y ? `${x}|${y}` : `${y}|${x}`;
}

/**
 * Count a race. `only`: just the pairs that include this driver (a player's
 * own records); without it, every pair of humans in the race (the party
 * screen keeps the room's records). Returns true if anything was counted.
 */
export function recordHeadToHead(
  store: H2HStore, racers: readonly H2HRacer[],
  opts: { only?: string; raceKey?: string; now?: number } = {},
): boolean {
  if (opts.raceKey) {
    if (store.races.includes(opts.raceKey)) return false;
    store.races.push(opts.raceKey);
    if (store.races.length > MAX_RACES) store.races.splice(0, store.races.length - MAX_RACES);
  }
  const now = opts.now ?? Date.now();
  // One entry per driver id (a duplicated id would be a pair with itself).
  const seen = new Set<string>();
  const field = racers.filter((r) => r.driverId && !seen.has(r.driverId) && seen.add(r.driverId));
  for (const r of field) store.names[r.driverId] = r.name;
  const finishers = field.filter((r) => r.finished);
  let counted = false;
  for (let i = 0; i < finishers.length; i++) {
    for (let j = i + 1; j < finishers.length; j++) {
      const x = finishers[i];
      const y = finishers[j];
      if (opts.only && x.driverId !== opts.only && y.driverId !== opts.only) continue;
      if (x.position === y.position) continue;
      const key = pairKey(x.driverId, y.driverId);
      const pair = store.pairs[key] ?? {
        a: x.driverId < y.driverId ? x.driverId : y.driverId,
        b: x.driverId < y.driverId ? y.driverId : x.driverId,
        aWins: 0, bWins: 0, updated: now,
      };
      const winner = x.position < y.position ? x : y;
      if (winner.driverId === pair.a) pair.aWins++; else pair.bWins++;
      pair.updated = now;
      store.pairs[key] = pair;
      counted = true;
    }
  }
  trim(store);
  return counted;
}

/** Keep the store small: drop the stalest pairs and names nobody uses. */
function trim(store: H2HStore): void {
  const pairs = Object.entries(store.pairs);
  if (pairs.length <= MAX_PAIRS) return;
  pairs.sort((x, y) => y[1].updated - x[1].updated);
  store.pairs = Object.fromEntries(pairs.slice(0, MAX_PAIRS));
  const used = new Set<string>();
  for (const p of Object.values(store.pairs)) { used.add(p.a); used.add(p.b); }
  for (const id of Object.keys(store.names)) if (!used.has(id)) delete store.names[id];
}

/** `me` against `them`: wins each way (0–0 if they never met). */
export function headToHead(store: H2HStore, me: string, them: string): { mine: number; theirs: number } {
  const pair = store.pairs[pairKey(me, them)];
  if (!pair) return { mine: 0, theirs: 0 };
  return pair.a === me ? { mine: pair.aWins, theirs: pair.bWins } : { mine: pair.bWins, theirs: pair.aWins };
}

/**
 * `me`'s records against each of `opponents` they have met, with the
 * latest name (`names` overrides the stored one, e.g. the live roster).
 */
export function rivalLines(
  store: H2HStore, me: string, opponents: readonly string[], names: ReadonlyMap<string, string> = new Map(),
): H2HLine[] {
  const out: H2HLine[] = [];
  for (const id of new Set(opponents)) {
    if (id === me) continue;
    const { mine, theirs } = headToHead(store, me, id);
    if (mine + theirs === 0) continue;
    out.push({ id, name: names.get(id) ?? store.names[id] ?? 'Rival', mine, theirs });
  }
  return out.sort((x, y) => (y.mine + y.theirs) - (x.mine + x.theirs) || x.name.localeCompare(y.name));
}

/** Every recorded pair among `ids` (the party screen's room). */
export function roomPairs(
  store: H2HStore, ids: readonly string[], names: ReadonlyMap<string, string> = new Map(),
): { a: string; b: string; aName: string; bName: string; aWins: number; bWins: number }[] {
  const set = new Set(ids);
  return Object.values(store.pairs)
    .filter((p) => set.has(p.a) && set.has(p.b) && p.aWins + p.bWins > 0)
    .map((p) => ({
      a: p.a, b: p.b,
      aName: names.get(p.a) ?? store.names[p.a] ?? 'Driver',
      bName: names.get(p.b) ?? store.names[p.b] ?? 'Driver',
      aWins: p.aWins, bWins: p.bWins,
    }))
    .sort((x, y) => (y.aWins + y.bWins) - (x.aWins + x.bWins));
}

/** "You lead Alex 7–4", "Alex leads you 5–2", "You and Alex are level 3–3". */
export function h2hText(line: Pick<H2HLine, 'name' | 'mine' | 'theirs'>): string {
  if (line.mine > line.theirs) return `You lead ${line.name} ${line.mine}–${line.theirs}`;
  if (line.mine < line.theirs) return `${line.name} leads you ${line.theirs}–${line.mine}`;
  return `You and ${line.name} are level ${line.mine}–${line.theirs}`;
}

/** "Alex leads Sam 7–4" (the party screen's view of a pair). */
export function pairText(p: { aName: string; bName: string; aWins: number; bWins: number }): string {
  if (p.aWins === p.bWins) return `${p.aName} and ${p.bName} are level ${p.aWins}–${p.bWins}`;
  return p.aWins > p.bWins
    ? `${p.aName} leads ${p.bName} ${p.aWins}–${p.bWins}`
    : `${p.bName} leads ${p.aName} ${p.bWins}–${p.aWins}`;
}

/** Rebuild a stored record, dropping anything malformed. */
export function sanitizeH2H(raw: unknown): H2HStore {
  const store = emptyH2H();
  if (!raw || typeof raw !== 'object') return store;
  const r = raw as Record<string, unknown>;
  if (r.format !== 'slotcar-h2h') return store;
  const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1e6, Math.trunc(v))) : 0);
  if (r.pairs && typeof r.pairs === 'object') {
    for (const p of Object.values(r.pairs as Record<string, unknown>)) {
      if (!p || typeof p !== 'object') continue;
      const q = p as Record<string, unknown>;
      if (typeof q.a !== 'string' || typeof q.b !== 'string' || !q.a || !q.b || q.a === q.b) continue;
      const [a, b] = q.a < q.b ? [q.a, q.b] : [q.b, q.a];
      const swapped = a !== q.a;
      store.pairs[`${a}|${b}`] = {
        a, b,
        aWins: count(swapped ? q.bWins : q.aWins),
        bWins: count(swapped ? q.aWins : q.bWins),
        updated: count(q.updated),
      };
    }
  }
  if (r.names && typeof r.names === 'object') {
    for (const [id, name] of Object.entries(r.names as Record<string, unknown>)) {
      if (typeof name === 'string') store.names[id] = name.slice(0, 40);
    }
  }
  if (Array.isArray(r.races)) store.races = r.races.filter((k): k is string => typeof k === 'string').slice(-MAX_RACES);
  return store;
}

interface H2HStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function safeStorage(): H2HStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadH2H(storage: H2HStorage | null = safeStorage()): H2HStore {
  try {
    const text = storage?.getItem(H2H_KEY);
    return text ? sanitizeH2H(JSON.parse(text)) : emptyH2H();
  } catch {
    return emptyH2H();
  }
}

export function saveH2H(store: H2HStore, storage: H2HStorage | null = safeStorage()): void {
  try {
    storage?.setItem(H2H_KEY, JSON.stringify(store));
  } catch { /* storage full or blocked: the records last for this visit */ }
}
