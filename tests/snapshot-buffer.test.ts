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
    yawOffset: 0, ...partial,
  };
}

function safety(partial: Partial<SafetyCarState> & { s: number }): SafetyCarState {
  return {
    active: false, speed: 0, duration: 0, remaining: 0, reason: '', spotS: 0,
    deploying: false, lateral: 0, phase: 'parked', enabled: true, ...partial,
  };
}

function snap(cars: CarVisual[], sc: SafetyCarState): RaceSnapshot {
  return {
    t: 0, cars, safety: sc,
    session: {
      type: 'practice', phase: 'running', countdown: 0, clock: 0, timeLimit: 75,
      totalLaps: 0, results: [], startTime: 0,
    },
    events: [], grid: [], mapId: 'test_oval',
    weekend: { active: false, stage: null, readyCarIds: [], humanCarIds: [], autoIn: null },
  };
}

/** Wall time (ms) at which the buffer must render `renderAtSec` behind now. */
function wallTimeFor(buf: SnapshotBuffer, renderAtSec: number): number {
  return (renderAtSec + buf.currentDelay) * 1000;
}

describe('SnapshotBuffer', () => {
  const track = makeTrack();
  const L = track.length;

  it('interpolates continuous fields between bracketing snapshots', () => {
    const buf = new SnapshotBuffer();
    const a = snap([car({ id: 1, s: 10, speed: 5, lateral: -1, lap: 2 })], safety({ s: 10 }));
    const b = snap([car({ id: 1, s: 11.65, speed: 6, lateral: -0.5, lap: 3 })], safety({ s: 11 }));
    buf.push(a, 1000);
    buf.push(b, 1033);
    const view = buf.sample(wallTimeFor(buf, 1.0165), track)!;
    expect(view.cars[0].s).toBeCloseTo(10.825, 3);
    expect(view.cars[0].speed).toBeCloseTo(5.5, 3);
    expect(view.cars[0].lateral).toBeCloseTo(-0.75, 3);
    // Discrete fields come from the newer snapshot.
    expect(view.cars[0].lap).toBe(3);
    expect(view.safety.s).toBeCloseTo(10.5, 3);
  });

  it('interpolates s the short way around the start/finish line', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: L - 2 })], safety({ s: 0 })), 1000);
    buf.push(snap([car({ id: 1, s: 1 })], safety({ s: 0 })), 1033);
    const view = buf.sample(wallTimeFor(buf, 1.0165), track)!;
    // Half a metre before the line, not halfway around the lap.
    expect(view.cars[0].s).toBeCloseTo(L - 0.5, 3);
    expect(view.cars[0].s).toBeLessThan(L);
  });

  it('snaps teleports instead of sliding a car across the table', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 10 })), 1000);
    buf.push(snap([car({ id: 1, s: 60 })], safety({ s: 60 })), 1033);
    const view = buf.sample(wallTimeFor(buf, 1.0165), track)!;
    expect(view.cars[0].s).toBe(60);
    expect(view.safety.s).toBe(60);
  });

  it('holds the newest state while starved and clamps while warming up', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 })), 1000);
    buf.push(snap([car({ id: 1, s: 12 })], safety({ s: 0 })), 1033);
    // Render clock far past the last arrival: hold, never extrapolate away.
    const starved = buf.sample(wallTimeFor(buf, 1.5), track)!;
    expect(starved.cars[0].s).toBe(12);
    // Render clock before the oldest entry: clamp to it.
    const early = buf.sample(wallTimeFor(buf, 0.5), track)!;
    expect(early.cars[0].s).toBe(10);
  });

  it('keeps cars that join, drops cars that left, lerps the rest', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 }), car({ id: 2, s: 20 })], safety({ s: 0 })), 1000);
    const joined = car({ id: 3, s: 30 });
    const newer = snap([car({ id: 2, s: 20.33 }), joined], safety({ s: 0 }));
    buf.push(newer, 1033);
    const view = buf.sample(wallTimeFor(buf, 1.0165), track)!;
    expect(view.cars.map((c) => c.id)).toEqual([2, 3]);
    expect(view.cars[0].s).toBeCloseTo(20.165, 3);
    // The fresh car appears exactly as it arrived, with no pair to lerp against.
    expect(view.cars[1]).toBe(joined);
  });

  it('sizes the render delay from the arrival cadence and its jitter', () => {
    const buf = new SnapshotBuffer();
    // Perfect 33 ms metronome.
    for (let i = 0; i < 6; i++) buf.push(snap([car({ id: 1, s: 10 + i })], safety({ s: 0 })), 1000 + i * 33);
    expect(buf.currentDelay).toBeGreaterThan(0.06);
    expect(buf.currentDelay).toBeLessThan(0.08);
    // Alternating 3 ms bursts and 63 ms gaps: the delay must grow to cover it.
    let t = 1000 + 6 * 33;
    for (let i = 0; i < 16; i++) {
      t += i % 2 === 0 ? 3 : 63;
      buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 })), t);
    }
    expect(buf.currentDelay).toBeGreaterThan(0.12);
  });

  it('forgets everything on clear', () => {
    const buf = new SnapshotBuffer();
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 })), 1000);
    buf.clear();
    expect(buf.sample(2000, track)).toBeNull();
    // And it re-primes cleanly afterwards.
    buf.push(snap([car({ id: 1, s: 10 })], safety({ s: 0 })), 2100);
    expect(buf.sample(wallTimeFor(buf, 1.0), track)!.cars[0].s).toBe(10);
  });
});
