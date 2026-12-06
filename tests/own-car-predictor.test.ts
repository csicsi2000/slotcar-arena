import { describe, expect, it } from 'vitest';
import { OwnCarPredictor } from '../src/net/OwnCarPredictor';
import { makeTrack, disableDeslots } from './helpers';
import { emptyInput, type CarInput, type CarVisual, type RaceSnapshot, type SafetyCarState } from '../src/core/types';

const track = makeTrack();

function car(partial: Partial<CarVisual> & { id: number; s: number }): CarVisual {
  return {
    name: 'Guest', colorIndex: 3, lateral: 0, speed: 0, inPit: false, deslotted: false,
    world: { x: 0, z: 0 }, worldY: 0, falling: false, worldAngle: 0, gripLoad: 0,
    lane: 0, lap: 1, position: 2, bestLap: 0, lastLap: 0, laps: [], penalties: 0,
    wear: 0, slide: 0, finished: false, fuel: 1, pitRequest: false, pitTimer: 0,
    yawOffset: 0, jumpStart: false, ...partial,
  };
}

function safety(): SafetyCarState {
  return {
    active: false, speed: 0, duration: 0, remaining: 0, reason: '', spotS: 0,
    deploying: false, lateral: 0, phase: 'parked', enabled: true,
  };
}

function snap(
  own: CarVisual,
  phase: 'countdown' | 'running' | 'finished' = 'running',
  type: 'practice' | 'race' = 'practice',
  t = 0,
): RaceSnapshot {
  return {
    t, cars: [own], safety: safety(),
    session: {
      type, phase, countdown: 0, clock: 0, timeLimit: 75,
      totalLaps: 0, results: [], startTime: 0,
    },
    events: [], grid: [], mapId: 'test_oval',
    weekend: { active: false, stage: null, readyCarIds: [], humanCarIds: [], autoIn: null },
  };
}

function input(partial: Partial<CarInput> = {}): CarInput {
  return { ...emptyInput(), ...partial };
}

/** Advance the wall clock and step the ghost, returning its latest visual. */
function drive(
  p: OwnCarPredictor,
  own: CarVisual,
  frames: number,
  inp: CarInput,
  phase: Parameters<typeof snap>[1] = 'running',
  type: Parameters<typeof snap>[2] = 'practice',
  startWallMs = 1033,
): CarVisual | null {
  let view: CarVisual | null = null;
  for (let i = 0; i < frames; i++) {
    view = p.update(0.016, inp, snap(own, phase, type), track, startWallMs + i * 16);
  }
  return view;
}

describe('OwnCarPredictor', () => {
  it('predicts motion from live input at full frame rate', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    const own = car({ id: 2, s: 10, speed: 8 });
    p.reconcile(own, track, 1000);
    const view = drive(p, own, 20, input({ throttle: 1 }))!;
    expect(view.speed).toBeGreaterThan(8);
    expect(view.s).toBeGreaterThan(10);
    // The rendered car is the guest's own prediction, not the stale snapshot.
    expect(view.id).toBe(2);
  });

  it('answers nothing before the session lets cars drive', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    const own = car({ id: 2, s: 10 });
    p.reconcile(own, track, 1000);
    const practice = drive(p, own, 10, input({ throttle: 1 }), 'countdown', 'practice')!;
    expect(practice.speed).toBe(0);
    expect(practice.s).toBe(10);
    // At the race lights creeping is legal, so the same input does move.
    const race = drive(p, car({ id: 2, s: 10 }), 10, input({ throttle: 1 }), 'countdown', 'race')!;
    expect(race.speed).toBeGreaterThan(0);
  });

  it('eases small disagreement with host truth instead of snapping', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    p.reconcile(car({ id: 2, s: 10, speed: 6 }), track, 1000);
    // The host is half a metre ahead of the prediction.
    p.reconcile(car({ id: 2, s: 10.5, speed: 6 }), track, 1033);
    const view = p.update(0, input(), snap(car({ id: 2, s: 10.5, speed: 6 })), track, 1050)!;
    expect(view.s).toBeGreaterThan(10);
    expect(view.s).toBeLessThan(10.5);
    // Repeated reconciles converge onto host truth.
    for (let i = 0; i < 30; i++) {
      p.reconcile(car({ id: 2, s: 10.5, speed: 6 }), track, 1066 + i * 33);
    }
    const settled = p.update(0, input(), snap(car({ id: 2, s: 10.5, speed: 6 })), track, 2100)!;
    expect(settled.s).toBeCloseTo(10.5, 2);
  });

  it('blends toward the host pace when it is held back', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    // The ghost runs at 20 m/s into a car the host will not let it pass.
    p.reconcile(car({ id: 2, s: 10, speed: 20 }), track, 1000);
    for (let i = 0; i < 5; i++) {
      p.reconcile(car({ id: 2, s: 10, speed: 0 }), track, 1000 + i * 33);
    }
    const view = p.update(0, input(), snap(car({ id: 2, s: 10, speed: 0 })), track, 1200)!;
    // Far toward the host's standstill, without a teleport of position.
    expect(view.speed).toBeLessThan(10);
  });

  it('snaps to host truth on teleports and lanes the ghost never took', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    p.reconcile(car({ id: 2, s: 10, speed: 12 }), track, 1000);
    // A marshal respawn or grid reset: outright adoption, no glide.
    p.reconcile(car({ id: 2, s: 40, speed: 12 }), track, 1033);
    let view = p.update(0, input(), snap(car({ id: 2, s: 40, speed: 12 })), track, 1050)!;
    expect(view.s).toBe(40);
    // The host settled into the other lane (a zone the ghost missed).
    p.reconcile(car({ id: 2, s: 40, speed: 12, lane: 1 }), track, 1066);
    view = p.update(0, input(), snap(car({ id: 2, s: 40, speed: 12, lane: 1 })), track, 1080)!;
    expect(view.lane).toBe(1);
  });

  it('hands the deslotted flight to the host view, then reseeds at reslot', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    p.reconcile(car({ id: 2, s: 10, speed: 12 }), track, 1000);
    // Host says the car is off: prediction stands aside.
    p.reconcile(car({ id: 2, s: 11, speed: 0, deslotted: true }), track, 1033);
    expect(p.update(0.016, input(), snap(car({ id: 2, s: 11, speed: 0, deslotted: true })), track, 1050)).toBeNull();
    // The marshal puts it back: prediction takes over from host truth.
    p.reconcile(car({ id: 2, s: 11, speed: 0 }), track, 1100);
    const view = p.update(0.016, input(), snap(car({ id: 2, s: 11, speed: 0 })), track, 1120)!;
    expect(view.s).toBe(11);
    expect(view.deslotted).toBe(false);
  });

  it('re-runs a pit branch the host started without the ghost', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    p.reconcile(car({ id: 2, s: 10, speed: 10 }), track, 1000);
    // The host armed the box; the ghost never saw the entry line.
    p.reconcile(car({ id: 2, s: 10.4, speed: 10, inPit: true }), track, 1033);
    const view = p.update(0, input(), snap(car({ id: 2, s: 10.4, speed: 10, inPit: true })), track, 1050)!;
    expect(view.inPit).toBe(true);
    expect(view.lane).toBe(0);
  });

  it('steps aside while snapshots go stale', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    p.reconcile(car({ id: 2, s: 10, speed: 12 }), track, 1000);
    const fresh = p.update(0.016, input(), snap(car({ id: 2, s: 10, speed: 12 })), track, 1400);
    expect(fresh).not.toBeNull();
    // Half a second without host truth (host menu, hiccup): no guessing.
    const stale = p.update(0.016, input(), snap(car({ id: 2, s: 10, speed: 12 })), track, 1600);
    expect(stale).toBeNull();
  });

  it('keeps host-owned bookkeeping on the rendered visual', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    p.reconcile(car({ id: 2, s: 10, speed: 12, lap: 4, name: 'Guest', wear: 0.3, fuel: 0.5 }), track, 1000);
    const view = p.update(0.016, input(), snap(car({
      id: 2, s: 10, speed: 12, lap: 4, name: 'Guest', wear: 0.3, fuel: 0.5,
    })), track, 1020)!;
    expect(view.lap).toBe(4);
    expect(view.name).toBe('Guest');
    expect(view.wear).toBeCloseTo(0.3, 3);
    expect(view.fuel).toBeCloseTo(0.5, 3);
  });

  it('predicts nothing until a car is assigned and seen', () => {
    const p = new OwnCarPredictor();
    expect(p.update(0.016, input(), snap(car({ id: 2, s: 10 })), track, 1000)).toBeNull();
    p.clear();
    p.reconcile(car({ id: 2, s: 10 }), track, 1000);
    expect(p.update(0.016, input(), snap(car({ id: 2, s: 10 })), track, 1020)).not.toBeNull();
    p.clear();
    expect(p.update(0.016, input(), snap(car({ id: 2, s: 10 })), track, 1040)).toBeNull();
  });

  it('never drives into the car it follows, as that car is drawn', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    const own = car({ id: 2, s: 10, speed: 20 });
    p.reconcile(own, track, 1000);
    // A slower car just ahead in the same lane, as the interpolated view shows it.
    const ahead = car({ id: 5, s: 15, speed: 5 });
    let view: CarVisual | null = null;
    for (let i = 0; i < 40; i++) {
      ahead.s += 5 * 0.016;
      view = p.update(0.016, input({ throttle: 1 }), snap(own), track, 1010 + i * 10, [own, ahead]);
      expect(track.forwardDistance(view!.s, ahead.s)).toBeGreaterThanOrEqual(4.2 - 1e-6);
    }
    expect(view!.speed).toBeLessThanOrEqual(5 + 1e-6);
  });

  it('ignores cars in the other lane', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    const own = car({ id: 2, s: 10, speed: 20 });
    p.reconcile(own, track, 1000);
    const beside = car({ id: 5, s: 12, speed: 0, lateral: 3, lane: 1 });
    const view = p.update(0.016, input({ throttle: 1 }), snap(own), track, 1010, [own, beside])!;
    expect(view.s).toBeGreaterThan(10);
    expect(view.speed).toBeGreaterThan(19);
  });
});

describe('OwnCarPredictor smoothing', () => {
  /** Drive one frame with input sequence `seq`, as Game does. */
  function step(p: OwnCarPredictor, own: CarVisual, wallMs: number, seq: number, inp = input()): CarVisual {
    return p.update(0.016, inp, snap(own), track, wallMs, [own], seq)!;
  }

  it('resumes a branch mid-way instead of restarting it', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    const lat0 = track.laneOffset(0);
    const lat1 = track.laneOffset(1);
    const mid = (lat0 + lat1) / 2;
    p.reconcile(car({ id: 2, s: 20, speed: 10, lane: 0, targetLane: 1, laneT: 0.5, lateral: mid }), track, 1000);
    const view = step(p, car({ id: 2, s: 20, speed: 10 }), 1010, 1);
    // Still part-way across, moving toward lane 1 — not back at lane 0.
    expect(Math.abs(view.lateral - lat0)).toBeGreaterThan(Math.abs(lat1 - lat0) * 0.4);
    expect(view.targetLane).toBe(1);
  });

  it('adopts a replayed correction without moving the drawn car', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    p.reconcile(car({ id: 2, s: 10, speed: 12, ack: 0 }), track, 1000);
    let view: CarVisual | null = null;
    for (let i = 1; i <= 6; i++) view = step(p, car({ id: 2, s: 10, speed: 12 }), 1000 + i * 16, i);
    const before = view!;
    // The host acknowledges frame 3 with the car 1 m behind where the ghost
    // had it: the physics corrects, the picture does not jump.
    p.reconcile(car({ id: 2, s: 10 + 12 * 0.016 * 3 - 1, speed: 12, ack: 3 }), track, 1100);
    const after = p.update(0, input(), snap(car({ id: 2, s: 10, speed: 12 })), track, 1100, [], -1)!;
    expect(Math.abs(track.signedDistance(before.s, after.s))).toBeLessThan(0.05);
    // ...and the correction fades out within a few tenths of a second.
    for (let i = 0; i < 40; i++) p.update(0.016, input(), snap(car({ id: 2, s: 10, speed: 12 })), track, 1110 + i * 10, [], -1);
    expect(Math.abs((p as unknown as { visS: number }).visS)).toBeLessThan(0.01);
  });

  it('glides across when the host settled into a lane the ghost missed', () => {
    disableDeslots();
    const p = new OwnCarPredictor();
    const lat0 = track.laneOffset(0);
    const lat1 = track.laneOffset(1);
    p.reconcile(car({ id: 2, s: 30, speed: 12, lane: 0, lateral: lat0, ack: 0 }), track, 1000);
    step(p, car({ id: 2, s: 30, speed: 12 }), 1016, 1);
    p.reconcile(car({ id: 2, s: 30.2, speed: 12, lane: 1, targetLane: 1, laneT: 0, lateral: lat1, ack: 1 }), track, 1033);
    const first = p.update(0.016, input(), snap(car({ id: 2, s: 30, speed: 12 })), track, 1040, [], -1)!;
    expect(first.lane).toBe(1);
    // Drawn near where it was, not teleported onto lane 1.
    expect(Math.abs(first.lateral - lat0)).toBeLessThan(Math.abs(lat1 - lat0) * 0.3);
    let view = first;
    for (let i = 0; i < 40; i++) view = p.update(0.016, input(), snap(car({ id: 2, s: 30, speed: 12 })), track, 1050 + i * 10, [], -1)!;
    expect(view.lateral).toBeCloseTo(lat1, 2);
  });
});
