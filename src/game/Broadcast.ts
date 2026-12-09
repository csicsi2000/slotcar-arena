import type { CarVisual, RaceSnapshot, SessionState } from '../core/types';

/**
 * Party-mode TV production: live timing (gaps measured at timing loops, the
 * way real timing works), a feed of broadcast moments (overtakes, fastest
 * laps, deslots, pit stops) and an automatic director that picks which car
 * and which kind of shot the big screen shows. All pure logic — the camera
 * and the overlay only read the results.
 */

/** Timing loops per lap: gaps are measured where both cars crossed the same loop. */
export const TIMING_LOOPS = 48;

/** How a car's place in the race is measured (laps + fraction of a lap). */
export function raceProgress(car: Pick<CarVisual, 'lap' | 's'>, trackLength: number): number {
  return car.lap + car.s / Math.max(1, trackLength);
}

/** Live gaps between cars, from the session clock at which each car reached each timing loop. */
export class RaceTiming {
  /** Per car: session clock at which it reached loop k (k = laps * TIMING_LOOPS + loop). */
  private passes = new Map<number, number[]>();
  /** Last shown gap of a car that has taken the flag (frozen there). */
  private frozen = new Map<number, { leader: number | null; interval: number | null }>();
  private lastClock = -1;

  reset(): void {
    this.passes.clear();
    this.frozen.clear();
    this.lastClock = -1;
  }

  update(clock: number, cars: CarVisual[], trackLength: number): void {
    // A clock that runs backwards is a new session.
    if (clock < this.lastClock - 0.5) this.reset();
    this.lastClock = clock;
    for (const car of cars) {
      if (car.ghost) continue;
      const loop = Math.floor(raceProgress(car, trackLength) * TIMING_LOOPS);
      let list = this.passes.get(car.id);
      if (!list) {
        list = [];
        this.passes.set(car.id, list);
      }
      // Loops skipped in one step (a car first seen mid-lap, a marshal reset)
      // get the same time; a car sent backwards keeps its old marks.
      if (loop < 0 || loop > 100_000) continue;
      while (list.length <= loop) list.push(clock);
    }
  }

  /** Seconds `behind` is behind `ahead` at the last timing loop `behind` crossed. */
  gap(behind: number, ahead: number): number | null {
    const b = this.passes.get(behind);
    const a = this.passes.get(ahead);
    if (!b || !a || b.length === 0) return null;
    const loop = b.length - 1;
    if (loop >= a.length) return null;
    // A car that has stalled (or deslotted) between loops is at least as far
    // behind as the time since the car ahead reached the next loop: the gap
    // keeps growing instead of freezing at the last loop it crossed.
    const waiting = loop + 1 < a.length ? this.lastClock - a[loop + 1] : 0;
    return Math.max(0, b[loop] - a[loop], waiting);
  }

  /** Full classification rows for the timing tower of a race. */
  rows(cars: CarVisual[], trackLength: number): TimingRow[] {
    const order = cars.filter((c) => !c.ghost).sort((a, b) => a.position - b.position);
    const leader = order[0];
    return order.map((car, i) => {
      const ahead = order[i - 1];
      const progress = raceProgress(car, trackLength);
      const lapsDown = leader && !car.finished ? Math.floor(raceProgress(leader, trackLength) - progress) : 0;
      let leaderGap = i === 0 ? null : leader ? this.gap(car.id, leader.id) : null;
      let interval = i === 0 ? null : ahead ? this.gap(car.id, ahead.id) : null;
      if (car.finished) {
        const kept = this.frozen.get(car.id);
        if (kept) ({ leader: leaderGap, interval } = kept);
        else this.frozen.set(car.id, { leader: leaderGap, interval });
      }
      return {
        id: car.id, position: car.position, leaderGap, interval,
        lapsDown: Math.max(0, lapsDown),
      };
    });
  }
}

/** "+0.532", "+12.4", "+1 LAP". */
export function gapText(gap: number | null, lapsDown: number): string {
  if (lapsDown > 0) return `+${lapsDown} LAP${lapsDown > 1 ? 'S' : ''}`;
  if (gap === null) return '';
  return `+${gap < 10 ? gap.toFixed(3) : gap.toFixed(1)}`;
}

/**
 * Gap labels for the live standings, by car id. A race shows each car's
 * interval to the car in front (measured at the timing loops, so `timing`
 * must be fed every frame); practice and qualifying show the best-lap gap
 * to the fastest. A pursuit has its own chase gaps, so none here.
 */
export function standingsGaps(
  session: Pick<SessionState, 'type' | 'phase' | 'pursuit'>,
  cars: CarVisual[],
  timing: RaceTiming,
  trackLength: number,
): Map<number, string> {
  const out = new Map<number, string>();
  if (session.pursuit) return out;
  if (session.type === 'race') {
    if (session.phase === 'countdown' || session.phase === 'idle') return out;
    for (const r of timing.rows(cars, trackLength)) {
      out.set(r.id, r.position === 1 ? 'Leader' : gapText(r.interval, r.lapsDown));
    }
    return out;
  }
  const timed = cars.filter((c) => !c.ghost && c.bestLap > 0);
  if (!timed.length) return out;
  const top = Math.min(...timed.map((c) => c.bestLap));
  for (const c of timed) out.set(c.id, c.bestLap === top ? 'Fastest' : `+${(c.bestLap - top).toFixed(3)}`);
  return out;
}

export interface TimingRow {
  id: number;
  position: number;
  /** Seconds behind the leader (null for the leader or before a loop was shared). */
  leaderGap: number | null;
  /** Seconds behind the car in front. */
  interval: number | null;
  /** Whole laps behind the leader. */
  lapsDown: number;
}

/** A broadcast moment, shown as a pop-up on the big screen. */
export interface BroadcastMoment {
  id: number;
  kind: 'overtake' | 'fastest' | 'deslot' | 'pit-in' | 'pit-out' | 'leader' | 'finish' | 'info' | 'caught';
  title: string;
  text: string;
  /** Car the moment is about (the camera may cut to it). */
  carId: number | null;
  /** Second car involved (the one overtaken). */
  otherId?: number;
  /** Session clock of the moment. */
  at: number;
  /** Big enough for an instant replay. */
  replay: boolean;
}

/** Spots overtakes, fastest laps, deslots and pit stops by comparing snapshots. */
export class BroadcastFeed {
  private prev = new Map<number, CarVisual>();
  private bestLap = 0;
  private nextId = 1;
  private pairCooldown = new Map<string, number>();
  private pitSince = new Map<number, number>();
  private sessionKey = '';
  private finishSeen = new Set<number>();

  reset(): void {
    this.prev.clear();
    this.bestLap = 0;
    this.pairCooldown.clear();
    this.pitSince.clear();
    this.finishSeen.clear();
  }

  update(snap: RaceSnapshot): BroadcastMoment[] {
    const s = snap.session;
    const key = `${s.type}:${s.startTime}`;
    if (key !== this.sessionKey) {
      this.sessionKey = key;
      this.reset();
    }
    const out: BroadcastMoment[] = [];
    const clock = s.clock;
    const running = s.phase === 'running';
    const race = s.type === 'race';
    const cars = snap.cars.filter((c) => !c.ghost);
    const add = (m: Omit<BroadcastMoment, 'id' | 'at'>) => out.push({ ...m, id: this.nextId++, at: clock });

    // The last catch of a pursuit ends the race in the same tick: that
    // snapshot is already 'finished' but still has the catch and the win.
    const chaseOver = race && !!s.pursuit && s.phase === 'finished';
    for (const car of cars) {
      const before = this.prev.get(car.id);
      if (!before || (!running && !chaseOver)) {
        // Laps set before we were watching still count as the time to beat.
        if (car.bestLap > 0 && (this.bestLap === 0 || car.bestLap < this.bestLap)) this.bestLap = car.bestLap;
        continue;
      }
      // Fastest lap of the session. In a race the very first lap is a
      // standing start, so it only counts from the second lap.
      if (car.bestLap > 0 && car.bestLap !== before.bestLap
        && (this.bestLap === 0 || car.bestLap < this.bestLap - 1e-6)) {
        const first = this.bestLap === 0;
        this.bestLap = car.bestLap;
        if (!first || !race) {
          add({
            kind: 'fastest', title: race ? 'Fastest lap' : 'Top of the times',
            text: `${car.name} · ${car.bestLap.toFixed(3)} s`, carId: car.id, replay: false,
          });
        }
      }
      if (car.deslotted && !before.deslotted) {
        add({ kind: 'deslot', title: 'Off!', text: `${car.name} comes out of the slot`, carId: car.id, replay: true });
      }
      if (car.pitTimer > 0 && before.pitTimer <= 0) {
        this.pitSince.set(car.id, clock);
        add({ kind: 'pit-in', title: 'Pit stop', text: `${car.name} is in the box`, carId: car.id, replay: false });
      } else if (car.pitTimer <= 0 && before.pitTimer > 0) {
        const since = this.pitSince.get(car.id);
        this.pitSince.delete(car.id);
        const took = since !== undefined ? ` · ${(clock - since).toFixed(1)} s` : '';
        add({ kind: 'pit-out', title: 'Back out', text: `${car.name} leaves the box${took}`, carId: car.id, replay: false });
      }
      // Pursuit: a car caught by its chaser (the moment is the chaser's).
      if (race && s.pursuit && car.pursuit?.out && !before.pursuit?.out) {
        const by = s.pursuit.out.find((o) => o.id === car.id)?.by ?? -1;
        const chaser = cars.find((c) => c.id === by);
        add(chaser
          ? { kind: 'caught', title: 'Caught!', text: `${chaser.name} catches ${car.name}`, carId: chaser.id, otherId: car.id, replay: true }
          : { kind: 'info', title: 'Out', text: `${car.name} retires`, carId: car.id, replay: false });
      }
      if (race && car.finished && !this.finishSeen.has(car.id)) {
        this.finishSeen.add(car.id);
        if (car.position === 1) {
          add({ kind: 'finish', title: s.pursuit ? 'Pursuit won' : 'Chequered flag', text: `${car.name} wins!`, carId: car.id, replay: false });
        }
      }
    }

    // Overtakes: a car gained a place on track from someone still racing.
    // Places swapped in the pits or by a deslot are not overtakes. A pursuit
    // ranks by ground gained, so its places are not overtakes either.
    if (running && race && clock > 3 && !s.pursuit) {
      for (const car of cars) {
        const before = this.prev.get(car.id);
        if (!before || car.position >= before.position || car.finished || car.inPit) continue;
        const passed = cars.find((o) => {
          const ob = this.prev.get(o.id);
          return o.id !== car.id && ob && ob.position === car.position && o.position > car.position;
        });
        if (!passed || passed.inPit || passed.deslotted || passed.finished) continue;
        const pair = `${car.id}>${passed.id}`;
        if ((this.pairCooldown.get(pair) ?? -Infinity) > clock) continue;
        this.pairCooldown.set(pair, clock + 6);
        this.pairCooldown.set(`${passed.id}>${car.id}`, clock + 3);
        add({
          kind: car.position === 1 ? 'leader' : 'overtake',
          title: car.position === 1 ? 'New leader' : `Overtake · P${car.position}`,
          text: `${car.name} passes ${passed.name}`,
          carId: car.id, otherId: passed.id, replay: car.position <= 4,
        });
      }
    }

    this.prev = new Map(cars.map((c) => [c.id, c]));
    return out;
  }
}

/** The kinds of shot the director can call. */
export type BroadcastShot = 'tv' | 'chase' | 'heli' | 'onboard' | 'overview';

export interface DirectorCall {
  shot: BroadcastShot;
  /** Car the camera follows (null for the overview). */
  carId: number | null;
  /** Second car framed with it (a battle). */
  otherId: number | null;
  /** On-screen caption ("Battle for P3"). */
  caption: string;
  /** Changes every time the director cuts. */
  cut: number;
}

/** Shots held at least this long, unless something big happens. */
const MIN_HOLD = 6;
/** Even a good story gets a different angle after this long. */
const MAX_HOLD = 13;
/** Battles closer than this (seconds) are worth showing. */
const BATTLE_GAP = 0.9;
/** Pursuit chases within this many seconds of the target are worth showing. */
const CHASE_TIME = 2.5;

interface Candidate {
  reason: 'battle' | 'incident' | 'pit' | 'leader' | 'last-lap' | 'overview' | 'pinned' | 'start' | 'finish';
  carId: number | null;
  otherId: number | null;
  score: number;
  caption: string;
  urgent?: boolean;
}

/**
 * Automatic race director: scores the stories on track — battles, incidents,
 * pit stops, the leader — and cuts between them with broadcast pacing (no
 * shot shorter than a few seconds, none held forever, alternating angles).
 * A pinned car overrides the stories but still gets varied angles.
 */
export class BroadcastDirector {
  /** Car the host chose to follow; null = automatic. */
  pinned: number | null = null;
  private call: DirectorCall = { shot: 'overview', carId: null, otherId: null, caption: '', cut: 0 };
  private reason: Candidate['reason'] = 'overview';
  private since = -Infinity;
  private shotIndex = 0;
  private lastOverview = 0;
  private incidentShown = new Map<number, number>();
  private time = 0;
  private sessionKey = '';

  get current(): DirectorCall {
    return this.call;
  }

  /** A moment from the feed can force a cut (deslots, a new leader). */
  private urgent: Candidate | null = null;

  notify(moment: BroadcastMoment): void {
    if (moment.carId === null) return;
    if (moment.kind === 'deslot') {
      this.urgent = { reason: 'incident', carId: moment.carId, otherId: null, score: 100, caption: moment.text, urgent: true };
    } else if (moment.kind === 'leader') {
      this.urgent = { reason: 'battle', carId: moment.carId, otherId: moment.otherId ?? null, score: 90, caption: 'New leader', urgent: true };
    } else if (moment.kind === 'caught') {
      this.urgent = { reason: 'battle', carId: moment.carId, otherId: moment.otherId ?? null, score: 110, caption: moment.text, urgent: true };
    } else if (moment.kind === 'finish') {
      this.urgent = { reason: 'finish', carId: moment.carId, otherId: null, score: 120, caption: 'Chequered flag', urgent: true };
    }
  }

  update(dt: number, snap: RaceSnapshot, timing: RaceTiming): DirectorCall {
    this.time += dt;
    const s = snap.session;
    const key = `${s.type}:${s.startTime}:${s.phase === 'countdown' ? 'c' : 'r'}`;
    const cars = snap.cars.filter((c) => !c.ghost && !c.parked);
    if (key !== this.sessionKey) {
      this.sessionKey = key;
      this.since = -Infinity;
      this.urgent = null;
      this.chaseGaps.clear();
    }
    if (cars.length === 0) {
      return this.cutTo({ reason: 'overview', carId: null, otherId: null, score: 0, caption: '' }, 'overview');
    }
    const held = this.time - this.since;
    // A pinned car that left the session releases the pin.
    if (this.pinned !== null && !snap.cars.some((c) => c.id === this.pinned)) this.pinned = null;

    let best: Candidate;
    if (this.pinned !== null) {
      const car = snap.cars.find((c) => c.id === this.pinned)!;
      best = { reason: 'pinned', carId: car.id, otherId: null, score: 1000, caption: `Following ${car.name}` };
    } else if (s.phase === 'countdown') {
      best = { reason: 'start', carId: null, otherId: null, score: 1000, caption: s.type === 'race' ? 'Lights' : 'Session start' };
    } else if (s.phase === 'finished') {
      const winner = [...snap.cars].sort((a, b) => a.position - b.position)[0];
      best = { reason: 'finish', carId: winner?.id ?? null, otherId: null, score: 1000, caption: 'Chequered flag' };
    } else {
      best = this.bestStory(cars, snap, timing);
    }
    const urgent = this.urgent;
    this.urgent = null;
    if (urgent && this.pinned === null && s.phase === 'running' && held > 1.2) {
      const shown = this.incidentShown.get(urgent.carId ?? -1) ?? -Infinity;
      if (urgent.reason !== 'incident' || this.time - shown > 12) {
        if (urgent.reason === 'incident') this.incidentShown.set(urgent.carId ?? -1, this.time);
        return this.cutTo(urgent, urgent.reason === 'incident' ? 'tv' : 'chase');
      }
    }
    const same = best.reason === this.reason && best.carId === this.call.carId;
    const fresh = best.reason !== this.reason || best.carId !== this.call.carId;
    // Countdown, finish and pinned changes cut at once; stories wait their turn.
    const immediate = (best.reason === 'start' || best.reason === 'finish' || best.reason === 'pinned') && fresh;
    if (immediate || (fresh && held >= MIN_HOLD) || held >= MAX_HOLD) {
      return this.cutTo(best, this.shotFor(best, same));
    }
    // Same story: keep the caption current (positions change).
    const sameShot = best.reason === this.reason && best.carId === this.call.carId;
    this.call = { ...this.call, caption: sameShot ? best.caption : this.call.caption };
    return this.call;
  }

  private bestStory(cars: CarVisual[], snap: RaceSnapshot, timing: RaceTiming): Candidate {
    const race = snap.session.type === 'race';
    const order = [...cars].sort((a, b) => a.position - b.position);
    const leader = order[0];
    const options: Candidate[] = [];
    const lastLap = race && snap.session.totalLaps > 0 && leader && leader.lap >= snap.session.totalLaps;
    options.push({
      reason: lastLap ? 'last-lap' : 'leader', carId: leader.id, otherId: null,
      score: lastLap ? 70 : 30, caption: lastLap ? `Final lap · ${leader.name} leads` : `Race leader · ${leader.name}`,
    });
    if (!race) {
      options[0] = { reason: 'leader', carId: leader.id, otherId: null, score: 30, caption: `On a lap · ${leader.name}` };
    }
    const pursuit = race ? snap.session.pursuit : undefined;
    if (pursuit) {
      options[0] = {
        reason: pursuit.lap >= pursuit.lapLimit ? 'last-lap' : 'leader', carId: leader.id, otherId: null,
        score: pursuit.lap >= pursuit.lapLimit ? 50 : 25,
        caption: `${pursuit.lap >= pursuit.lapLimit ? 'Final lap · ' : ''}Most ground gained · ${leader.name}`,
      };
      options.push(...this.chaseStories(cars, snap.session.clock));
    }
    for (let i = 1; i < order.length && race && !pursuit; i++) {
      const car = order[i];
      const ahead = order[i - 1];
      if (car.inPit || ahead.inPit || car.deslotted || ahead.deslotted || car.finished) continue;
      const gap = timing.gap(car.id, ahead.id);
      if (gap === null || gap > BATTLE_GAP) continue;
      options.push({
        reason: 'battle', carId: car.id, otherId: ahead.id,
        score: 60 + (10 - Math.min(10, ahead.position)) * 2 + (BATTLE_GAP - gap) * 20,
        caption: `Battle for P${ahead.position} · ${ahead.name} vs ${car.name}`,
      });
    }
    for (const car of cars) {
      if (car.deslotted) {
        options.push({ reason: 'incident', carId: car.id, otherId: null, score: 80, caption: `${car.name} is off — marshal on the way` });
      } else if (car.pitTimer > 0) {
        options.push({ reason: 'pit', carId: car.id, otherId: null, score: 45, caption: `Pit stop · ${car.name}` });
      }
    }
    // The whole field from above now and then.
    options.push({
      reason: 'overview', carId: null, otherId: null,
      score: 15 + Math.min(40, (this.time - this.lastOverview) * 0.8), caption: snap.session.type === 'race' ? 'The field' : 'Track',
    });
    // Some variety: a story we have just shown for a long time loses appeal.
    for (const o of options) {
      if (o.reason === this.reason && o.carId === this.call.carId && this.time - this.since > MIN_HOLD) o.score -= 25;
    }
    return options.sort((a, b) => b.score - a.score)[0];
  }

  /** Per chaser: the last gap to its target, and how fast it is closing (m/s). */
  private chaseGaps = new Map<number, { gap: number; clock: number; closing: number }>();

  /**
   * Pursuit stories: chasers close to their target, and above all those
   * closing in on it. The closing rate is smoothed over the snapshots seen.
   */
  private chaseStories(cars: CarVisual[], clock: number): Candidate[] {
    const byId = new Map(cars.map((c) => [c.id, c]));
    const options: Candidate[] = [];
    for (const car of cars) {
      const target = car.pursuit && !car.pursuit.out ? byId.get(car.pursuit.target) : undefined;
      const gap = car.pursuitGap;
      if (!target || !gap || car.finished || target.finished) {
        this.chaseGaps.delete(car.id);
        continue;
      }
      const prev = this.chaseGaps.get(car.id);
      let closing = prev?.closing ?? 0;
      if (prev && clock > prev.clock) {
        const rate = (prev.gap - gap.gap) / (clock - prev.clock);
        // A new target (after a catch) jumps the gap: not a closing rate.
        if (Math.abs(rate) < 40) closing += (rate - closing) * Math.min(1, (clock - prev.clock) * 1.5);
      } else if (prev && clock < prev.clock) {
        closing = 0;
      }
      this.chaseGaps.set(car.id, { gap: gap.gap, clock, closing });
      if (car.deslotted || target.deslotted || car.inPit || target.inPit || gap.time > CHASE_TIME) continue;
      options.push({
        reason: 'battle', carId: car.id, otherId: target.id,
        score: 50 + (CHASE_TIME - gap.time) * 12 + Math.max(-10, Math.min(25, closing * 6)),
        caption: `${closing > 0.3 ? 'Closing in' : 'The chase'} · ${car.name} hunts ${target.name} · ${gap.time.toFixed(2)} s`,
      });
    }
    return options;
  }

  /** Pick the angle: battles from the trackside, leaders from varied angles. */
  private shotFor(c: Candidate, sameStory: boolean): BroadcastShot {
    if (c.reason === 'overview' || c.carId === null) return 'overview';
    const rotations: Record<Candidate['reason'], BroadcastShot[]> = {
      battle: ['tv', 'chase', 'tv', 'heli'],
      incident: ['tv', 'heli'],
      pit: ['tv', 'heli'],
      leader: ['chase', 'tv', 'onboard', 'heli'],
      'last-lap': ['chase', 'tv', 'heli'],
      pinned: ['chase', 'tv', 'onboard', 'heli'],
      start: ['overview'],
      finish: ['heli', 'tv'],
      overview: ['overview'],
    };
    const list = rotations[c.reason];
    // Every cut moves on through the story's angles, and two cuts in a row
    // never use the same angle — a broadcast that only ever shows one camera
    // looks like a security feed.
    this.shotIndex++;
    let shot = list[this.shotIndex % list.length];
    if (list.length > 1 && shot === this.call.shot) {
      this.shotIndex++;
      shot = list[this.shotIndex % list.length];
    }
    void sameStory;
    return shot;
  }

  private cutTo(c: Candidate, shot: BroadcastShot): DirectorCall {
    if (shot === 'overview') this.lastOverview = this.time;
    const changed = shot !== this.call.shot || c.carId !== this.call.carId;
    this.reason = c.reason;
    this.since = this.time;
    this.call = {
      shot, carId: c.carId, otherId: c.otherId, caption: c.caption,
      cut: changed ? this.call.cut + 1 : this.call.cut,
    };
    return this.call;
  }
}
