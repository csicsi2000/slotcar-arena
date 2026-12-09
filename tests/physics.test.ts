import { beforeEach, describe, expect, it } from 'vitest';
import { BASE_GRIP, emptyInput } from '../src/core/types';
import {
  createCar, deslot, gripAvailable, gripDemand, PHYSICS, resolveCarContacts, shoveLimit, stepCar,
} from '../src/physics/CarPhysics';
import { branchProfile, LANE_CHANGE_LENGTH, TrackModel } from '../src/track/TrackModel';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { disableDeslots, makeCtx, makeTrack, testMap } from './helpers';

beforeEach(() => disableDeslots());

const input = (overrides: Partial<ReturnType<typeof emptyInput>> = {}) => ({
  ...emptyInput(), ...overrides,
});

describe('lane changes', () => {
  it('switches lanes at the next marker while the button is held', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones[0];
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 3), 0);
    car.speed = 10;
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 60; i++) stepCar(car, input({ laneChangeHeld: true, throttle: 0.4 }), 0.02, ctx);
    expect(car.lane).toBe(1);
  });

  it('remembers a short press until the marker is reached', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones[0];
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 2), 0);
    car.speed = 12;
    const ctx = makeCtx(track, [car]);
    stepCar(car, input({ laneChangeHeld: true, throttle: 0.3 }), 0.02, ctx);
    for (let i = 0; i < 60; i++) stepCar(car, input({ throttle: 0.3 }), 0.02, ctx);
    expect(car.lane).toBe(1);
  });

  it('refuses to change into a lane occupied at the marker', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones[0];
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 3), 0);
    car.speed = 10;
    const rival = createCar(1, 'P2', 1, track, zone.s, 1);
    rival.speed = 10;
    const ctx = makeCtx(track, [car, rival]);
    for (let i = 0; i < 60; i++) {
      stepCar(car, input({ laneChangeHeld: true }), 0.02, ctx);
      stepCar(rival, input(), 0.02, ctx);
    }
    expect(car.lane).toBe(0);
  });

  it('honours one-way markers', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones.find((z) => z.dir === -1)!;
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 3), 0);
    car.speed = 10;
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 60; i++) stepCar(car, input({ laneChangeHeld: true }), 0.02, ctx);
    expect(car.lane).toBe(0);
  });
});

describe('box / pit lane', () => {
  it('turns into the box lane at the pit entry line when requested', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitEntryS - 6), track.roadEdgeLane);
    car.speed = 10;
    // A rival alongside in the adjacent road lane must not block pit entry.
    const rival = createCar(1, 'P2', 1, track, track.wrapS(track.pitEntryS - 6), 0);
    rival.speed = 10;
    const ctx = makeCtx(track, [car, rival]);
    stepCar(car, input({ pitToggle: true, throttle: 0.3 }), 0.02, ctx);
    expect(car.pitRequest).toBe(true);
    // Not before the line.
    expect(car.targetLane).toBe(track.roadEdgeLane);
    let entered = false;
    for (let i = 0; i < 80 && !entered; i++) {
      stepCar(car, input({ throttle: 0.3 }), 0.02, ctx);
      entered = car.targetLane === track.pitLane;
    }
    expect(entered).toBe(true);
    expect(car.inPit).toBe(true);
    // The branch starts exactly at the painted line.
    expect(track.forwardDistance(track.pitEntryS, car.s)).toBeLessThan(1);
  });

  it('enters the box with the lane-change control and no pit button', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitEntryS - 6), track.roadEdgeLane);
    car.speed = 10;
    const ctx = makeCtx(track, [car]);
    let entered = false;
    for (let i = 0; i < 80 && !entered; i++) {
      stepCar(car, input({ laneChangeHeld: true, throttle: 0.3 }), 0.02, ctx);
      entered = car.targetLane === track.pitLane;
    }
    expect(entered).toBe(true);
    expect(car.inPit).toBe(true);
    expect(track.forwardDistance(track.pitEntryS, car.s)).toBeLessThan(1);
  });

  it('enters the box from the inner lane too', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitEntryS - 6), 0);
    car.speed = 10;
    const ctx = makeCtx(track, [car]);
    let entered = false;
    for (let i = 0; i < 80 && !entered; i++) {
      stepCar(car, input({ laneChangeHeld: true, throttle: 0.3 }), 0.02, ctx);
      entered = car.targetLane === track.pitLane;
    }
    expect(entered).toBe(true);
    expect(car.inPit).toBe(true);
    // The branch still starts exactly at the painted line.
    expect(track.forwardDistance(track.pitEntryS, car.s)).toBeLessThan(1);
  });

  it('is never locked out of the box by a car already in the pit lane', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitEntryS - 6), 0);
    car.speed = 10;
    // A rival in the box lane right by the mouth must not block the door.
    const rival = createCar(1, 'P2', 1, track, track.wrapS(track.pitEntryS + 2), track.pitLane);
    rival.speed = 8;
    const ctx = makeCtx(track, [car, rival]);
    let entered = false;
    for (let i = 0; i < 80 && !entered; i++) {
      stepCar(car, input({ laneChangeHeld: true, throttle: 0.3 }), 0.02, ctx);
      stepCar(rival, input({ throttle: 0.4 }), 0.02, ctx);
      entered = car.targetLane === track.pitLane;
    }
    expect(entered).toBe(true);
    expect(car.inPit).toBe(true);
  });

  it('merges back into the outer road lane automatically at the end', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitExitS - 4), track.pitLane);
    car.speed = 12;
    car.serviced = true;
    const ctx = makeCtx(track, [car]);
    let merged = false;
    for (let i = 0; i < 200; i++) {
      stepCar(car, input({ throttle: 0.4 }), 0.02, ctx);
      if (car.lane === track.roadEdgeLane && !car.inPit) { merged = true; break; }
    }
    expect(merged).toBe(true);
  });

  it('holds at the pit exit until the road lane is clear of traffic', () => {
    const track = makeTrack();
    const edge = track.roadEdgeLane;
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitExitS - 12), track.pitLane);
    car.speed = 12;
    car.serviced = true;
    // A rival in the outer lane, closing on the exit at racing speed.
    const rival = createCar(1, 'P2', 1, track, track.wrapS(track.pitExitS - 30), edge);
    rival.speed = 22;
    const ctx = makeCtx(track, [car, rival]);
    let heldWhileRivalNear = true;
    let merged = false;
    for (let i = 0; i < 500 && !merged; i++) {
      stepCar(rival, input({ throttle: 0.9 }), 0.02, ctx);
      stepCar(car, input({ throttle: 0.6 }), 0.02, ctx);
      const rivalGap = track.signedDistance(track.pitExitS, rival.s);
      // Never past the exit line (or merging) while the rival is near the merge.
      if (rivalGap < PHYSICS.carLength + 2 && (car.targetLane === edge || !track.inPitZone(car.s))) {
        heldWhileRivalNear = false;
      }
      merged = car.lane === edge && !car.inPit;
    }
    expect(heldWhileRivalNear).toBe(true);
    expect(merged).toBe(true);
  });

  it('stops at the box to refuel and change tyres', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitBoxS - 20), track.pitLane);
    car.speed = 15;
    car.fuel = 0.1;
    car.wear = 0.6;
    const ctx = makeCtx(track, [car]);
    let stopped = false;
    for (let i = 0; i < 1200 && !car.serviced; i++) {
      stepCar(car, input({ throttle: 1 }), 0.02, ctx);
      if (car.pitTimer > 0) {
        stopped = true;
        expect(car.speed).toBe(0);
        expect(Math.abs(track.signedDistance(car.s, track.pitBoxS))).toBeLessThan(1);
      }
    }
    expect(stopped).toBe(true);
    expect(car.serviced).toBe(true);
    expect(car.fuel).toBe(1);
    expect(car.wear).toBe(0);
    for (let i = 0; i < 30; i++) stepCar(car, input({ throttle: 1 }), 0.02, ctx);
    expect(car.speed).toBeGreaterThan(0);
  });

  it('drives itself through the box lane with no throttle held', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitBoxS - 20), track.pitLane);
    car.speed = 0;
    car.fuel = 0.5;
    const ctx = makeCtx(track, [car]);
    let stopped = false;
    let merged = false;
    for (let i = 0; i < 1500 && !merged; i++) {
      stepCar(car, input({ throttle: 0 }), 0.02, ctx);
      if (car.pitTimer > 0) stopped = true;
      merged = stopped && car.pitTimer <= 0 && !car.inPit;
    }
    expect(stopped).toBe(true);
    expect(merged).toBe(true);
  });

  it('burns fuel and limits power on an empty tank', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 10, 0);
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 300; i++) stepCar(car, input({ throttle: 1 }), 0.02, ctx);
    expect(car.fuel).toBeLessThan(1);
    const empty = createCar(1, 'Empty', 1, track, 10, 1);
    empty.fuel = 0;
    const full = createCar(2, 'Full', 2, track, 10, 0);
    const ctx2 = makeCtx(track, [empty, full]);
    for (let i = 0; i < 100; i++) {
      stepCar(empty, input({ throttle: 1 }), 0.02, ctx2);
      stepCar(full, input({ throttle: 1 }), 0.02, ctx2);
    }
    expect(empty.speed).toBeLessThan(full.speed * 0.6);
  });

  it('scales acceleration with the analog throttle', () => {
    const track = makeTrack();
    const low = createCar(0, 'Low', 0, track, 10, 0);
    const high = createCar(1, 'High', 1, track, 10, 1);
    const ctx = makeCtx(track, [low, high]);
    for (let i = 0; i < 25; i++) {
      stepCar(low, input({ throttle: 0.25 }), 0.02, ctx);
      stepCar(high, input({ throttle: 1 }), 0.02, ctx);
    }
    expect(high.speed).toBeGreaterThan(low.speed * 2);
  });

  it('caps speed in the box lane', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitEntryS + 18), track.pitLane);
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 60; i++) stepCar(car, input({ throttle: 1 }), 0.02, ctx);
    expect(car.speed).toBeLessThanOrEqual(PHYSICS.pitSpeed + 1e-6);
  });
});

describe('lane-change branch', () => {
  it('follows the branch geometry regardless of speed', () => {
    for (const speed of [8, 40]) {
      const track = makeTrack();
      const zone = track.laneChangeZones[0];
      const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 1), 0);
      car.speed = speed;
      const ctx = makeCtx(track, [car]);
      const throttle = Math.max(0.3, speed / PHYSICS.maxSpeed);
      let done = false;
      for (let i = 0; i < 400 && !done; i++) {
        stepCar(car, input({ laneChangeHeld: true, throttle }), 1 / 120, ctx);
        if (car.laneT > 0) {
          const into = track.forwardDistance(zone.s, car.s);
          const expected = track.laneOffset(0)
            + (track.laneOffset(1) - track.laneOffset(0)) * branchProfile(into / LANE_CHANGE_LENGTH);
          expect(car.lateral).toBeCloseTo(expected, 1);
        }
        done = car.lane === 1;
      }
      expect(done).toBe(true);
    }
  });
});

describe('slot-car feel', () => {
  it('brakes hard when the controller is released', () => {
    const track = makeTrack();
    const coast = createCar(0, 'A', 0, track, 10, 0);
    coast.speed = 30;
    const ctx = makeCtx(track, [coast]);
    for (let i = 0; i < 30; i++) stepCar(coast, input(), 1 / 60, ctx);
    // Half a second off the throttle scrubs well over 8 m/s.
    expect(coast.speed).toBeLessThan(22);
  });
});

describe('car-to-car contact', () => {
  /** Push a car from behind for `seconds`; returns the pushed car. */
  function pushStalled(stalledFor: number, seconds: number) {
    disableDeslots();
    const track = makeTrack();
    const start = 0.3 * track.length;
    const stalled = createCar(0, 'Gone', 0, track, start, 0);
    const pusher = createCar(1, 'P1', 0, track, track.wrapS(start - PHYSICS.carLength - 0.5), 0);
    const ctx = makeCtx(track, [stalled, pusher]);
    // The stalled car has had no throttle for a while (driver disconnected).
    for (let t = 0; t < stalledFor; t += 1 / 60) stepCar(stalled, input(), 1 / 60, ctx);
    for (let t = 0; t < seconds; t += 1 / 60) {
      stepCar(stalled, input(), 1 / 60, ctx);
      stepCar(pusher, input({ throttle: 1 }), 1 / 60, ctx);
      resolveCarContacts([stalled, pusher], ctx);
    }
    return { stalled, pusher, track, start };
  }

  it('lets a driver push a disconnected car out of the way at a decent pace', () => {
    const { stalled, pusher, track, start } = pushStalled(3, 5);
    expect(track.forwardDistance(start, stalled.s)).toBeGreaterThan(60);
    expect(stalled.speed).toBeGreaterThan(15);
    // Still in the slot, still in its lane, never overtaken.
    expect(stalled.deslotted).toBe(false);
    expect(stalled.lane).toBe(0);
    expect(track.forwardDistance(pusher.s, stalled.s)).toBeLessThan(track.length / 2);
  });

  it('keeps the motor brake on a racer who only just lifted', () => {
    // Off the throttle for a moment (a corner): the car still brakes, so it
    // is much harder to shove than a stalled one.
    const live = pushStalled(0, 1).stalled.speed;
    const stalled = pushStalled(3, 1).stalled.speed;
    expect(stalled).toBeGreaterThan(live * 1.3);
  });

  it('never lets a faster car pass a slower car in the same lane', () => {
    const track = makeTrack();
    const rear = createCar(0, 'Rear', 0, track, 50, 0);
    const front = createCar(1, 'Front', 1, track, 54.6, 0);
    rear.speed = 30;
    front.speed = 0;
    const ctx = makeCtx(track, [rear, front]);
    for (let i = 0; i < 120; i++) {
      rear.speed = 30;
      rear.s = track.wrapS(rear.s + 0.6);
      resolveCarContacts([rear, front], ctx);
      expect(track.forwardDistance(rear.s, front.s)).toBeGreaterThanOrEqual(PHYSICS.carLength - 1e-6);
    }
  });

  it('pushes the car ahead along faster than its own controller allows', () => {
    const track = makeTrack();
    // The pair starts nose-to-tail at the same speed, so nothing is rammed:
    // what follows is a sustained push, not an incident.
    const rear = createCar(0, 'Rear', 0, track, 100, 0);
    const front = createCar(1, 'Front', 1, track, 103.4, 0);
    rear.speed = 33;
    front.speed = 33;
    const ctx = makeCtx(track, [rear, front]);
    // The leader's driver holds a mid controller setting (≈ 33 free-running);
    // the trailer floors it and shoves the pair along from behind.
    for (let i = 0; i < 600; i++) {
      stepCar(rear, input({ throttle: 1 }), 1 / 60, ctx);
      stepCar(front, input({ throttle: 0.5 }), 1 / 60, ctx);
      resolveCarContacts([rear, front], ctx);
    }
    // The pushed leader cruises well above what its own voltage supports...
    expect(front.speed).toBeGreaterThan(38);
    // ...the pair rides coupled at a common pace, trailer still behind.
    expect(Math.abs(rear.speed - front.speed)).toBeLessThan(2);
    expect(track.forwardDistance(rear.s, front.s)).toBeGreaterThanOrEqual(PHYSICS.carLength - 1e-6);
    // A push is racing, not an incident.
    expect(front.gripPenalty).toBeLessThan(0.5);
  });

  it('couples a gentle catch without treating it as an incident', () => {
    const track = makeTrack();
    const rear = createCar(0, 'Rear', 0, track, 50, 0);
    const front = createCar(1, 'Front', 1, track, 54, 0);
    rear.speed = 12;
    front.speed = 8;
    const ctx = makeCtx(track, [rear, front]);
    resolveCarContacts([rear, front], ctx);
    // The closing speed is shared: the leader is nudged forward, the trailer sheds.
    expect(front.speed).toBeGreaterThan(8);
    expect(rear.speed).toBeLessThan(12);
    expect(rear.speed).toBeGreaterThan(8);
    // Gentle contact brings no bash: no grip penalty, no cooldown, no scrub.
    expect(rear.gripPenalty).toBe(0);
    expect(front.gripPenalty).toBe(0);
    expect(rear.contactCooldown).toBe(0);
    expect(track.forwardDistance(rear.s, front.s)).toBeGreaterThanOrEqual(PHYSICS.carLength - 1e-6);
  });

  it('counts a hard ram as an incident but still shoves the leader', () => {
    const track = makeTrack();
    const rear = createCar(0, 'Rear', 0, track, 50, 0);
    const front = createCar(1, 'Front', 1, track, 54, 0);
    rear.speed = 30;
    front.speed = 0;
    const ctx = makeCtx(track, [rear, front]);
    resolveCarContacts([rear, front], ctx);
    // Momentum still goes forward: the rammed car is thrown down the road...
    expect(front.speed).toBeGreaterThan(6);
    // ...while the rammer pays in bodywork, grip and cooldown.
    expect(rear.speed).toBeLessThan(20);
    expect(rear.gripPenalty).toBeGreaterThan(1);
    expect(rear.contactCooldown).toBeGreaterThan(0);
    expect(track.forwardDistance(rear.s, front.s)).toBeGreaterThanOrEqual(PHYSICS.carLength - 1e-6);
  });

  it('queues behind a car being serviced in the box instead of shoving it', () => {
    const track = makeTrack();
    const rear = createCar(0, 'Rear', 0, track, 50, 0);
    const front = createCar(1, 'Front', 1, track, 54, 0);
    front.pitTimer = 2;
    rear.speed = 18;
    front.speed = 0;
    const ctx = makeCtx(track, [rear, front]);
    resolveCarContacts([rear, front], ctx);
    // The marshal holds the car at its box: the one behind stops and waits.
    expect(front.speed).toBe(0);
    expect(rear.speed).toBe(0);
    expect(track.forwardDistance(rear.s, front.s)).toBeGreaterThanOrEqual(PHYSICS.carLength - 1e-6);
  });

  it('lets cars in different lanes run side by side', () => {
    const track = makeTrack();
    const a = createCar(0, 'A', 0, track, 50, 0);
    const b = createCar(1, 'B', 1, track, 50, 1);
    a.speed = 20;
    b.speed = 20;
    const ctx = makeCtx(track, [a, b]);
    resolveCarContacts([a, b], ctx);
    // They are laterally separated, so no longitudinal clamp is applied.
    expect(a.s).toBe(50);
    expect(b.s).toBe(50);
  });

  it('penalises an unsafe lane change into an occupied lane', () => {
    const track = makeTrack();
    const changer = createCar(0, 'Changer', 0, track, 50, 0);
    const victim = createCar(1, 'Victim', 1, track, 51, 1);
    changer.targetLane = 1;
    changer.laneT = 0.5;
    changer.lateral = (track.laneOffset(0) + track.laneOffset(1)) / 2;
    changer.speed = 20;
    victim.speed = 20;
    const penalties: string[] = [];
    const ctx = makeCtx(track, [changer, victim]);
    ctx.addPenalty = (car, seconds, reason) => penalties.push(reason);
    resolveCarContacts([changer, victim], ctx);
    expect(penalties.some((p) => p.includes('Unsafe lane change'))).toBe(true);
  });

  describe('switching in behind a car already in the lane', () => {
    /** The gentlest stretch of the (spline-smoothed) oval. */
    const straightS = (track: TrackModel) => {
      let best = 0;
      let bestK = Infinity;
      for (let s = 0; s < track.length; s += 1) {
        let k = 0;
        for (let d = -10; d <= 40; d += 2) k = Math.max(k, Math.abs(track.curvatureAt(track.wrapS(s + d))));
        if (k < bestK) { bestK = k; best = s; }
      }
      return best;
    };
    const bendS = (track: TrackModel) => track.samples.reduce(
      (best, p) => (Math.abs(p.curvature) > Math.abs(track.curvatureAt(best)) ? p.s : best), 0);

    /** Trailer two-thirds through a switch from lane 0 into lane 1, its nose
     * on the leader's rear bumper. */
    function pair(track: TrackModel, s: number, leaderSpeed: number, closing: number) {
      const trailer = createCar(0, 'Switcher', 0, track, s, 0);
      const leader = createCar(1, 'Leader', 1, track, track.wrapS(s + PHYSICS.carLength - 0.3), 1);
      trailer.targetLane = 1;
      trailer.laneT = 0.65;
      trailer.lateral = track.laneOffset(0) + (track.laneOffset(1) - track.laneOffset(0)) * branchProfile(0.65);
      leader.speed = leaderSpeed;
      trailer.speed = leaderSpeed + closing;
      const penalties: string[] = [];
      const ctx = makeCtx(track, [trailer, leader]);
      ctx.addPenalty = (car, _s, reason) => penalties.push(`${car.name}: ${reason}`);
      return { trailer, leader, ctx, penalties };
    }

    it('only touches the leader at top speed, never knocks it off', () => {
      PHYSICS.grip = BASE_GRIP;
      const track = makeTrack();
      // Flat out on the straight, barely faster than the car ahead: the old
      // rule judged this by absolute speed and threw the leader out.
      const { trailer, leader, ctx, penalties } = pair(track, straightS(track), 55, 0.5);
      resolveCarContacts([trailer, leader], ctx);
      expect(leader.deslotted).toBe(false);
      expect(trailer.deslotted).toBe(false);
      expect(penalties).toEqual([]);
      expect(leader.speed).toBeGreaterThanOrEqual(55);
      expect(track.forwardDistance(trailer.s, leader.s)).toBeGreaterThanOrEqual(PHYSICS.carLength - 1e-6);
    });

    it('penalises a real hit on the straight but the magnet holds the leader in', () => {
      PHYSICS.grip = BASE_GRIP;
      const track = makeTrack();
      const { trailer, leader, ctx, penalties } = pair(track, straightS(track), 40, 10);
      ctx.rearKnockOff = true;
      resolveCarContacts([trailer, leader], ctx);
      expect(penalties).toEqual(['Switcher: Unsafe lane change — contact']);
      expect(leader.deslotted).toBe(false);
      expect(leader.slide).toBeGreaterThan(0);
    });

    /** Speed at which a car in the bend uses ~60 % of its deslot margin. */
    function onTheLimit(track: TrackModel, s: number): number {
      const probe = createCar(9, 'Probe', 1, track, track.wrapS(s + PHYSICS.carLength - 0.3), 1);
      let v = 5;
      while (v < PHYSICS.maxSpeed) {
        probe.speed = v;
        if (gripDemand(track, probe) / gripAvailable(probe) > 0.6 * PHYSICS.deslotRatio) break;
        v += 0.5;
      }
      return v;
    }

    it('knocks a leader already on the limit mid-corner out of the slot (knock-offs on)', () => {
      PHYSICS.grip = BASE_GRIP;
      const track = makeTrack();
      const s = bendS(track);
      const { trailer, leader, ctx } = pair(track, s, onTheLimit(track, s), 10);
      ctx.rearKnockOff = true;
      resolveCarContacts([trailer, leader], ctx);
      expect(leader.deslotted).toBe(true);
    });

    it('leaves the leader in the slot when knock-offs from behind are off (the default)', () => {
      PHYSICS.grip = BASE_GRIP;
      const track = makeTrack();
      const s = bendS(track);
      const { trailer, leader, ctx, penalties } = pair(track, s, onTheLimit(track, s), 10);
      resolveCarContacts([trailer, leader], ctx);
      expect(leader.deslotted).toBe(false);
      // The leader is spared the bump's grip loss; the switcher still pays.
      expect(leader.gripPenalty).toBe(0);
      expect(trailer.gripPenalty).toBeGreaterThan(0);
      expect(penalties).toContain('Switcher: Unsafe lane change — contact');
    });
  });

  describe('ramming the car ahead in a corner', () => {
    function ram(rearKnockOff: boolean) {
      PHYSICS.grip = BASE_GRIP;
      const track = makeTrack();
      const s = track.samples.reduce(
        (best, p) => (Math.abs(p.curvature) > Math.abs(track.curvatureAt(best)) ? p.s : best), 0);
      const front = createCar(1, 'Front', 0, track, s, 0);
      const rear = createCar(0, 'Rear', 0, track, track.wrapS(s - PHYSICS.carLength + 0.3), 0);
      const limit = shoveLimit(track, front);
      front.speed = limit * 0.95;
      rear.speed = PHYSICS.maxSpeed;
      const ctx = makeCtx(track, [rear, front]);
      ctx.rearKnockOff = rearKnockOff;
      resolveCarContacts([rear, front], ctx);
      return { front, limit, ctx };
    }

    it('never shoves the car ahead past what its slot holds when knock-offs are off', () => {
      const { front, limit, ctx } = ram(false);
      expect(Number.isFinite(limit)).toBe(true);
      expect(front.speed).toBeLessThanOrEqual(limit + 1e-6);
      expect(front.gripPenalty).toBe(0);
      expect(front.deslotted).toBe(false);
      // Driving on at that pace, it stays in the slot.
      for (let i = 0; i < 20; i++) stepCar(front, input({ throttle: 0 }), 1 / 60, ctx);
      expect(front.deslotted).toBe(false);
    });

    it('can throw the car ahead past its limit when knock-offs are on', () => {
      const { front, limit } = ram(true);
      expect(front.deslotted || front.speed > limit).toBe(true);
    });
  });

  it('blames the car that swerves, not the one following its own slot', () => {
    const track = makeTrack();
    // The leader cuts across while the trailer simply follows its lane.
    const trailer = createCar(0, 'Trailer', 0, track, 50, 1);
    const swerver = createCar(1, 'Swerver', 1, track, 53, 1);
    swerver.targetLane = 0;
    swerver.laneT = 0.2;
    swerver.lateral = track.laneOffset(1) + (track.laneOffset(0) - track.laneOffset(1)) * 0.1;
    trailer.speed = 30;
    swerver.speed = 22;
    const blamed: string[] = [];
    const ctx = makeCtx(track, [trailer, swerver]);
    ctx.addPenalty = (car) => blamed.push(car.name);
    resolveCarContacts([trailer, swerver], ctx);
    expect(blamed).toEqual(['Swerver']);
  });
});

describe('deslot penalty', () => {
  it('adds 2 s by default, or the session value when one is set', () => {
    const track = makeTrack();
    const a = createCar(0, 'A', 0, track, 50, 0);
    const b = createCar(1, 'B', 1, track, 80, 0);
    const ctx = makeCtx(track, [a, b]);
    deslot(a, ctx, 'test');
    expect(a.penalties.map((p) => p.seconds)).toEqual([2]);
    ctx.deslotPenalty = 7;
    deslot(b, ctx, 'test');
    expect(b.penalties.map((p) => p.seconds)).toEqual([7]);
  });
});

describe('deslot and recovery', () => {
  it('throws the car off the outside of the corner, spinning into the turn', () => {
    const track = makeTrack();
    let bendS = 0;
    for (const sample of track.samples) {
      if (Math.abs(sample.curvature) > Math.abs(track.sampleAt(bendS).curvature)) bendS = sample.s;
    }
    const car = createCar(0, 'P1', 0, track, bendS, 0);
    car.speed = 30;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    const sample = track.sampleAt(bendS);
    const k = sample.curvature;
    // Velocity points to the outside of the bend (+normal when k > 0).
    const outward = car.worldVel.x * sample.normal.x + car.worldVel.z * sample.normal.z;
    expect(Math.sign(outward)).toBe(Math.sign(k));
    // Mostly forward: momentum keeps it travelling along its heading.
    const forward = car.worldVel.x * sample.tangent.x + car.worldVel.z * sample.tangent.z;
    expect(forward).toBeGreaterThan(Math.abs(outward));
    expect(Math.sign(car.spin)).toBe(Math.sign(k));
  });

  it('is reslotted automatically where it came off', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.3 * track.length, 1);
    car.speed = 25;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    for (let i = 0; i < 200 && car.deslotted; i++) stepCar(car, input(), 0.02, ctx);
    expect(car.deslotted).toBe(false);
    expect(car.lane).toBe(1);
    expect(Math.abs(track.signedDistance(car.s, 0.3 * track.length))).toBeLessThan(0.01);
  });

  it('skids along a bridge deck instead of dropping through it', () => {
    const track = makeTrack({
      ...testMap(),
      elevations: [
        { at: 0, height: 0 }, { at: 0.35, height: 0 }, { at: 0.4, height: 6 },
        { at: 0.6, height: 6 }, { at: 0.65, height: 0 },
      ],
    });
    const s = 0.5 * track.length;
    const car = createCar(0, 'P1', 0, track, s, 0);
    car.speed = 20;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    // Straight-line deslot: almost no sideways speed, so it stays on the deck.
    car.worldVel = { x: track.sampleAt(s).tangent.x * 20, z: track.sampleAt(s).tangent.z * 20 };
    for (let i = 0; i < 40; i++) {
      stepCar(car, input(), 0.02, ctx);
      expect(car.falling).toBe(false);
      expect(car.worldY).toBeGreaterThan(5);
    }
  });

  it('falls off the edge of a bridge, lands on the table and is reslotted', () => {
    const track = makeTrack({
      ...testMap(),
      elevations: [
        { at: 0, height: 0 }, { at: 0.35, height: 0 }, { at: 0.4, height: 6 },
        { at: 0.6, height: 6 }, { at: 0.65, height: 0 },
      ],
    });
    const s = 0.5 * track.length;
    const car = createCar(0, 'P1', 0, track, s, 0);
    car.speed = 30;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    expect(car.worldY).toBeCloseTo(track.sampleAt(s).y, 3);
    expect(car.falling).toBe(false);
    // Flung hard toward the side of the viaduct.
    const n = track.sampleAt(s).normal;
    car.worldVel = { x: n.x * 28, z: n.z * 28 };

    let fell = false;
    let landed = false;
    let maxRoll = 0;
    for (let i = 0; i < 300 && !landed; i++) {
      stepCar(car, input(), 0.02, ctx);
      if (car.deslotted) expect(car.worldY).toBeGreaterThanOrEqual(0);
      if (car.falling) fell = true;
      maxRoll = Math.max(maxRoll, Math.abs(car.roll ?? 0));
      if (fell && !car.falling) landed = true;
    }
    expect(fell).toBe(true);
    expect(landed).toBe(true);
    expect(car.worldY).toBe(0);
    // It tipped over the edge rather than dropping flat.
    expect(maxRoll).toBeGreaterThan(0.5);
    for (let i = 0; i < 150 && car.deslotted; i++) stepCar(car, input(), 0.02, ctx);
    expect(car.deslotted).toBe(false);
    expect(car.roll).toBe(0);
  });

  it('lands on a lower viaduct of a switchback ladder instead of dropping through it', () => {
    const map = BUILTIN_MAPS.find((m) => m.id === 'builtin_crowsnest_climb')!;
    const track = new TrackModel(map);
    const high = track.samples.find((p) => p.y > 9)!;
    // A mid-height leg far along the lap, with nothing stacked over it.
    const low = track.samples.find((p) => p.y > 3 && p.y < 7
      && Math.abs(track.signedDistance(p.s, high.s)) > 150
      && Math.abs(track.curvatureAt(p.s)) < 1e-3)!;
    expect(low).toBeDefined();
    const car = createCar(0, 'P1', 0, track, high.s, 0);
    car.speed = 20;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    // Mid-air over the lower leg, coming down from the leg above.
    car.world = { ...low.pos };
    car.worldVel = { x: 0, z: 0 };
    car.worldY = low.y + 2;
    car.falling = true;
    car.worldVelY = 0;
    for (let i = 0; i < 100 && car.falling; i++) stepCar(car, input(), 0.02, ctx);
    expect(car.falling).toBe(false);
    expect(car.worldY).toBeCloseTo(track.sampleAt(car.slideS!).y, 1);
    expect(car.worldY).toBeGreaterThan(2.5);
    expect(Math.abs(track.signedDistance(car.slideS!, low.s))).toBeLessThan(2);
  });

  it('keeps a deslotted car on the table: it stops against the rim', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.3 * track.length, 0);
    car.speed = 20;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    const t = track.tableBounds();
    car.world = { x: t.maxX - 3, z: (t.minZ + t.maxZ) / 2 };
    car.worldVel = { x: 40, z: 0 };
    for (let i = 0; i < 30; i++) {
      stepCar(car, input(), 1 / 60, ctx);
      expect(car.world.x).toBeLessThanOrEqual(t.maxX);
    }
  });

  it('does not snap a car deslotted far from the origin onto an invisible wall', () => {
    const base = testMap();
    const track = makeTrack({ ...base, points: base.points.map((p) => ({ x: p.x + 500, z: p.z + 500 })) });
    const s = 0.3 * track.length;
    const car = createCar(0, 'P1', 0, track, s, 0);
    car.speed = 20;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    const start = { ...car.world };
    stepCar(car, input(), 1 / 60, ctx);
    expect(Math.hypot(car.world.x - start.x, car.world.z - start.z)).toBeLessThan(1);
  });

  it('stops a flat-out deslot within a few car lengths', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.3 * track.length, 0);
    car.speed = PHYSICS.maxSpeed;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    const start = { ...car.world };
    let travelled = 0;
    for (let i = 0; i < 120 && car.deslotted; i++) {
      stepCar(car, input(), 1 / 60, ctx);
      if (car.deslotted) travelled = Math.hypot(car.world.x - start.x, car.world.z - start.z);
    }
    expect(travelled).toBeLessThan(PHYSICS.carLength * 6);
  });

  it('stops against a tree instead of passing through it', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.3 * track.length, 0);
    car.speed = 20;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    // A trunk straight ahead of the skidding car.
    const ahead = { x: car.world.x + Math.cos(car.worldAngle) * 6, z: car.world.z + Math.sin(car.worldAngle) * 6 };
    track.obstacles = [{ ...ahead, r: 0.4, h: 6 }];
    car.worldVel = { x: Math.cos(car.worldAngle) * 30, z: Math.sin(car.worldAngle) * 30 };
    car.spin = 0;
    const clear = 0.4 + PHYSICS.carWidth / 2 - 1e-6;
    for (let i = 0; i < 60; i++) {
      stepCar(car, input(), 1 / 60, ctx);
      if (!car.deslotted) break;
      // The car's spine never gets inside the trunk plus half the car's width.
      const fx = Math.cos(car.worldAngle), fz = Math.sin(car.worldAngle);
      const halfL = PHYSICS.carLength / 2 - PHYSICS.carWidth / 2;
      const dx = ahead.x - car.world.x, dz = ahead.z - car.world.z;
      const along = Math.max(-halfL, Math.min(halfL, dx * fx + dz * fz));
      expect(Math.hypot(car.world.x + fx * along - ahead.x, car.world.z + fz * along - ahead.z)).toBeGreaterThanOrEqual(clear - 0.05);
    }
    track.obstacles = [];
  });

  it('spins a car that glances off a prop with its nose', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.3 * track.length, 0);
    car.speed = 20;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    const fx = Math.cos(car.worldAngle), fz = Math.sin(car.worldAngle);
    // Slightly off to one side of the nose's path.
    track.obstacles = [{ x: car.world.x + fx * 5 - fz * 1.1, z: car.world.z + fz * 5 + fx * 1.1, r: 0.5, h: 6 }];
    car.worldVel = { x: fx * 25, z: fz * 25 };
    car.spin = 0;
    car.worldY = 0;
    let maxSpin = 0;
    for (let i = 0; i < 30 && car.deslotted; i++) {
      stepCar(car, input(), 1 / 60, ctx);
      maxSpin = Math.max(maxSpin, Math.abs(car.spin));
    }
    expect(maxSpin).toBeGreaterThan(1);
    track.obstacles = [];
  });

  it('flies over a prop that is lower than the car', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.3 * track.length, 0);
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    track.obstacles = [{ x: car.world.x, z: car.world.z, r: 1, h: 0.7 }];
    car.worldY = 3;
    car.falling = true;
    const before = { ...car.world };
    stepCar(car, input(), 1 / 60, ctx);
    expect(Math.hypot(car.world.x - before.x, car.world.z - before.z)).toBeLessThan(1);
    track.obstacles = [];
  });

  it('settles a rolled car on its wheels or its roof, never on its side', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.3 * track.length, 0);
    car.speed = 25;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    for (const start of [1.3, 1.9]) {
      car.roll = start;
      car.rollVel = 0;
      car.deslotTime = 0;
      for (let i = 0; i < 60; i++) stepCar(car, input(), 0.02, ctx);
      const r = Math.abs(car.roll ?? 0);
      expect(Math.min(r, Math.abs(Math.PI - r))).toBeLessThan(0.15);
    }
  });

  it('stays off until the marshal reslots it — no early way back', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.3 * track.length, 0);
    car.speed = 20;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    // Nothing the player tries shortens the wait; there is no manual reslot.
    for (let i = 0; i < 70; i++) {
      stepCar(car, input({ throttle: 1, laneChangeHeld: true }), 0.02, ctx);
    }
    expect(car.deslotted).toBe(true);
    // The marshal then puts it back exactly where it came off.
    for (let i = 0; i < 100 && car.deslotted; i++) stepCar(car, input(), 0.02, ctx);
    expect(car.deslotted).toBe(false);
    expect(Math.abs(track.signedDistance(car.s, 0.3 * track.length))).toBeLessThan(0.01);
  });

  it('cools the tyre penalty off after a contact instead of keeping it forever', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 60, 0);
    car.speed = 20;
    // What a car-to-car bump sets: without decay this cut grip for good and
    // caused "random" deslots long after the contact.
    car.gripPenalty = 2.4;
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 400; i++) stepCar(car, input({ throttle: 0.2 }), 1 / 60, ctx);
    expect(car.gripPenalty).toBeLessThan(0.1);
  });

  it('forgives a brief grip spike without deslotting', () => {
    // This test needs the real grip, not the blanket disableDeslots() above.
    PHYSICS.grip = BASE_GRIP;
    const track = makeTrack();
    let bendS = 0;
    for (const sample of track.samples) {
      if (Math.abs(sample.curvature) > Math.abs(track.sampleAt(bendS).curvature)) bendS = sample.s;
    }
    const car = createCar(0, 'P1', 0, track, bendS, 0);
    // A quarter of a second at 1.55x the corner target is under the
    // instant-deslot threshold and builds less slide than the mid-slide
    // deslot needs — spikes that short are forgiven.
    car.speed = track.cornerSpeedLimit(bendS) * 1.55;
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 15; i++) stepCar(car, input(), 1 / 60, ctx);
    expect(car.deslotted).toBe(false);
    expect(car.slide).toBeGreaterThan(0);
    // Lifting off recovers the slide quickly.
    car.speed = track.cornerSpeedLimit(bendS) * 0.8;
    for (let i = 0; i < 30; i++) stepCar(car, input(), 1 / 60, ctx);
    expect(car.deslotted).toBe(false);
    expect(car.slide).toBeLessThan(0.5);
  });
});
