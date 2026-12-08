import type { PlayerProfile } from '../core/Profile';
import { CAR_COLORS, type CarVisual, type RaceSnapshot, type ResultRow } from '../core/types';
import type { NetMessage } from '../net/P2P';
import type { Roster } from '../net/Roster';
import type { SocialMessage, WirePicks } from '../net/socialMessages';
import { isReactionId, ReactionLimiter, type ReactionId } from '../net/Reactions';
import { DotdVote, DOTD_VOTE_MS, type DotdCandidate, type DotdResult } from './DotdVote';
import {
  h2hText, loadH2H, pairText, recordHeadToHead, rivalLines, roomPairs, saveH2H, type H2HLine, type H2HStore,
} from './HeadToHead';
import {
  PREDICTION_CATEGORIES, PredictionBook, raceOutcome, type LeaderboardRow, type PredictionCategory, type PredictionPicks,
} from './Predictions';

/**
 * The social layer of a room: party predictions, emoji reactions,
 * head-to-head records and the Driver of the Day phone vote. The host owns
 * the predictions, the vote and the reaction rate limit; guests send picks,
 * votes and reactions and show what the host broadcasts. No DOM here: the
 * screen side is a `SocialView` (SocialHud in the browser).
 */

type Role = 'solo' | 'host' | 'guest';

/** What the social layer reads from and does to the rest of the game. */
export interface SocialEnv {
  role(): Role;
  /** This screen hosts a party (big screen, no car). */
  party(): boolean;
  /** Guest: the host is a party screen. */
  hostParty(): boolean;
  /** Guest: watching without a car. */
  spectator(): boolean;
  /** The local car id (meaningless for a spectator or a party host). */
  localId(): number;
  localProfile(): PlayerProfile;
  roster(): Roster;
  /** Host: persistent driver id per human car (the host's own included). */
  driverIds(): ReadonlyMap<number, string>;
  send(peerId: number | null, msg: NetMessage): void;
  sendToHost(msg: NetMessage): void;
  toast(text: string, kind?: 'info' | 'warn' | 'good'): void;
  /** The local player hid reactions (Settings). */
  hideReactions(): boolean;
}

/** A car as the pick and vote screens show it. */
export interface SocialCar {
  carId: number;
  name: string;
  colorIndex: number;
}

/** A guest's view of the predictions (from the host's `predict-state`). */
export interface PredictView {
  open: boolean;
  round: number;
  picks: ({ name: string } & WirePicks)[];
  board: { name: string; points: number; races: number }[];
  mine: WirePicks;
  last: { winner: string; deslot: string; fastest: string; scores: { name: string; points: number }[] } | null;
}

/** A Driver of the Day vote as a phone or the big screen shows it. */
export interface DotdView {
  open: boolean;
  /** performance.now() when the vote closes (open votes). */
  deadline: number;
  candidates: SocialCar[];
  /** This phone's vote. */
  mine: number | null;
  winner: number | null;
  tally: { carId: number; votes: number }[];
  totalVotes: number;
  /** The phone's own car: not votable, but it can still win. */
  exclude?: number | null;
}

/** Everything the screen side needs each frame. */
export interface SocialFrame {
  role: Role;
  party: boolean;
  hostParty: boolean;
  spectator: boolean;
  localId: number;
  snap: RaceSnapshot | null;
  /** The reaction bar is offered on this screen. */
  canReact: boolean;
  /** HTML for the menu's social slot (lobby). */
  menuHtml: string;
  /** Party host: the picks for the compact big-screen panel. */
  picks: { name: string; picks: PredictionPicks }[];
  /** Party host: HTML for the classification's social slot. */
  broadcastHtml: string;
  /** Phone: the vote card to show, or null. */
  phoneVote: DotdView | null;
}

/** The screen side (SocialHud), stubbed in tests. */
export interface SocialView {
  showReaction(id: ReactionId, name: string, colorIndex: number | undefined, big: boolean): void;
  frame(frame: SocialFrame, now: number): void;
}

/** The categories as the screens name them. */
export const PICK_LABELS: Readonly<Record<PredictionCategory, string>> = {
  winner: 'Winner', deslot: 'First to deslot', fastest: 'Fastest lap',
};

/** How long a closed vote's result stays on the phones. */
const DOTD_RESULT_MS = 8000;

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export class SocialController {
  readonly predictions = new PredictionBook();
  readonly dotd = new DotdVote();
  /** Host: one reaction per 1.5 s per sender, burst of three. */
  readonly limiter = new ReactionLimiter();
  /** This screen's own limiter, so the bar greys out instead of being refused. */
  private readonly ownLimiter = new ReactionLimiter();
  private h2h: H2HStore;
  /** Guest: the host's predictions; host: unused. */
  private guestPredict: PredictView | null = null;
  /** Guest: the host's vote, and when its result stops showing. */
  private guestDotd: (DotdView & { hideAt: number }) | null = null;
  /** Host: the vote's result shows on the big screen until a new session. */
  private dotdResultShown = false;
  /** Guest: car id → driver id and name of the humans in the room. */
  private drivers = new Map<number, { pid: string; name: string }>();
  /** Session transitions seen by `update`. */
  private prev: { type: string; phase: string } | null = null;
  private deslotted = new Set<number>();
  private firstDeslot: number | null = null;
  /** The last race counted for head-to-head (never counted twice). */
  private lastRaceKey = '';
  private dotdListeners = new Set<(result: DotdResult) => void>();
  private lastFrameAt = -Infinity;

  constructor(private readonly env: SocialEnv, private readonly view: SocialView, h2h?: H2HStore) {
    this.h2h = h2h ?? loadH2H();
  }

  // ---------- Public API ----------

  /**
   * Driver of the Day: called once per vote, when it closes, with the winner
   * (car id, persistent driver id for a human, name) and the full tally.
   * Returns an unsubscribe function. Host (party) only.
   */
  onDotdResult(listener: (result: DotdResult) => void): () => void {
    this.dotdListeners.add(listener);
    return () => this.dotdListeners.delete(listener);
  }

  /** The latest Driver of the Day result, if a vote has closed. */
  get dotdResult(): DotdResult | null {
    return this.dotd.result;
  }

  /** The evening's prediction leaderboard (host). */
  leaderboard(): LeaderboardRow[] {
    return this.predictions.leaderboard();
  }

  /** A new room, or the lobby closed: forget the evening (records stay). */
  reset(): void {
    this.predictions.reset();
    this.dotd.reset();
    this.limiter.clear();
    this.ownLimiter.clear();
    this.guestPredict = null;
    this.guestDotd = null;
    this.dotdResultShown = false;
    this.drivers.clear();
    this.prev = null;
    this.deslotted.clear();
    this.firstDeslot = null;
    this.lastOutcomeNames = { winner: '', deslot: '', fastest: '' };
  }

  // ---------- Local actions (from the screen) ----------

  /** This phone picks `carId` for a category. */
  pick(category: PredictionCategory, carId: number): void {
    if (this.env.role() !== 'guest' || !this.env.hostParty()) return;
    const view = this.guestPredict;
    if (view && !view.open) { this.env.toast('Predictions are locked — the lights are out', 'warn'); return; }
    if (view) view.mine = { ...view.mine, [category]: carId };
    this.env.sendToHost({ type: 'predict', [category]: carId });
  }

  /** Send a reaction (guest) or show and relay one (online host). */
  react(id: ReactionId, now: number): void {
    if (!this.canReact() || !this.ownLimiter.allow('me', now)) return;
    if (this.env.role() === 'guest') {
      this.env.sendToHost({ type: 'react', id });
    } else if (this.env.role() === 'host') {
      const me = this.env.localProfile();
      this.acceptReaction(id, me.name, me.colorIndex);
    }
  }

  /** This phone votes for `carId` as Driver of the Day. */
  vote(carId: number): void {
    const v = this.guestDotd;
    if (this.env.role() !== 'guest' || !v?.open) return;
    if (!this.env.spectator() && carId === this.env.localId()) return;
    v.mine = carId;
    this.env.sendToHost({ type: 'dotd-vote', carId });
  }

  /**
   * A `data-social` control on screen: `predict:<category>:<carId>`,
   * `react:<id>`, `dotd:<carId>` or `dotd-close`. Anything else is ignored.
   */
  handleAction(action: string, now = performance.now()): void {
    const [kind, a, b] = action.split(':');
    if (kind === 'predict' && (PREDICTION_CATEGORIES as readonly string[]).includes(a) && /^\d+$/.test(b ?? '')) {
      this.pick(a as PredictionCategory, Number(b));
    } else if (kind === 'react' && isReactionId(a)) {
      this.react(a, now);
    } else if (kind === 'dotd' && /^\d+$/.test(a ?? '')) {
      this.vote(Number(a));
    } else if (kind === 'dotd-close') {
      if (this.guestDotd && !this.guestDotd.open) this.guestDotd = null;
    }
  }

  /** The reaction bar belongs on this screen. */
  canReact(): boolean {
    const role = this.env.role();
    if (this.env.hideReactions()) return false;
    return role === 'guest' || (role === 'host' && !this.env.party());
  }

  // ---------- Network ----------

  /** A validated social message from `peerId` (see NetSession). */
  onMessage(peerId: number, msg: SocialMessage, now = performance.now()): void {
    switch (msg.type) {
      case 'predict': return this.onPick(peerId, msg);
      case 'react': return this.onReact(peerId, msg.id, now);
      case 'dotd-vote': return this.onVote(peerId, msg.carId, now);
      case 'predict-state':
        this.guestPredict = {
          open: msg.open, round: msg.round, picks: msg.picks, board: msg.board,
          mine: msg.mine ?? {}, last: msg.last ?? null,
        };
        return;
      case 'reaction':
        if (isReactionId(msg.id) && this.showsReactions()) {
          this.view.showReaction(msg.id, msg.name, msg.colorIndex, false);
        }
        return;
      case 'dotd':
        // A cleared vote (a new session started) takes the card away.
        if (!msg.open && !msg.tally) { this.guestDotd = null; return; }
        this.guestDotd = {
          open: msg.open,
          deadline: now + msg.endsIn * 1000,
          candidates: msg.candidates,
          mine: msg.mine ?? null,
          winner: msg.winner ?? null,
          tally: msg.tally ?? [],
          totalVotes: (msg.tally ?? []).reduce((s, t) => s + t.votes, 0),
          hideAt: msg.open ? Infinity : now + DOTD_RESULT_MS,
        };
        return;
      case 'drivers':
        this.drivers = new Map(msg.list.map((d) => [d.carId, { pid: d.pid, name: d.name }]));
        return;
    }
  }

  /** Host: a guest left. Picks and votes are keyed by lasting identity, so
   * there is nothing to undo: a returning guest replaces them, never adds. */
  peerLeft(_peerId: number): void {
    if (this.env.role() !== 'host') return;
    this.broadcastDrivers();
  }

  /** Host: who drives which car changed (join, leave, rename). */
  rosterChanged(): void {
    if (this.env.role() !== 'host') return;
    this.broadcastDrivers();
    if (this.env.party()) {
      this.broadcastPredictions();
      if (this.dotd.phase !== 'idle') this.broadcastDotd(performance.now());
    }
  }

  private onPick(peerId: number, msg: WirePicks): void {
    const env = this.env;
    if (env.role() !== 'host' || !env.party()) return;
    const roster = env.roster();
    const key = roster.identity(peerId);
    if (!key) return;
    const picks: PredictionPicks = {};
    for (const c of PREDICTION_CATEGORIES) if (msg[c] !== undefined) picks[c] = msg[c];
    const result = this.predictions.pick(
      key, roster.nameOf(peerId) ?? 'Guest', picks, (id) => this.gridIds().has(id), roster.carOf(peerId),
    );
    if (result === 'locked') {
      env.send(peerId, { type: 'notice', text: 'Too late — predictions locked at lights out', kind: 'warn' });
    }
    // Accepted or not, the phone gets the true state back.
    this.sendPredictions(peerId);
    if (result === 'ok') this.broadcastPredictions(peerId);
  }

  private onReact(peerId: number, id: string, now: number): void {
    const env = this.env;
    if (env.role() !== 'host' || !isReactionId(id)) return;
    const roster = env.roster();
    const key = roster.identity(peerId);
    if (!key || !this.limiter.allow(key, now)) return;
    const carId = roster.carOf(peerId);
    const colorIndex = carId !== undefined ? roster.profiles.get(peerId)?.colorIndex : undefined;
    this.acceptReaction(id, roster.nameOf(peerId) ?? 'Guest', colorIndex);
  }

  /** Host: show a reaction here and on every guest's screen. */
  private acceptReaction(id: ReactionId, name: string, colorIndex: number | undefined): void {
    if (!this.env.hideReactions()) this.view.showReaction(id, name, colorIndex, this.env.party());
    this.env.send(null, { type: 'reaction', id, name, ...(colorIndex !== undefined ? { colorIndex } : {}) });
  }

  private onVote(peerId: number, carId: number, now: number): void {
    const env = this.env;
    if (env.role() !== 'host' || !env.party()) return;
    const roster = env.roster();
    const key = roster.identity(peerId);
    if (!key) return;
    const result = this.dotd.vote(key, roster.carOf(peerId) ?? null, carId, now);
    if (result === 'self') env.send(peerId, { type: 'notice', text: 'You cannot vote for yourself', kind: 'warn' });
    this.sendDotd(peerId, now);
  }

  /** Guests see reactions unless they hid them; a party phone is a
   * controller, so only a party spectator shows them. */
  private showsReactions(): boolean {
    if (this.env.hideReactions()) return false;
    return !this.env.hostParty() || this.env.spectator();
  }

  // ---------- Per frame ----------

  /** Every frame (host and guest), after the snapshot is fresh. */
  update(snap: RaceSnapshot | null, now = performance.now()): void {
    if (snap) {
      this.lastSnapCars = snap.cars;
      this.observe(snap, now);
    }
    if (this.env.role() === 'host' && this.env.party()) {
      const result = this.dotd.update(now);
      if (result) this.finishVote(result, now);
    }
    if (this.guestDotd && now > this.guestDotd.hideAt) this.guestDotd = null;
    // The screen side does not need 60 updates a second.
    if (now - this.lastFrameAt >= 100) {
      this.lastFrameAt = now;
      this.view.frame(this.frameData(snap, now), now);
    }
  }

  /** Session transitions: lights out, deslots, the flag, an abandoned race. */
  private observe(snap: RaceSnapshot, now: number): void {
    const s = snap.session;
    const prev = this.prev;
    this.prev = { type: s.type, phase: s.phase };
    const role = this.env.role();
    const authority = role === 'host';
    const party = authority && this.env.party();
    const race = s.type === 'race';
    const wasRunningRace = prev?.type === 'race' && prev.phase === 'running';

    if (race && s.phase === 'countdown' && !(prev?.type === 'race' && prev.phase === 'countdown')) {
      this.deslotted.clear();
      this.firstDeslot = null;
    }
    if (race && s.phase === 'running') {
      if (!wasRunningRace && party) {
        // Lights out: the picks are frozen until the flag.
        this.predictions.lock();
        this.broadcastPredictions();
      }
      this.watchDeslots(snap.cars);
    }
    if (wasRunningRace && race && s.phase === 'finished') {
      this.raceFinished(snap, now);
    } else if (wasRunningRace && !(race && s.phase === 'running')) {
      // Restarted or abandoned: the picks stand for the next start.
      if (party && this.predictions.locked) {
        this.predictions.unlock();
        this.broadcastPredictions();
      }
    }
    // A new session ends the vote early and takes its result off the screen.
    if (party && s.phase !== 'finished' && (this.dotd.phase !== 'idle' || this.dotdResultShown)) {
      const result = this.dotd.close();
      if (result) this.finishVote(result, now);
      this.dotd.reset();
      this.dotdResultShown = false;
      this.broadcastDotd(now);
    }
  }

  private watchDeslots(cars: readonly CarVisual[]): void {
    for (const car of cars) {
      if (car.deslotted && !this.deslotted.has(car.id)) {
        this.deslotted.add(car.id);
        if (this.firstDeslot === null && !car.ghost) this.firstDeslot = car.id;
      } else if (!car.deslotted) {
        this.deslotted.delete(car.id);
      }
    }
  }

  /** The flag: score the predictions, open the vote, count head-to-heads. */
  private raceFinished(snap: RaceSnapshot, now: number): void {
    const results = snap.session.results;
    const raceKey = `${snap.mapId}:${snap.session.startTime.toFixed(3)}:${results.length}`;
    const role = this.env.role();
    if (role === 'host' && this.env.party()) {
      const outcome = raceOutcome(results, this.firstDeslot);
      const name = (id: number | null) => (id === null ? '' : results.find((r) => r.carId === id)?.name
        ?? snap.cars.find((c) => c.id === id)?.name ?? '');
      if (this.predictions.resolve(outcome)) {
        this.lastOutcomeNames = { winner: name(outcome.winner), deslot: name(outcome.deslot), fastest: name(outcome.fastest) };
        this.broadcastPredictions();
      }
      this.openVote(snap, now);
    }
    this.recordH2H(results, raceKey);
  }

  // ---------- Head-to-head ----------

  private recordH2H(results: readonly ResultRow[], raceKey: string): void {
    if (raceKey === this.lastRaceKey) return;
    const role = this.env.role();
    if (role === 'solo') return;
    let ids: ReadonlyMap<number, string>;
    let only: string | undefined;
    if (role === 'host') {
      ids = this.env.driverIds();
      // The party screen keeps every pair of the room; a driver only theirs.
      only = this.env.party() ? undefined : this.env.localProfile().id;
      if (!this.env.party() && !only) return;
    } else {
      if (this.env.spectator()) return;
      only = this.env.localProfile().id;
      if (!only) return;
      const map = new Map<number, string>();
      for (const [carId, d] of this.drivers) map.set(carId, d.pid);
      // Our own car, whatever the host's list says.
      map.set(this.env.localId(), only);
      ids = map;
    }
    const racers = results
      .filter((r) => ids.has(r.carId))
      .map((r) => ({ driverId: ids.get(r.carId)!, name: r.name, position: r.position, finished: r.finished }));
    if (racers.length < 2) return;
    this.lastRaceKey = raceKey;
    if (recordHeadToHead(this.h2h, racers, { only, raceKey })) saveH2H(this.h2h);
  }

  /** The room's humans: car id → driver id and current name. */
  private roomDrivers(): Map<number, { pid: string; name: string }> {
    if (this.env.role() === 'guest') return this.drivers;
    const out = new Map<number, { pid: string; name: string }>();
    const roster = this.env.roster();
    const ids = this.env.driverIds();
    const names = new Map<number, string>();
    for (const [peerId, carId] of roster.peerCars) names.set(carId, roster.profiles.get(peerId)?.name ?? `Player ${carId + 1}`);
    if (!this.env.party()) names.set(this.env.localId(), this.env.localProfile().name);
    for (const [carId, pid] of ids) {
      const name = names.get(carId);
      if (name !== undefined) out.set(carId, { pid, name });
    }
    return out;
  }

  /** The local driver's records against the room's other humans. */
  rivalLines(only?: readonly number[]): H2HLine[] {
    const me = this.env.localProfile().id;
    if (!me || this.env.party() || this.env.spectator()) return [];
    const room = this.roomDrivers();
    const names = new Map<string, string>();
    const opponents: string[] = [];
    for (const [carId, d] of room) {
      if (only && !only.includes(carId)) continue;
      names.set(d.pid, d.name);
      opponents.push(d.pid);
    }
    return rivalLines(this.h2h, me, opponents, names);
  }

  /** Party screen: the records between the room's drivers. */
  roomRecords(only?: readonly number[]): ReturnType<typeof roomPairs> {
    const room = this.roomDrivers();
    const names = new Map<string, string>();
    const ids: string[] = [];
    for (const [carId, d] of room) {
      if (only && !only.includes(carId)) continue;
      names.set(d.pid, d.name);
      ids.push(d.pid);
    }
    return roomPairs(this.h2h, ids, names);
  }

  private broadcastDrivers(): void {
    const list = [...this.roomDrivers()].map(([carId, d]) => ({ carId, pid: d.pid, name: d.name }));
    this.env.send(null, { type: 'drivers', list });
  }

  // ---------- Predictions broadcast ----------

  private gridIds(): Set<number> {
    return new Set((this.lastSnapCars ?? []).filter((c) => !c.ghost).map((c) => c.id));
  }

  private lastSnapCars: CarVisual[] | null = null;
  /** Names of the last resolved race's winner, first deslot and fastest lap. */
  private lastOutcomeNames: Record<PredictionCategory, string> = { winner: '', deslot: '', fastest: '' };

  /** Every joined peer, drivers and spectators. */
  private peers(): number[] {
    const roster = this.env.roster();
    return [...roster.peerCars.keys(), ...roster.spectators.keys()];
  }

  private predictState(peerId: number | null): Extract<NetMessage, { type: 'predict-state' }> {
    const book = this.predictions;
    const key = peerId !== null ? this.env.roster().identity(peerId) : null;
    const mine = key ? book.entries.get(key)?.picks : undefined;
    const last = book.lastOutcome;
    const names = this.lastOutcomeNames;
    return {
      type: 'predict-state',
      open: !book.locked,
      round: book.round,
      picks: [...book.entries.values()].slice(0, 32).map((e) => ({ name: e.name, ...e.picks })),
      board: book.leaderboard().slice(0, 32).map((r) => ({ name: r.name, points: r.points, races: r.races })),
      ...(mine ? { mine: { ...mine } } : {}),
      ...(last ? {
        last: {
          winner: names.winner, deslot: names.deslot, fastest: names.fastest,
          scores: book.lastScores.slice(0, 32).map((s) => ({ name: s.name, points: s.points })),
        },
      } : {}),
    };
  }

  private sendPredictions(peerId: number): void {
    this.env.send(peerId, this.predictState(peerId));
  }

  /** Host: everyone's view of the predictions (each with their own picks). */
  private broadcastPredictions(except?: number): void {
    if (this.env.role() !== 'host' || !this.env.party()) return;
    for (const peerId of this.peers()) if (peerId !== except) this.sendPredictions(peerId);
  }

  // ---------- Driver of the Day ----------

  private openVote(snap: RaceSnapshot, now: number): void {
    const ids = this.env.driverIds();
    const candidates: DotdCandidate[] = snap.session.results
      .filter((r) => r.finished)
      .map((r) => ({
        carId: r.carId, name: r.name, colorIndex: r.colorIndex, driverId: ids.get(r.carId) ?? null, position: r.position,
      }));
    this.dotdResultShown = false;
    if (this.dotd.open(candidates, now, DOTD_VOTE_MS)) this.broadcastDotd(now);
  }

  private finishVote(result: DotdResult, now: number): void {
    this.dotdResultShown = true;
    this.broadcastDotd(now);
    for (const listener of this.dotdListeners) {
      try { listener(result); } catch (err) { console.warn('Driver of the Day listener failed', err); }
    }
  }

  private dotdState(peerId: number | null, now: number): Extract<NetMessage, { type: 'dotd' }> {
    const v = this.dotd;
    const key = peerId !== null ? this.env.roster().identity(peerId) : null;
    const mine = key ? v.votes.get(key) : undefined;
    const result = v.phase === 'closed' ? v.result : null;
    return {
      type: 'dotd',
      open: v.phase === 'open',
      endsIn: v.remaining(now),
      candidates: v.candidates.slice(0, 32).map((c) => ({ carId: c.carId, name: c.name, colorIndex: c.colorIndex })),
      ...(mine !== undefined ? { mine } : {}),
      ...(result?.winnerCarId != null ? { winner: result.winnerCarId } : {}),
      ...(result ? { tally: result.tally.slice(0, 32).map((t) => ({ carId: t.carId, votes: t.votes })) } : {}),
    };
  }

  private sendDotd(peerId: number, now: number): void {
    this.env.send(peerId, this.dotdState(peerId, now));
  }

  private broadcastDotd(now: number): void {
    if (this.env.role() !== 'host') return;
    for (const peerId of this.peers()) this.sendDotd(peerId, now);
  }

  // ---------- Screen data ----------

  private frameData(snap: RaceSnapshot | null, now: number): SocialFrame {
    const role = this.env.role();
    const party = role === 'host' && this.env.party();
    let phoneVote: DotdView | null = null;
    if (role === 'guest' && this.guestDotd) {
      phoneVote = { ...this.guestDotd, exclude: this.env.spectator() ? null : this.env.localId() };
    }
    return {
      role,
      party,
      hostParty: this.env.hostParty(),
      spectator: this.env.spectator(),
      localId: this.env.localId(),
      snap,
      canReact: this.canReact(),
      menuHtml: this.menuHtml(snap),
      picks: party ? [...this.predictions.entries.values()].map((e) => ({ name: e.name, picks: e.picks })) : [],
      broadcastHtml: party ? this.broadcastHtml(snap, now) : '',
      phoneVote,
    };
  }

  /** The candidates for picks: the grid, in grid order. */
  private gridCars(snap: RaceSnapshot | null): SocialCar[] {
    if (!snap) return [];
    const order = new Map(snap.grid.map((id, i) => [id, i]));
    return snap.cars.filter((c) => !c.ghost)
      .sort((a, b) => (order.get(a.id) ?? 99 + a.position) - (order.get(b.id) ?? 99 + b.position))
      .map((c) => ({ carId: c.id, name: c.name, colorIndex: c.colorIndex }));
  }

  /** The lobby's social card: picks and the evening board (party), and
   * head-to-head records against the room. */
  menuHtml(snap: RaceSnapshot | null): string {
    const role = this.env.role();
    const parts: string[] = [];
    if (role === 'host' && this.env.party()) {
      parts.push(this.partyPredictionsHtml(snap));
      const pairs = this.roomRecords();
      if (pairs.length) parts.push(recordsHtml(pairs.slice(0, 8).map((p) => pairLine(p)), 'Head to head'));
    } else if (role === 'guest' && this.env.hostParty()) {
      parts.push(this.phonePredictionsHtml(snap));
      const lines = this.rivalLines();
      if (lines.length) parts.push(recordsHtml(lines.slice(0, 6).map(rivalLine), 'Your head to head'));
    } else if (role !== 'solo') {
      const lines = this.rivalLines();
      if (lines.length) parts.push(recordsHtml(lines.slice(0, 8).map(rivalLine), 'Your head to head'));
    }
    return parts.join('');
  }

  /**
   * Extra HTML for the results modal (non-party screens): the local
   * driver's records against the humans in this classification. (A phone's
   * prediction score shows in its lobby card, which updates live.)
   */
  resultsHtml(snap: RaceSnapshot): string {
    const lines = this.rivalLines(snap.session.results.map((r) => r.carId));
    return lines.length ? `<div class="sx-results">${recordsHtml(lines.map(rivalLine), 'Head to head')}</div>` : '';
  }

  private partyPredictionsHtml(snap: RaceSnapshot | null): string {
    const book = this.predictions;
    const names = new Map((snap?.cars ?? []).map((c) => [c.id, c.name]));
    const entries = [...book.entries.values()];
    const picks = entries.length
      ? `<div class="sx-picks-list">${entries.slice(0, 12).map((e) => `<div class="sx-pick-row"><b>${esc(e.name)}</b>${PREDICTION_CATEGORIES
        .map((c) => `<span class="sx-pick ${c}" title="${PICK_LABELS[c]}"><i>${shortLabel(c)}</i>${esc(e.picks[c] !== undefined ? names.get(e.picks[c]!) ?? '?' : '–')}</span>`).join('')}</div>`).join('')}</div>`
      : '<div class="sx-hint">Phones pick the winner, the first to deslot and the fastest lap from their menu — before lights out.</div>';
    return `<section class="sx-card sx-predict">
      <h3>Predictions <small>${book.locked ? 'locked — lights out' : `race ${book.round}`}</small></h3>
      ${picks}
      ${boardHtml(book.leaderboard().map((r) => ({ name: r.name, points: r.points })))}
    </section>`;
  }

  private phonePredictionsHtml(snap: RaceSnapshot | null): string {
    const view = this.guestPredict;
    const open = view?.open ?? true;
    const mine = view?.mine ?? {};
    const cars = this.gridCars(snap);
    const rows = cars.length
      ? PREDICTION_CATEGORIES.map((c) => `<div class="sx-pick-cat"><span class="sx-cat-label">${PICK_LABELS[c]}</span><div class="sx-chips">${cars
        .map((car) => `<button class="sx-chip ${mine[c] === car.carId ? 'on' : ''}" ${open ? '' : 'disabled'} data-social="predict:${c}:${car.carId}" style="--paint:${paint(car.colorIndex)}">${esc(car.name)}</button>`).join('')}</div></div>`).join('')
      : '<div class="sx-hint">The grid is not set yet.</div>';
    return `<section class="sx-card sx-predict">
      <h3>Predictions <small>${open ? 'pick before lights out' : 'locked — lights are out'}</small></h3>
      ${rows}
      ${view?.last ? lastRaceHtml(view.last, this.env.localProfile().name) : ''}
      ${view ? boardHtml(view.board) : ''}
    </section>`;
  }

  /** The party classification's social panel: vote, prediction scores,
   * the evening board and the head-to-heads of this race. */
  private broadcastHtml(snap: RaceSnapshot | null, now: number): string {
    if (!snap || snap.session.phase !== 'finished') return '';
    const parts: string[] = [];
    const v = this.dotd;
    if (snap.session.type === 'race' && v.phase === 'open') {
      parts.push(`<div class="sx-dotd-bc open"><small>Driver of the Day</small><b>Vote on your phone</b><span class="sx-dotd-clock">${Math.ceil(v.remaining(now))}</span><em>${v.voteCount} vote${v.voteCount === 1 ? '' : 's'}</em></div>`);
    } else if (snap.session.type === 'race' && v.phase === 'closed' && v.result) {
      const r = v.result;
      parts.push(r.winnerName
        ? `<div class="sx-dotd-bc done"><small>Driver of the Day</small><b>${esc(r.winnerName)}</b><em>${r.tally[0].votes} of ${r.totalVotes} vote${r.totalVotes === 1 ? '' : 's'}</em></div>`
        : '<div class="sx-dotd-bc done"><small>Driver of the Day</small><b>No votes</b></div>');
    }
    const book = this.predictions;
    // On the weekend's grid the race is next: show who picked what.
    if (snap.weekend.active && snap.weekend.stage === 'grid' && book.entries.size) {
      const names = new Map(snap.cars.map((c) => [c.id, c.name]));
      parts.push(`<div class="sx-bc-block"><small>Predictions · pick on your phone before lights out</small>${[...book.entries.values()].slice(0, 6)
        .map((e) => `<div class="sx-score"><span>${esc(e.name)}</span><b>${PREDICTION_CATEGORIES
          .map((c) => (e.picks[c] !== undefined ? `${shortLabel(c)} ${esc(names.get(e.picks[c]!) ?? '?')}` : '')).filter(Boolean).join(' · ')}</b></div>`).join('')}</div>`);
    }
    if (snap.session.type === 'race' && book.lastOutcome && book.lastScores.length) {
      parts.push(`<div class="sx-bc-block"><small>Predictions this race</small>${book.lastScores.slice(0, 6)
        .map((s) => `<div class="sx-score"><span>${esc(s.name)}</span><b>+${s.points}</b></div>`).join('')}</div>`);
    }
    const board = book.leaderboard();
    if (board.length) parts.push(`<div class="sx-bc-block"><small>Prediction league</small>${board.slice(0, 6)
      .map((r, i) => `<div class="sx-score"><span>${i + 1}. ${esc(r.name)}</span><b>${r.points}</b></div>`).join('')}</div>`);
    const pairs = this.roomRecords(snap.session.results.map((r) => r.carId));
    if (pairs.length) parts.push(`<div class="sx-bc-block"><small>Head to head</small>${pairs.slice(0, 4)
      .map((p) => `<div class="sx-h2h">${esc(pairLine(p))}</div>`).join('')}</div>`);
    return parts.join('');
  }
}

function shortLabel(c: PredictionCategory): string {
  return c === 'winner' ? 'WIN' : c === 'deslot' ? 'OFF' : 'FL';
}

function paint(colorIndex: number): string {
  const n = CAR_COLORS[((colorIndex % CAR_COLORS.length) + CAR_COLORS.length) % CAR_COLORS.length];
  return '#' + n.toString(16).padStart(6, '0');
}

const rivalLine = (l: H2HLine): string => h2hText(l);
const pairLine = pairText;

function recordsHtml(lines: string[], title: string): string {
  return `<section class="sx-card sx-h2h-card"><h3>${esc(title)}</h3>${lines.map((l) => `<div class="sx-h2h">${esc(l)}</div>`).join('')}</section>`;
}

function boardHtml(rows: { name: string; points: number }[]): string {
  if (!rows.length) return '';
  return `<div class="sx-board"><h4>Tonight's prediction league</h4>${rows.slice(0, 8)
    .map((r, i) => `<div class="sx-score"><span>${i + 1}. ${esc(r.name)}</span><b>${r.points}</b></div>`).join('')}</div>`;
}

function lastRaceHtml(last: NonNullable<PredictView['last']>, me: string): string {
  const mine = last.scores.find((s) => s.name === me);
  return `<div class="sx-last"><h4>Last race</h4>
    <div class="sx-last-row">Winner <b>${esc(last.winner || '—')}</b> · First off <b>${esc(last.deslot || 'nobody')}</b> · Fastest lap <b>${esc(last.fastest || '—')}</b></div>
    ${mine ? `<div class="sx-last-row">You scored <b>${mine.points}</b> point${mine.points === 1 ? '' : 's'}</div>` : ''}
  </div>`;
}
