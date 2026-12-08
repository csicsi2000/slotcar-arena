import { medalRank, type MedalTier, type RaceEvent, type SessionResultLine } from './RaceEvents';

/**
 * Challenges and achievements: an event-driven tracker over the structured
 * race events, for the local driver only, saved in this browser. Every
 * definition reads the same small state (counters, circuits won, medals),
 * so a new achievement is one entry in the table below.
 */

export type AchievementCategory = 'racing' | 'skill' | 'career' | 'fun' | 'modes';

export const CATEGORY_LABELS: Record<AchievementCategory, string> = {
  racing: 'Racing',
  skill: 'Skill',
  career: 'Career',
  fun: 'Just for fun',
  modes: 'Medals & modes',
};

/** Saved progress. Unknown fields from a newer version are kept on save. */
export interface AchievementState {
  version: number;
  /** Unlocked achievement id → when (ms since epoch; 0 = unknown). */
  unlocked: Record<string, number>;
  /** Lifetime counters: laps, races, wins, overtakes, deslots, honks, boostOvertakes. */
  counters: Record<string, number>;
  /** Circuits (map ids) with at least one race win. */
  wins: string[];
  /** Best medal per circuit. */
  medals: Record<string, MedalTier>;
}

/** What one session has seen so far (not saved). */
export interface SessionScratch {
  /** Passes made per lane change (switch id → count). */
  switchPasses: Map<number, number>;
  /** Contacts the local car was involved in. */
  contacts: number;
}

export interface EvalContext {
  /** The local driver's car id. */
  me: number;
  state: AchievementState;
  session: SessionScratch;
  /** Ids of the built-in circuits ("every circuit"). */
  circuits: string[];
}

export interface AchievementDef {
  id: string;
  title: string;
  description: string;
  icon: string;
  category: AchievementCategory;
  /** Progress target for counter achievements (shown as a bar). */
  goal?: number | ((circuits: string[]) => number);
  progress?: (state: AchievementState, circuits: string[]) => number;
  /** One-off: true when this event earns it. */
  test?: (e: RaceEvent, x: EvalContext) => boolean;
}

// ---------- Helpers ----------

function myRow(e: RaceEvent, me: number): SessionResultLine | undefined {
  return e.type === 'sessionEnd' ? e.results.find((r) => r.carId === me) : undefined;
}

function raceRow(e: RaceEvent, me: number): SessionResultLine | undefined {
  if (e.type !== 'sessionEnd' || e.session !== 'race') return undefined;
  return myRow(e, me);
}

function raceWin(e: RaceEvent, me: number): SessionResultLine | undefined {
  const row = raceRow(e, me);
  // A win needs a rival: alone on the grid every race is "won".
  return row && row.finished && row.position === 1 && e.type === 'sessionEnd' && e.results.length > 1 ? row : undefined;
}

const count = (key: string) => (s: AchievementState) => s.counters[key] ?? 0;
const circuitsWon = (s: AchievementState, circuits: string[]) => circuits.filter((c) => s.wins.includes(c)).length;
const goldCircuits = (s: AchievementState, circuits: string[]) =>
  circuits.filter((c) => medalRank(s.medals[c]) >= medalRank('gold')).length;
const everyCircuit = (circuits: string[]) => Math.max(1, circuits.length);

// ---------- The table ----------

export const ACHIEVEMENTS: AchievementDef[] = [
  // Racing
  { id: 'first-win', title: 'Chequered Flag', icon: '🏁', category: 'racing', description: 'Win a race.', test: (e, x) => !!raceWin(e, x.me) },
  {
    id: 'podium', title: 'On the Podium', icon: '🥉', category: 'racing', description: 'Finish a race in the top three.',
    test: (e, x) => { const r = raceRow(e, x.me); return !!r && r.finished && r.position <= 3 && e.type === 'sessionEnd' && e.results.length > 1; },
  },
  { id: 'pole-win', title: 'Pole to Flag', icon: '🚩', category: 'racing', description: 'Win a race from pole position.', test: (e, x) => raceWin(e, x.me)?.grid === 1 },
  {
    id: 'from-the-back', title: 'From Zero to Hero', icon: '🚀', category: 'racing',
    description: 'Win a race after a jump start sent you to the back of the grid.', test: (e, x) => !!raceWin(e, x.me)?.jumpStart,
  },
  {
    id: 'comeback', title: 'Never Give Up', icon: '💪', category: 'racing', description: 'Win a race in which you came off the track.',
    test: (e, x) => (raceWin(e, x.me)?.deslots ?? 0) > 0,
  },
  {
    id: 'hard-charger', title: 'Hard Charger', icon: '📈', category: 'racing', description: 'Gain five or more places in a race.',
    test: (e, x) => { const r = raceRow(e, x.me); return !!r && r.finished && r.grid !== undefined && r.grid - r.position >= 5; },
  },
  {
    id: 'beat-hard', title: 'Giant Slayer', icon: '🗡', category: 'racing', description: 'Win a race against Hard AI drivers.',
    test: (e, x) => !!raceWin(e, x.me) && e.type === 'sessionEnd' && e.results.some((r) => r.ai === 'hard'),
  },
  {
    id: 'weekend-win', title: 'Weekend Warrior', icon: '🏆', category: 'racing', description: 'Win the race of a full race weekend.',
    test: (e, x) => e.type === 'sessionEnd' && e.weekend && !!raceWin(e, x.me),
  },
  {
    id: 'champion', title: 'World Champion', icon: '👑', category: 'racing', description: 'Win a championship.',
    test: (e, x) => e.type === 'championshipEnd' && e.standings.length > 1 && e.standings.some((s) => s.carId === x.me && s.position === 1),
  },
  {
    id: 'grand-slam', title: 'Grand Tour', icon: '🌍', category: 'racing', description: 'Win a race on every built-in circuit.',
    goal: everyCircuit, progress: circuitsWon,
  },
  // Skill
  {
    id: 'clean-12', title: 'Clean Sheet', icon: '🧼', category: 'skill', description: 'Finish a race of 12 laps or more without a single deslot.',
    test: (e, x) => { const r = raceRow(e, x.me); return !!r && e.type === 'sessionEnd' && e.totalLaps >= 12 && r.finished && r.deslots === 0; },
  },
  {
    id: 'gentleman', title: 'Gentleman Racer', icon: '🎩', category: 'skill',
    description: 'Finish a race of five laps or more against rivals with no contact and no penalties.',
    test: (e, x) => {
      const r = raceRow(e, x.me);
      return !!r && e.type === 'sessionEnd' && e.results.length > 1 && (e.totalLaps >= 5 || e.timed) && r.finished && r.penalty === 0 && x.session.contacts === 0;
    },
  },
  {
    id: 'lane-switch-triple', title: 'Triple Switch', icon: '🔀', category: 'skill', description: 'Pass three cars through one lane switch.',
    test: (e, x) => e.type === 'overtake' && e.carId === x.me && e.switchId !== undefined && (x.session.switchPasses.get(e.switchId) ?? 0) >= 3,
  },
  {
    id: 'perfect-pit', title: 'Pit Crew Hero', icon: '🔧', category: 'skill', description: 'Make a pit stop under 2 seconds with a perfect crew dial.',
    test: (e, x) => e.type === 'pitStop' && e.carId === x.me && e.grade === 'perfect' && e.duration < 2,
  },
  {
    id: 'crew-perfect', title: 'Green Across the Board', icon: '🟢', category: 'skill', description: 'Hit every pit-crew call in the bright band in one stop.',
    test: (e, x) => e.type === 'pitStop' && e.carId === x.me && e.grade === 'perfect',
  },
  {
    id: 'lightning', title: 'Lightning Launch', icon: '⚡', category: 'skill', description: 'React to lights out in under 0.25 seconds.',
    test: (e, x) => e.type === 'reaction' && e.carId === x.me && !e.jump && e.time > 0 && e.time < 0.25,
  },
  {
    id: 'purple-lap', title: 'Purple Lap', icon: '⏱', category: 'skill', description: 'Set the fastest lap of a race.',
    test: (e, x) => {
      const r = raceRow(e, x.me);
      if (!r || r.bestLap <= 0 || e.type !== 'sessionEnd' || e.results.length < 2) return false;
      return e.results.every((o) => o.carId === x.me || o.bestLap <= 0 || o.bestLap > r.bestLap);
    },
  },
  // Career
  { id: 'laps-100', title: 'Century', icon: '💯', category: 'career', description: 'Complete 100 laps.', goal: 100, progress: count('laps') },
  { id: 'laps-1000', title: 'Iron Man', icon: '🦾', category: 'career', description: 'Complete 1,000 laps.', goal: 1000, progress: count('laps') },
  { id: 'races-10', title: 'Regular', icon: '🎟', category: 'career', description: 'Finish 10 races.', goal: 10, progress: count('races') },
  { id: 'races-50', title: 'Veteran', icon: '🎖', category: 'career', description: 'Finish 50 races.', goal: 50, progress: count('races') },
  { id: 'wins-10', title: 'Serial Winner', icon: '🥇', category: 'career', description: 'Win 10 races.', goal: 10, progress: count('wins') },
  { id: 'overtakes-50', title: 'Overtake Artist', icon: '🎨', category: 'career', description: 'Make 50 overtakes.', goal: 50, progress: count('overtakes') },
  // Fun
  { id: 'honk-100', title: 'Horn Section', icon: '📯', category: 'fun', description: 'Honk the horn 100 times.', goal: 100, progress: count('honks') },
  { id: 'deslot-10', title: 'Gravel Trap Regular', icon: '🚧', category: 'fun', description: 'Come off the slot 10 times.', goal: 10, progress: count('deslots') },
  // Medals and modes (events emitted by the medal, pursuit and push-to-pass features)
  {
    id: 'medal-first', title: 'Medallist', icon: '🏅', category: 'modes', description: 'Earn a medal on any circuit.',
    test: (e, x) => e.type === 'medal' && e.carId === x.me,
  },
  {
    id: 'author-any', title: 'Author Time', icon: '✍', category: 'modes', description: 'Beat the author time on any circuit.',
    test: (e, x) => e.type === 'medal' && e.carId === x.me && e.medal === 'author',
  },
  {
    id: 'gold-all', title: 'Golden Touch', icon: '🌟', category: 'modes', description: 'Earn gold (or better) on every built-in circuit.',
    goal: everyCircuit, progress: goldCircuits,
  },
  {
    id: 'pursuit-win', title: 'Hunter', icon: '🎯', category: 'modes', description: 'Win a pursuit.',
    test: (e, x) => e.type === 'pursuitWin' && e.carId === x.me,
  },
  {
    id: 'pursuit-triple', title: 'Hat-Trick Hunter', icon: '🕸', category: 'modes', description: 'Catch three cars in one pursuit.',
    test: (e, x) => e.type === 'pursuitCatch' && e.carId === x.me && e.count >= 3,
  },
  {
    id: 'boost-pass', title: 'Push to Pass', icon: '💨', category: 'modes', description: 'Overtake a car while boosting.',
    test: (e, x) => e.type === 'boostOvertake' && e.carId === x.me,
  },
  { id: 'boost-10', title: 'Boost Master', icon: '🔥', category: 'modes', description: 'Make 10 boosted overtakes.', goal: 10, progress: count('boostOvertakes') },
];

export function achievementById(id: string): AchievementDef | undefined {
  return ACHIEVEMENTS.find((a) => a.id === id);
}

export function goalOf(def: AchievementDef, circuits: string[]): number {
  return typeof def.goal === 'function' ? def.goal(circuits) : def.goal ?? 1;
}

// ---------- Storage ----------

export const ACHIEVEMENTS_KEY = 'slotcar.achievements';
export const ACHIEVEMENTS_VERSION = 1;

export interface AchievementStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function emptyAchievementState(): AchievementState {
  return { version: ACHIEVEMENTS_VERSION, unlocked: {}, counters: {}, wins: [], medals: {} };
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const MAX_COUNT = 1e9;

/**
 * Turn whatever is in storage into a valid state. Never throws, never
 * drops an unlocked achievement it can read (including ids this version
 * does not know), and keeps unknown top-level fields in `extra` so a newer
 * build's data survives a round trip through an older one.
 */
export function sanitizeAchievementState(raw: unknown): { state: AchievementState; extra: Record<string, unknown> } {
  const state = emptyAchievementState();
  const extra: Record<string, unknown> = {};
  // A bare list of ids (an early draft of this format): all unlocked.
  if (Array.isArray(raw)) {
    for (const id of raw) if (typeof id === 'string' && ID_RE.test(id)) state.unlocked[id] = 0;
    return { state, extra };
  }
  if (!raw || typeof raw !== 'object') return { state, extra };
  const r = raw as Record<string, unknown>;
  const version = Number(r.version);
  state.version = Number.isInteger(version) && version > ACHIEVEMENTS_VERSION ? version : ACHIEVEMENTS_VERSION;

  const unlocked = r.unlocked;
  if (Array.isArray(unlocked)) {
    for (const id of unlocked) if (typeof id === 'string' && ID_RE.test(id)) state.unlocked[id] = 0;
  } else if (unlocked && typeof unlocked === 'object') {
    for (const [id, at] of Object.entries(unlocked as Record<string, unknown>)) {
      if (!ID_RE.test(id)) continue;
      const t = Number(at);
      state.unlocked[id] = Number.isFinite(t) && t > 0 ? Math.round(t) : 0;
    }
  }
  if (r.counters && typeof r.counters === 'object' && !Array.isArray(r.counters)) {
    for (const [key, value] of Object.entries(r.counters as Record<string, unknown>)) {
      const n = Number(value);
      if (ID_RE.test(key) && Number.isFinite(n) && n > 0) state.counters[key] = Math.min(MAX_COUNT, Math.floor(n));
    }
  }
  if (Array.isArray(r.wins)) {
    state.wins = [...new Set(r.wins.filter((w): w is string => typeof w === 'string' && w.length > 0 && w.length <= 120))];
  }
  if (r.medals && typeof r.medals === 'object' && !Array.isArray(r.medals)) {
    for (const [circuit, tier] of Object.entries(r.medals as Record<string, unknown>)) {
      if (circuit.length <= 120 && medalRank(tier as MedalTier) > 0) state.medals[circuit] = tier as MedalTier;
    }
  }
  for (const [key, value] of Object.entries(r)) {
    if (!['version', 'unlocked', 'counters', 'wins', 'medals'].includes(key)) extra[key] = value;
  }
  return { state, extra };
}

export function loadAchievements(storage: AchievementStorage | null): { state: AchievementState; extra: Record<string, unknown> } {
  if (!storage) return { state: emptyAchievementState(), extra: {} };
  let text: string | null = null;
  try {
    text = storage.getItem(ACHIEVEMENTS_KEY);
  } catch {
    return { state: emptyAchievementState(), extra: {} };
  }
  if (!text) return { state: emptyAchievementState(), extra: {} };
  try {
    return sanitizeAchievementState(JSON.parse(text));
  } catch {
    // Unreadable: keep a copy instead of silently losing it, start afresh.
    try { storage.setItem(`${ACHIEVEMENTS_KEY}.corrupt`, text); } catch { /* full */ }
    return { state: emptyAchievementState(), extra: {} };
  }
}

export function safeAchievementStorage(): AchievementStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

// ---------- Tracker ----------

export interface AchievementProgress {
  def: AchievementDef;
  unlocked: boolean;
  unlockedAt: number;
  /** Current / goal for counter achievements; 0/1 or 1/1 for one-offs. */
  current: number;
  goal: number;
}

export class AchievementTracker {
  state: AchievementState;
  private extra: Record<string, unknown>;
  private session: SessionScratch = { switchPasses: new Map(), contacts: 0 };

  constructor(
    private storage: AchievementStorage | null = safeAchievementStorage(),
    /** Built-in circuit ids, for "every circuit" goals. */
    private circuits: () => string[] = () => [],
    private now: () => number = () => Date.now(),
  ) {
    const loaded = loadAchievements(storage);
    this.state = loaded.state;
    this.extra = loaded.extra;
  }

  isUnlocked(id: string): boolean {
    return id in this.state.unlocked;
  }

  unlockedIds(): Set<string> {
    return new Set(Object.keys(this.state.unlocked));
  }

  /** Circuits with a medal at `tier` or better. */
  medalCount(tier: MedalTier): number {
    const need = medalRank(tier);
    return Object.values(this.state.medals).filter((m) => medalRank(m) >= need).length;
  }

  /** Feed one event; returns the achievements it unlocked. `me` is the
   * local driver's car id (null: nobody drives here, nothing counts). */
  handle(e: RaceEvent, me: number | null): AchievementDef[] {
    if (e.type === 'sessionStart') {
      this.session = { switchPasses: new Map(), contacts: 0 };
      return [];
    }
    if (me === null) return [];
    if (!this.record(e, me)) return [];
    const x: EvalContext = { me, state: this.state, session: this.session, circuits: this.circuits() };
    const gained = ACHIEVEMENTS.filter((d) => !this.isUnlocked(d.id) && (d.test?.(e, x) || this.reached(d)));
    this.unlock(gained);
    this.save();
    return gained;
  }

  /** The local driver sounded the horn. */
  honk(): AchievementDef[] {
    return this.bump('honks');
  }

  /** Re-check counter goals (after the circuit list changed, say). */
  recheck(): AchievementDef[] {
    const gained = ACHIEVEMENTS.filter((d) => !this.isUnlocked(d.id) && this.reached(d));
    if (gained.length) {
      this.unlock(gained);
      this.save();
    }
    return gained;
  }

  progress(): AchievementProgress[] {
    const circuits = this.circuits();
    return ACHIEVEMENTS.map((def) => {
      const unlocked = this.isUnlocked(def.id);
      const goal = goalOf(def, circuits);
      const raw = def.progress ? def.progress(this.state, circuits) : unlocked ? 1 : 0;
      return {
        def, unlocked, unlockedAt: this.state.unlocked[def.id] ?? 0,
        current: unlocked ? goal : Math.max(0, Math.min(raw, goal)),
        goal,
      };
    });
  }

  /** Forget everything (Settings → reset progress). */
  reset(): void {
    this.state = emptyAchievementState();
    this.session = { switchPasses: new Map(), contacts: 0 };
    this.save();
  }

  private bump(key: string, by = 1): AchievementDef[] {
    this.state.counters[key] = Math.min(MAX_COUNT, (this.state.counters[key] ?? 0) + by);
    const gained = ACHIEVEMENTS.filter((d) => !this.isUnlocked(d.id) && this.reached(d));
    this.unlock(gained);
    this.save();
    return gained;
  }

  private reached(def: AchievementDef): boolean {
    if (!def.progress) return false;
    const circuits = this.circuits();
    return def.progress(this.state, circuits) >= goalOf(def, circuits);
  }

  private unlock(defs: AchievementDef[]): void {
    const at = this.now();
    for (const d of defs) this.state.unlocked[d.id] = at;
  }

  /** Update counters and session memory; false if the event is not ours. */
  private record(e: RaceEvent, me: number): boolean {
    const c = this.state.counters;
    const inc = (key: string) => { c[key] = Math.min(MAX_COUNT, (c[key] ?? 0) + 1); };
    switch (e.type) {
      case 'lap':
        if (e.carId !== me) return false;
        if (e.time > 0) inc('laps');
        return true;
      case 'overtake':
        if (e.carId !== me) return false;
        inc('overtakes');
        if (e.switchId !== undefined) this.session.switchPasses.set(e.switchId, (this.session.switchPasses.get(e.switchId) ?? 0) + 1);
        return true;
      case 'deslot':
        if (e.carId !== me) return false;
        inc('deslots');
        return true;
      case 'contact':
        if (e.carId !== me && e.otherId !== me) return false;
        this.session.contacts++;
        return true;
      case 'sessionEnd': {
        const row = e.results.find((r) => r.carId === me);
        if (!row) return false;
        if (e.session === 'race' && row.finished) {
          inc('races');
          if (row.position === 1 && e.results.length > 1) {
            inc('wins');
            if (e.circuit && !this.state.wins.includes(e.circuit)) this.state.wins.push(e.circuit);
          }
        }
        return true;
      }
      case 'championshipEnd':
        return e.standings.some((s) => s.carId === me);
      case 'medal':
        if (e.carId !== me) return false;
        if (e.circuit && medalRank(e.medal) > medalRank(this.state.medals[e.circuit])) this.state.medals[e.circuit] = e.medal;
        return true;
      case 'boostOvertake':
        if (e.carId !== me) return false;
        inc('boostOvertakes');
        return true;
      case 'pitStop':
      case 'reaction':
      case 'pursuitWin':
      case 'pursuitCatch':
      case 'jumpStart':
      case 'finish':
        return e.carId === me;
      default:
        return false;
    }
  }

  private save(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(ACHIEVEMENTS_KEY, JSON.stringify({ ...this.extra, ...this.state }));
    } catch { /* storage full or blocked: progress lasts for this visit */ }
  }
}
