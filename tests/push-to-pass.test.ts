import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BASE_GRIP, emptyInput, type CarInput, type CarState } from '../src/core/types';
import { defaultSettings, sanitizeSettings } from '../src/core/Settings';
import { AIDriver } from '../src/game/AIDriver';
import {
  boostBudget, DrsDetector, drsZoneAt, drsZones, paintClear, PUSH, PushToPassTracker, stepPush,
  type PushTrackedCar,
} from '../src/game/PushToPass';
import { RaceManager } from '../src/game/RaceManager';
import { validateNetMessage } from '../src/net/validate';
import { Roster } from '../src/net/Roster';
import { defaultProfile } from '../src/core/Profile';
import { createCar, PHYSICS, stepCar } from '../src/physics/CarPhysics';
import { TrackModel } from '../src/track/TrackModel';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { drsFlagState, pushHudInfo, pushMeterText, pushTowerTag } from '../src/ui/PushToPassHud';
import { makeCtx, makeTrack } from './helpers';

const DT = 1 / 60;
const realRandom = Math.random;

beforeEach(() => { PHYSICS.grip = BASE_GRIP; });
afterEach(() => { Math.random = realRandom; });

function held(throttle = 1, boost = true): CarInput {
  return { ...emptyInput(), throttle, boost };
}

/** Run a race's countdown out so it is under way. */
function start(race: RaceManager): void {
  while (race.session.phase === 'countdown') race.update(0.05, new Map());
}

/** The first DRS zone of a built-in circuit, and its track. */
function firstZone(index = 0) {
  const track = new TrackModel(BUILTIN_MAPS[index]);
  return { track, zone: drsZones(track)[0] };
}

describe('push-to-pass: boost budget', () => {
  it('scales with race distance, about a second a lap, within limits', () => {
    expect(boostBudget(3)).toBe(PUSH.boostMin);
    expect(boostBudget(8)).toBe(8);
    expect(boostBudget(12)).toBe(12);
    expect(boostBudget(20)).toBe(20);
    expect(boostBudget(60)).toBe(PUSH.boostMax);
    expect(boostBudget(Number.NaN)).toBe(PUSH.boostMin);
  });

  it('spends one second of budget per second held, on the power only', () => {
    const track = makeTrack();
    const car = createCar(0, 'A', 0, track, 5, 0);
    car.speed = 30;
    car.boostLeft = 3;
    const ctx = { ...makeCtx(track, [car]), pushToPass: 'boost' as const };
    for (let i = 0; i < 60; i++) stepCar(car, held(), DT, ctx);
    expect(car.boostLeft).toBeCloseTo(2, 5);
    expect(car.push).toBe('boost');
    // Off the throttle the boost does nothing and costs nothing.
    for (let i = 0; i < 30; i++) stepCar(car, held(0), DT, ctx);
    expect(car.boostLeft).toBeCloseTo(2, 5);
    expect(car.push).toBeUndefined();
  });

  it('runs dry at zero and never below', () => {
    const track = makeTrack();
    const car = createCar(0, 'A', 0, track, 5, 0);
    car.boostLeft = 0.5;
    const ctx = { ...makeCtx(track, [car]), pushToPass: 'boost' as const };
    for (let i = 0; i < 120; i++) stepCar(car, held(), DT, ctx);
    expect(car.boostLeft).toBe(0);
    expect(car.push).toBeUndefined();
  });

  it('does nothing outside a push-to-pass race or while not allowed', () => {
    const track = makeTrack();
    const car = createCar(0, 'A', 0, track, 5, 0);
    car.boostLeft = 5;
    for (let i = 0; i < 30; i++) stepCar(car, held(), DT, makeCtx(track, [car]));
    expect(car.boostLeft).toBe(5);
    expect(car.push).toBeUndefined();
    const f = stepPush(car, held(), 1, DT, track, 'boost', false);
    expect(f).toEqual({ topSpeed: 1, accel: 1, dragCut: 0 });
    expect(car.boostLeft).toBe(5);
  });

  it('is handed out at the start of a race only, not practice, qualifying or a time trial', () => {
    const race = new RaceManager(makeTrack());
    race.pushToPass = 'boost';
    race.raceLength = { laps: 10, minutes: 0 };
    race.addCar(0, 'You', 0);
    race.addCar(100, 'AI', 1, true);
    race.startSession('race');
    expect(race.session.pushToPass).toBe('boost');
    expect(race.session.boostBudget).toBe(10);
    for (const car of race.cars) expect(car.boostLeft).toBe(10);
    race.startSession('qualifying');
    expect(race.session.pushToPass).toBeUndefined();
    expect(race.cars[0].boostLeft).toBeUndefined();
    race.timeTrial = true;
    race.startSession('practice');
    expect(race.session.pushToPass).toBeUndefined();
    race.timeTrial = false;
    race.pushToPass = 'off';
    race.startSession('race');
    expect(race.session.pushToPass).toBeUndefined();
    expect(race.snapshot().cars[0].boostLeft).toBeUndefined();
  });

  it('scales a timed race by the laps it is expected to run', () => {
    const race = new RaceManager(makeTrack());
    race.pushToPass = 'boost';
    race.raceLength = { laps: 0, minutes: 10 };
    race.addCar(0, 'You', 0);
    race.startSession('race');
    expect(race.session.boostBudget).toBeGreaterThanOrEqual(PUSH.boostMin);
    expect(race.session.boostBudget).toBeLessThanOrEqual(PUSH.boostMax);
  });
});

describe('push-to-pass: host authority', () => {
  it('a guest holding boost for ever cannot use more than its budget', () => {
    const race = new RaceManager(makeTrack());
    race.pushToPass = 'boost';
    race.raceLength = { laps: 5, minutes: 0 };
    race.addCar(0, 'Host', 0);
    const roster = new Roster();
    const guestId = roster.allocateCarId();
    roster.admit(1, guestId, { ...defaultProfile(), name: 'Guest' }, 'tab');
    race.addCar(guestId, 'Guest', 1);
    race.startSession('race');
    start(race);
    const budget = race.session.boostBudget!;
    let boosted = 0;
    for (let i = 0; i < 60 * 30; i++) {
      // The guest streams "boost held" every frame, and even sends fields it
      // has no say over: the transport keeps only the input itself.
      const msg = validateNetMessage({
        type: 'input', seq: i, throttle: 0.55, laneChangeHeld: false, horn: false, boost: true, boostLeft: 999,
      });
      expect(msg && 'boostLeft' in msg).toBe(false);
      roster.applyInput(guestId, msg as never, 0);
      race.update(DT, new Map([[guestId, roster.remoteInput(guestId)]]));
      const guest = race.getCar(guestId)!;
      if (guest.push === 'boost') boosted += DT;
      expect(guest.boostLeft!).toBeGreaterThanOrEqual(0);
    }
    expect(boosted).toBeLessThanOrEqual(budget + DT);
    expect(boosted).toBeGreaterThan(budget - 0.5);
    expect(race.getCar(guestId)!.boostLeft).toBe(0);
    expect(race.getCar(guestId)!.push).toBeUndefined();
  });

  it('validates the boost flag and the replicated push fields', () => {
    expect(validateNetMessage({ type: 'input', seq: 1, throttle: 1, boost: 'yes' })).not.toHaveProperty('boost');
    expect(validateNetMessage({ type: 'input', seq: 1, throttle: 1, boost: 1 })).not.toHaveProperty('boost');
    expect(validateNetMessage({ type: 'input', seq: 1, throttle: 1, boost: true })).toMatchObject({ boost: true });

    const race = new RaceManager(makeTrack());
    race.pushToPass = 'boost';
    race.addCar(0, 'Host', 0);
    race.startSession('race');
    const snap = race.snapshot();
    snap.cars[0].boostLeft = -5;
    (snap.cars[0] as { push?: unknown }).push = 'nitro';
    (snap.session as { boostBudget?: unknown }).boostBudget = 1e9;
    const msg = validateNetMessage({ type: 'state', snapshot: snap });
    expect(msg?.type).toBe('state');
    const out = (msg as { snapshot: typeof snap }).snapshot;
    expect(out.session.pushToPass).toBe('boost');
    expect(out.session.boostBudget).toBe(600);
    expect(out.cars[0].boostLeft).toBe(0);
    expect(out.cars[0].push).toBeUndefined();
  });

  it('releases a held boost when a guest stops streaming', () => {
    const roster = new Roster();
    const id = roster.allocateCarId();
    roster.admit(1, id, { ...defaultProfile(), name: 'G' }, 'tab');
    roster.applyInput(id, { seq: 1, throttle: 1, laneChangeHeld: false, horn: false, boost: true }, 0);
    expect(roster.remoteInput(id).boost).toBe(true);
    roster.decayStaleInputs(60_000);
    expect(roster.remoteInput(id).boost).toBe(false);
  });
});

describe('push-to-pass: DRS zones', () => {
  it('every built-in circuit gets at least one zone on a straight', () => {
    // Willowmere Esses is built to have no straight: its only one is the pit
    // straight, covered by the grid, lane changers and the pit branch.
    const noStraight = new Set(['Willowmere Esses']);
    for (const map of BUILTIN_MAPS) {
      const track = new TrackModel(map);
      const zones = drsZones(track);
      expect(zones.length, map.name).toBeGreaterThanOrEqual(noStraight.has(map.name) ? 0 : 1);
      for (const z of zones) {
        expect(z.length, map.name).toBeGreaterThanOrEqual(PUSH.minZone);
        // The zone itself is straight, or at most a gentle flat-out kink.
        for (let d = 0; d <= z.length; d += 2) {
          expect(Math.abs(track.curvatureAt(track.wrapS(z.startS + d))), `${map.name} @${d}`)
            .toBeLessThan(PUSH.kinkCurvature * 1.2);
        }
        // Detection comes before the zone opens.
        const lead = track.forwardDistance(z.detectS, z.startS);
        expect(lead, map.name).toBeGreaterThan(5);
        expect(lead, map.name).toBeLessThan(PUSH.detectionLead + 61);
        // No line is painted over a lane changer, a pit branch or the grid.
        for (const s of [z.detectS, z.startS, z.endS]) {
          expect(paintClear(track, track.wrapS(s - 1), 1), `${map.name} line @${s.toFixed(1)}`).toBe(true);
        }
        expect(drsZoneAt(track, track.wrapS(z.startS + z.length / 2))).toBe(z);
        expect(drsZoneAt(track, track.wrapS(z.startS - 3))).not.toBe(z);
      }
    }
  });

  it('is cached per track', () => {
    const track = makeTrack();
    expect(drsZones(track)).toBe(drsZones(track));
  });
});

describe('push-to-pass: DRS eligibility', () => {
  /** Two cars cross the first detection line `gap` seconds apart. */
  function cross(gap: number, lap = 2, enabled = true) {
    const { track, zone } = firstZone();
    const lead = createCar(0, 'Lead', 0, track, track.wrapS(zone.detectS - 1), 0);
    const chase = createCar(1, 'Chase', 1, track, track.wrapS(zone.detectS - 1 - gap * 40), 1);
    for (const c of [lead, chase]) { c.lap = lap; c.speed = 40; c.prevS = c.s; }
    const det = new DrsDetector();
    let time = 0;
    for (let i = 0; i < 60 * (gap + 1); i++) {
      time += DT;
      for (const c of [lead, chase]) {
        c.prevS = c.s;
        c.s = track.wrapS(c.s + 40 * DT);
      }
      det.update([lead, chase], track, time, DT, enabled);
    }
    return { lead, chase };
  }

  it('arms a car that crosses detection within a second of the car ahead', () => {
    const { lead, chase } = cross(0.8);
    expect(chase.drsArmed).toBe(true);
    expect(lead.drsArmed).toBe(false);
  });

  it('does not arm a car further back', () => {
    expect(cross(1.3).chase.drsArmed).toBe(false);
  });

  it('is off on the opening lap and when disabled (safety car)', () => {
    expect(cross(0.5, 1).chase.drsArmed).toBe(false);
    expect(cross(0.5, 3, false).chase.drsArmed).toBe(false);
  });

  it('opens only inside the zone, and an eligibility ends with the zone', () => {
    const { track, zone } = firstZone();
    const car = createCar(0, 'A', 0, track, track.wrapS(zone.startS - 5), 0);
    car.drsArmed = true;
    expect(stepPush(car, held(), 1, DT, track, 'drs', true).dragCut).toBe(0);
    car.s = track.wrapS(zone.startS + 5);
    const open = stepPush(car, held(), 1, DT, track, 'drs', true);
    expect(open.dragCut).toBe(PUSH.drsDragCut);
    expect(car.push).toBe('drs');
    // Without the control held it stays shut.
    expect(stepPush(car, held(1, false), 1, DT, track, 'drs', true).dragCut).toBe(0);
    car.s = track.wrapS(zone.endS + 5);
    stepPush(car, held(), 1, DT, track, 'drs', true);
    expect(car.drsArmed).toBe(false);
    expect(car.push).toBeUndefined();
  });

  it('a DRS race arms a chasing car through the race manager', () => {
    const track = new TrackModel(BUILTIN_MAPS[0]);
    const race = new RaceManager(track);
    race.pushToPass = 'drs';
    race.addCar(0, 'A', 0);
    race.addCar(1, 'B', 1);
    race.startSession('race');
    start(race);
    const zone = drsZones(track)[0];
    const [a, b] = race.cars;
    a.s = track.wrapS(zone.detectS - 3); a.lane = 0; a.lateral = track.laneOffset(0);
    b.s = track.wrapS(zone.detectS - 30); b.lane = 1; b.lateral = track.laneOffset(1);
    for (const c of [a, b]) { c.lap = 2; c.speed = 40; c.prevS = c.s; }
    let opened = false;
    for (let i = 0; i < 180; i++) {
      // Flat out where the road allows it: held down through a bend, a car
      // slides off long before the zone.
      const drive = (c: CarState) => held(c.speed > track.cornerSpeedLimit(track.wrapS(c.s + 8)) ? 0 : 1);
      race.update(DT, new Map([[1, drive(b)], [0, drive(a)]]));
      if (b.push === 'drs') opened = true;
    }
    expect(opened).toBe(true);
    expect(race.session.pushToPass).toBe('drs');
  });
});

describe('push-to-pass: balance', () => {
  it('boost gains time over a straight', () => {
    const { track, zone } = firstZone();
    const time = (boost: boolean) => {
      const car = createCar(0, 'A', 0, track, zone.startS, 0);
      car.speed = 40;
      car.boostLeft = 20;
      const ctx = { ...makeCtx(track, [car]), pushToPass: 'boost' as const };
      let t = 0;
      let run = 0;
      while (run < zone.length) {
        const before = car.s;
        stepCar(car, held(1, boost), DT, ctx);
        run += track.forwardDistance(before, car.s);
        t += DT;
      }
      return t;
    };
    const plain = time(false);
    const boosted = time(true);
    expect(boosted).toBeLessThan(plain - 0.05);
  });

  it('DRS gains time over a straight too', () => {
    const { track, zone } = firstZone();
    const time = (open: boolean) => {
      const car = createCar(0, 'A', 0, track, zone.startS, 0);
      car.speed = 45;
      car.drsArmed = open;
      const ctx = { ...makeCtx(track, [car]), pushToPass: 'drs' as const };
      let t = 0;
      let run = 0;
      while (run < zone.length - 2) {
        const before = car.s;
        stepCar(car, held(1, true), DT, ctx);
        run += track.forwardDistance(before, car.s);
        t += DT;
      }
      return t;
    };
    expect(time(true)).toBeLessThan(time(false) - 0.02);
  });

  it('holding boost flat out into a tight corner deslots; the planned line does not', () => {
    const track = makeTrack();
    // The fastest point of the main straight, heading for the hairpin.
    const k = (s: number) => Math.abs(track.curvatureAt(s));
    let cornerS = 0;
    for (let s = 0; s < track.length; s += 1) if (k(s) > k(cornerS)) cornerS = s;
    const entry = track.wrapS(cornerS - 120);
    const run = (drive: (car: CarState) => CarInput) => {
      const car = createCar(0, 'A', 0, track, entry, 0);
      car.speed = 30;
      car.boostLeft = 20;
      const ctx = { ...makeCtx(track, [car]), pushToPass: 'boost' as const };
      for (let i = 0; i < 60 * 6 && !car.deslotted; i++) stepCar(car, drive(car), DT, ctx);
      return car;
    };
    expect(run(() => held(1, true)).deslotted).toBe(true);
    Math.random = () => 0.5;
    const ai = new AIDriver(0, 'hard');
    const session = { type: 'race' as const, totalLaps: 10, pushToPass: 'boost' as const, boostBudget: 20 };
    expect(run((car) => ai.update(car, track, [car], DT, session)).deslotted).toBe(false);
  });
});

describe('push-to-pass: AI', () => {
  function lap(pushToPass: 'boost' | 'drs', setup?: (car: CarState) => void) {
    Math.random = () => 0.5;
    const track = makeTrack();
    const car = createCar(0, 'AI', 0, track, 0, 0, true);
    car.boostLeft = 10;
    car.lap = 2;
    setup?.(car);
    const ai = new AIDriver(0, 'hard');
    const session = { type: 'race' as const, totalLaps: 10, pushToPass, boostBudget: 10 };
    const ctx = { ...makeCtx(track, [car]), pushToPass };
    const boostAt: number[] = [];
    for (let i = 0; i < 60 * 30; i++) {
      const input = ai.update(car, track, [car], DT, session);
      if (input.boost) boostAt.push(car.s);
      stepCar(car, input, DT, ctx);
    }
    return { track, car, boostAt };
  }

  it('boosts on the straights, lets go before the corners and never deslots', () => {
    const { track, car, boostAt } = lap('boost');
    expect(car.deslotted).toBe(false);
    expect(car.boostLeft!).toBeLessThan(10);
    expect(boostAt.length).toBeGreaterThan(30);
    // Never with a corner close ahead.
    for (const s of boostAt) {
      expect(Math.abs(track.curvatureAt(track.wrapS(s + 5)))).toBeLessThan(0.03);
    }
  });

  it('saves its boost when it is behind schedule and nobody is near', () => {
    // Lap 2 of 10 with only 2 s left: keep it for later.
    const { car, boostAt } = lap('boost', (c) => { c.boostLeft = 2; });
    expect(boostAt.length).toBe(0);
    expect(car.boostLeft).toBe(2);
  });

  it('attacks with boost when a car is just ahead', () => {
    Math.random = () => 0.5;
    const { track, zone } = firstZone();
    const car = createCar(0, 'AI', 0, track, zone.startS, 0, true);
    const rival = createCar(1, 'R', 1, track, track.wrapS(zone.startS + 12), 1);
    car.boostLeft = 1; car.speed = 40; rival.speed = 40; car.lap = 2;
    const ai = new AIDriver(0, 'hard');
    const input = ai.update(car, track, [car, rival], DT, { type: 'race', totalLaps: 10, pushToPass: 'boost', boostBudget: 10 });
    expect(input.boost).toBe(true);
  });

  it('opens DRS when eligible in a zone, never otherwise', () => {
    Math.random = () => 0.5;
    const { track, zone } = firstZone();
    const car = createCar(0, 'AI', 0, track, track.wrapS(zone.startS + 2), 0, true);
    car.speed = 40;
    const ai = new AIDriver(0, 'hard');
    const session = { type: 'race' as const, totalLaps: 10, pushToPass: 'drs' as const };
    car.drsArmed = true;
    expect(ai.update(car, track, [car], DT, session).boost).toBe(true);
    car.drsArmed = false;
    expect(ai.update(car, track, [car], DT, session).boost).toBe(false);
    // No push outside a race.
    car.drsArmed = true;
    expect(ai.update(car, track, [car], DT, { ...session, type: 'practice' }).boost).toBe(false);
  });
});

describe('push-to-pass: hooks', () => {
  const car = (id: number, position: number, push?: 'boost' | 'drs'): PushTrackedCar => ({
    id, position, push, inPit: false, deslotted: false, finished: false,
  });

  it('reports a use when a push starts and an overtake made while pushing', () => {
    const tracker = new PushToPassTracker();
    const uses: string[] = [];
    const passes: string[] = [];
    tracker.hooks.onUse((e) => uses.push(`${e.carId}:${e.kind}`));
    const off = tracker.hooks.onOvertake((e) => passes.push(`${e.carId}>${e.passedId}:${e.kind}`));
    tracker.update([car(0, 1), car(1, 2)], 1);
    tracker.update([car(0, 1), car(1, 2, 'boost')], 2);
    tracker.update([car(0, 1), car(1, 2, 'boost')], 3);
    expect(uses).toEqual(['1:boost']);
    tracker.update([car(0, 2), car(1, 1, 'boost')], 4);
    expect(passes).toEqual(['1>0:boost']);
    // A pass long after the boost does not count.
    tracker.update([car(0, 2), car(1, 1)], 5);
    tracker.update([car(0, 1), car(1, 2)], 6);
    tracker.update([car(0, 2), car(1, 1)], 10);
    expect(passes).toEqual(['1>0:boost']);
    off();
    tracker.update([car(0, 1), car(1, 2, 'drs')], 11);
    tracker.update([car(0, 2), car(1, 1, 'drs')], 12);
    expect(passes).toEqual(['1>0:boost']);
    expect(uses).toEqual(['1:boost', '1:drs']);
  });

  it('does not count passing a car in the pits', () => {
    const tracker = new PushToPassTracker();
    const passes: number[] = [];
    tracker.hooks.onOvertake((e) => passes.push(e.passedId));
    tracker.update([car(0, 1), car(1, 2, 'boost')], 1);
    tracker.update([{ ...car(0, 2), inPit: true }, car(1, 1, 'boost')], 2);
    expect(passes).toEqual([]);
  });
});

describe('push-to-pass: HUD and settings', () => {
  it('shows the meter only in push-to-pass races', () => {
    const session = { type: 'race' as const, phase: 'running' as const, pushToPass: 'boost' as const, boostBudget: 8 };
    const info = pushHudInfo(session, { boostLeft: 3.24, lap: 2 }, { inZone: false, enabled: true });
    expect(info).toMatchObject({ mode: 'boost', left: 3.24, budget: 8 });
    expect(pushMeterText(info!)).toEqual(['BOOST', '3.2 s', 'ready']);
    expect(pushHudInfo({ ...session, pushToPass: undefined }, { lap: 2 }, { inZone: false, enabled: true })).toBeNull();
    const drs = pushHudInfo({ ...session, pushToPass: 'drs' }, { drsArmed: true, lap: 3 }, { inZone: true, enabled: true })!;
    expect(pushMeterText(drs)[1]).toBe('HOLD BOOST');
    expect(pushTowerTag({ push: 'boost' }, 'boost')).toContain('BOOST');
    expect(pushTowerTag({}, undefined)).toBe('');
  });

  it('raises the DRS flag while the flap is open or the car may open it', () => {
    const session = { type: 'race' as const, phase: 'running' as const, pushToPass: 'drs' as const };
    const at = (car: { drsArmed?: boolean; push?: 'drs' }, inZone: boolean, enabled = true) =>
      drsFlagState(pushHudInfo(session, { lap: 3, ...car }, { inZone, enabled }));
    expect(at({ drsArmed: true, push: 'drs' }, true)).toBe('open');
    expect(at({ drsArmed: true }, true)).toBe('zone');
    expect(at({ drsArmed: true }, false)).toBeNull();
    expect(at({}, true)).toBeNull();
    expect(at({ drsArmed: true }, true, false)).toBeNull();
    // Boost races never show the DRS flag.
    expect(drsFlagState(pushHudInfo({ ...session, pushToPass: 'boost' }, { push: 'boost', lap: 3 }, { inZone: true, enabled: true }))).toBeNull();
  });

  it('defaults push-to-pass off and keeps only known values', () => {
    expect(defaultSettings().pushToPass).toBe('off');
    expect(sanitizeSettings({ pushToPass: 'drs' }).pushToPass).toBe('drs');
    expect(sanitizeSettings({ pushToPass: 'nitro' }).pushToPass).toBe('off');
  });

  it('binds boost to Shift (P2: down arrow) and keeps it off keys saved for other actions', () => {
    const d = defaultSettings();
    expect(d.keys.boost).toEqual(['shift']);
    expect(d.keys2.boost).toEqual(['arrowdown']);
    // Keys saved before push-to-pass existed, with Shift already on throttle.
    const old = sanitizeSettings({ keys: { throttle: ['shift'], lane: ['l'], horn: ['h'] } });
    expect(old.keys.throttle).toEqual(['shift']);
    expect(old.keys.boost).toEqual([]);
    const rebound = sanitizeSettings({ keys: { throttle: ['w'], lane: ['l'], horn: ['h'], boost: ['b'] } });
    expect(rebound.keys.boost).toEqual(['b']);
  });
});
