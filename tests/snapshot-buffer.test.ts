import { describe, expect, it } from 'vitest';
import { SnapshotBuffer } from '../src/net/SnapshotBuffer';
import { makeTrack } from './helpers';
import type { CarVisual, RaceSnapshot, SafetyCarState } from '../src/core/types';

function car(partial: Partial<CarVisual> & { id: number; s: number }): CarVisual {
  return {
    name: 'Car', colorIndex: 0, lateral: 0, speed: 0, inPit: false, deslotted: false,
    world: { x: 0, z: 0 }, worldY: 0, falling: false, worldAngle: 0, gripLoad: 0,
    lane: 0, lap: 0, position: 1, bestLap: 0, lastLap: 0, laps: [], penalties: 0,
    wear: 0, slide: 0, finished: false, fuel: 1, pitRequest: false, pitTimer: 0,
    yawOffset: 0, jumpStart: false, ...partial,
  };
}

function safety(partial: Partial<SafetyCarState> & { s: number }): SafetyCarState {
  return {
    active: false, speed: 0, duration: 0, remaining: 0, reason: '', spotS: 0,
    deploying: false, lateral: 0, phase: 'parked', enabled: true, ...partial,
  };
}

function snap(cars: CarVisual[], sc: SafetyCarState, t: number): RaceSnapshot {
  return {
    t, cars, safety: sc,
    session: {
      type: 'practice', phase: 'running', countdown: 0, clock: 0, timeLimit: 75,
      totalLaps: 0, results: [], startTime: 0,
    },
    events: [], grid: [], mapId: 'test_oval',
    weekend: { active: false, stage: null, readyCarIds: [], humanCarIds: [], autoIn: null },
  };
}

/**
 * Drive the playback clock onto an exact host-simulation instant and return
 * the view there. The first sample() primes the clock at `newest − delay`;
 * tiny steps then creep it forward (the steering rate is only ever ±10 %,
 * so the residual overshoot is nanometres of track).
 */
function viewAt(buf: SnapshotBuffer, hostT: number, track: ReturnType<typeof makeTrack>) {
  buf.sample(1e-9, track);
  const STEP = 1e-5;
  while (buf.playbackTime < hostT) {
    buf.sample(Math.min(STEP, hostT - buf.playbackTime), track);
  }
  return buf.sample(1e-9, track)!;
}

describe('SnapshotBuffer', () => {
  const track = makeTrack();
  const L = track.length;

  it('interpolates continuous fields between bracketing snapshots', () => {
    const buf = new SnapshotBuffer();
    const a = snap([car({ id: 1, s: 10, speed: 5, lateral: -1, lap: 2 })], safety({ s: 10 }), 0);
    const b = snap([car({ id: 1, s: 11.65, speed: 6, lateral: -0.5, lap: 3 })], safety({ s: 11 }), 0.033);
    buf.push(a, 1000);
    buf.push(b, 1033);
    const view = viewAt(buf, 0.0165, track);
    expect(view.cars[0].s).toBeCloseTo(10.825, 3);
    expect(view.cars[0].speed).toBeCloseTo(5.5, 3);
    expect(view.cars[0].lateral).toBeCloseTo(-0.75, 3);
    // Discrete fields come from the newer snapshot.
    expect(view.cars[0].lap).toBe(3);
    expect(view.safety.s).toBeCloseTo(10.5, 3);
  });

  it('interpolates on host time, immune to distorted arrivals', () => {
    // The headline property: snapshots cover 33 ms of host simulation each,
    // but arrival gaps are wildly distorted by transit and the event loop.
    // The midpoint of a segment must be where the HOST says half the span is,
    // not wherever the arrival gap happens to put it.
    const buf = new SnapshotBuffer();
    const a = snap([car({ id: 1, s: 10 })], safety({ s: 10 }), 0);
    const b = snap([car({ id: 1, s: 11.65 })], safety({ s: 11 }), 0.033);
    const c = snap([car({ id: 1, s: 13.3 })], safety({ s: 12 }), 0.066);
    // b lands 63 ms late, c immediately after it: a burst of two.
    buf.push(a, 1000);
    buf.push(b, 1096);
    buf.push(c, 1099);
    const view = viewAt(buf, 0.0495, track);
    // Exactly halfway between b and c in host time — a 33 ms stretch of
    // motion that arrived inside a 3 ms gap.
    expect(view.cars[0].s).toBeCloseTo(12.475, 3);
    // The burst of lateness grows the safety delay above the metronome's.
    expect(buf.currentDelay).toBeGreaterThan(0.07);
  });

  it('interpolates s the short way around the start/finish line', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: L - 2 })], safety({ s: 0 }), 0), 1000);
    buf.push(snap([car({ id: 1, s: 1 })], safety({ s: 0 }), 0.033), 1033);
    const view = viewAt(buf, 0.0165, track);
    // Half a metre before the line, not halfway around the lap.
    expect(view.cars[0].s).toBeCloseTo(L - 0.5, 3);
    expect(view.cars[0].s).toBeLessThan(L);
  });

  it('snaps teleports instead of sliding a car across the table', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 10 }), 0), 1000);
    buf.push(snap([car({ id: 1, s: 60 })], safety({ s: 60 }), 0.033), 1033);
    const view = viewAt(buf, 0.0165, track);
    expect(view.cars[0].s).toBe(60);
    expect(view.safety.s).toBe(60);
  });

  it('holds the newest state while starved and clamps while warming up', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 }), 0), 1000);
    buf.push(snap([car({ id: 1, s: 12 })], safety({ s: 0 }), 0.033), 1033);
    // The first primed frame starts one delay behind the newest entry,
    // before the oldest: clamp to the oldest state.
    const early = buf.sample(1e-9, track)!;
    expect(early.cars[0].s).toBe(10);
    // Render clock far past the last host time: hold, never extrapolate away.
    const starved = buf.sample(1.0, track)!;
    expect(starved.cars[0].s).toBe(12);
    expect(buf.playbackTime).toBe(0.033);
  });

  it('consumes buffered history smoothly, then settles at the newest state', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 }), 0), 1000);
    buf.push(snap([car({ id: 1, s: 12 })], safety({ s: 0 }), 0.033), 1033);
    buf.sample(1e-9, track);
    const seen: number[] = [];
    for (let i = 0; i < 20; i++) seen.push(buf.sample(0.016, track)!.cars[0].s);
    // Monotone advance through the segment, ending held at the newest entry.
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(seen[seen.length - 1]).toBe(12);
    // And the clock never ran past the data.
    expect(buf.playbackTime).toBeLessThanOrEqual(0.033 + 1e-9);
  });

  it('keeps cars that join, drops cars that left, lerps the rest', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 }), car({ id: 2, s: 20 })], safety({ s: 0 }), 0), 1000);
    const joined = car({ id: 3, s: 30 });
    buf.push(snap([car({ id: 2, s: 20.33 }), joined], safety({ s: 0 }), 0.033), 1033);
    const view = viewAt(buf, 0.0165, track);
    expect(view.cars.map((c) => c.id)).toEqual([2, 3]);
    expect(view.cars[0].s).toBeCloseTo(20.165, 3);
    // The fresh car appears exactly as it arrived, with no pair to lerp against.
    expect(view.cars[1]).toBe(joined);
  });

  it('sizes the render delay from cadence and transit lateness', () => {
    const buf = new SnapshotBuffer();
    // Perfect 33 ms metronome: arrivals match host-time gaps exactly.
    for (let i = 0; i < 6; i++) {
      buf.push(snap([car({ id: 1, s: 10 + i })], safety({ s: 0 }), i * 0.033), 1000 + i * 33);
    }
    expect(buf.currentDelay).toBeGreaterThan(0.05);
    expect(buf.currentDelay).toBeLessThan(0.07);
    // Same true cadence, but arrivals alternate 3 ms bursts and 63 ms gaps:
    // the delay must grow to cover the delivery jitter.
    let t = 6 * 0.033;
    let wall = 1000 + 6 * 33;
    for (let i = 0; i < 16; i++) {
      t += 0.033;
      wall += i % 2 === 0 ? 3 : 63;
      buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 }), t), wall);
    }
    expect(buf.currentDelay).toBeGreaterThan(0.12);
  });

  it('ignores frozen-host duplicates without corrupting the timeline', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 }), 0), 1000);
    // The host stalls on one simulation instant and re-sends it.
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 }), 0), 1100);
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 }), 0), 1200);
    buf.push(snap([car({ id: 1, s: 11.65 })], safety({ s: 0 }), 0.033), 1233);
    const view = viewAt(buf, 0.0165, track);
    expect(view.cars[0].s).toBeCloseTo(10.825, 3);
  });

  it('re-primes across a host-timeline discontinuity', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 }), 0), 1000);
    buf.push(snap([car({ id: 1, s: 12 })], safety({ s: 0 }), 0.033), 1033);
    // A fresh authority restarts the simulation clock entirely.
    buf.push(snap([car({ id: 1, s: 200 })], safety({ s: 0 }), 5), 1500);
    const view = buf.sample(1e-9, track)!;
    expect(buf.playbackTime).toBeCloseTo(5 - buf.currentDelay, 3);
    expect(view.cars[0].s).toBe(200);
    // And interpolation continues on the new timeline.
    buf.push(snap([car({ id: 1, s: 201.65 })], safety({ s: 0 }), 5.033), 1533);
    const next = viewAt(buf, 5.0165, track);
    expect(next.cars[0].s).toBeCloseTo(200.825, 3);
  });

  it('forgets everything on clear', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 }), 0), 1000);
    buf.clear();
    expect(buf.sample(0.016, track)).toBeNull();
    // And it re-primes cleanly afterwards.
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 }), 0.033), 1100);
    const view = viewAt(buf, 0.033, track);
    expect(view.cars[0].s).toBe(10);
  });
});
