import { describe, expect, it } from 'vitest';
import type { CarVisual, RaceSnapshot, SessionState } from '../src/core/types';
import { BroadcastDirector, BroadcastFeed, RaceTiming, standingsGaps, TIMING_LOOPS } from '../src/game/Broadcast';

const LENGTH = 480;

function car(id: number, position: number, lap: number, s: number, extra: Partial<CarVisual> = {}): CarVisual {
  return {
    id, name: `Car ${id}`, colorIndex: id % 8, s, lateral: 0, speed: 30, inPit: false, deslotted: false,
    world: { x: 0, z: 0 }, worldY: 0, falling: false, worldAngle: 0, gripLoad: 0, lane: 0, lap, position,
    bestLap: 0, lastLap: 0, laps: [], penalties: 0, wear: 0, slide: 0, finished: false, fuel: 1,
    pitRequest: false, pitTimer: 0, yawOffset: 0, jumpStart: false, ...extra,
  };
}

function snap(cars: CarVisual[], session: Partial<SessionState> = {}): RaceSnapshot {
  return {
    t: session.clock ?? 0,
    cars,
    session: {
      type: 'race', phase: 'running', countdown: 0, clock: 0, timeLimit: 0, totalLaps: 5,
      results: [], startTime: 1, startLights: 0, ...session,
    },
    safety: {
      active: false, s: 0, speed: 0, duration: 0, remaining: 0, reason: '', spotS: 0, deploying: false,
      lateral: 0, phase: 'parked', enabled: false,
    },
    events: [],
    grid: cars.map((c) => c.id),
    mapId: 'test',
    weekend: { active: false, stage: null, readyCarIds: [], humanCarIds: [], autoIn: null },
  };
}

describe('RaceTiming', () => {
  it('measures the gap where both cars crossed the same timing loop', () => {
    const timing = new RaceTiming();
    // Both cars run at 40 m/s; car 2 trails car 1 by 40 m = 1 s.
    for (let t = 0; t <= 10; t += 0.05) {
      const a = 40 + t * 40;
      const b = t * 40;
      timing.update(t, [
        car(1, 1, Math.floor(a / LENGTH), a % LENGTH),
        car(2, 2, Math.floor(b / LENGTH), b % LENGTH),
      ], LENGTH);
    }
    const gap = timing.gap(2, 1)!;
    expect(gap).toBeGreaterThan(0.9);
    expect(gap).toBeLessThan(1.1);
  });

  it('builds tower rows with intervals and laps down', () => {
    const timing = new RaceTiming();
    const cars = [car(1, 1, 3, 100), car(2, 2, 3, 60), car(3, 3, 1, 50)];
    timing.update(0, [car(1, 1, 0, 0), car(2, 2, 0, 0), car(3, 3, 0, 0)], LENGTH);
    timing.update(5, cars, LENGTH);
    const rows = timing.rows(cars, LENGTH);
    expect(rows[0].leaderGap).toBeNull();
    expect(rows[2].lapsDown).toBe(2);
    expect(TIMING_LOOPS).toBeGreaterThan(10);
  });

  it('starts over when the session clock runs backwards', () => {
    const timing = new RaceTiming();
    timing.update(30, [car(1, 1, 2, 0), car(2, 2, 1, 400)], LENGTH);
    timing.update(0, [car(1, 1, 0, 10), car(2, 2, 0, 0)], LENGTH);
    expect(timing.gap(2, 1)).toBe(0);
  });
});

describe('BroadcastFeed', () => {
  it('reports an on-track overtake once, and not a pit-stop swap', () => {
    const feed = new BroadcastFeed();
    feed.update(snap([car(1, 1, 1, 100), car(2, 2, 1, 95)], { clock: 10 }));
    const moments = feed.update(snap([car(1, 2, 1, 101), car(2, 1, 1, 102)], { clock: 10.1 }));
    expect(moments.map((m) => m.kind)).toEqual(['leader']);
    expect(moments[0].text).toBe('Car 2 passes Car 1');
    // Car 2 drops back again because it pitted: no overtake for car 1.
    const pit = feed.update(snap([car(1, 1, 1, 110), car(2, 2, 1, 105, { inPit: true })], { clock: 10.2 }));
    expect(pit.filter((m) => m.kind === 'overtake' || m.kind === 'leader')).toHaveLength(0);
  });

  it('reports deslots, pit stops and fastest laps', () => {
    const feed = new BroadcastFeed();
    feed.update(snap([car(1, 1, 2, 100, { bestLap: 20 })], { clock: 30 }));
    const out = feed.update(snap([car(1, 1, 2, 101, { bestLap: 19.5, deslotted: true })], { clock: 30.1 }));
    expect(out.map((m) => m.kind).sort()).toEqual(['deslot', 'fastest']);
    const pitIn = feed.update(snap([car(1, 1, 2, 102, { bestLap: 19.5, pitTimer: 2 })], { clock: 31 }));
    expect(pitIn.map((m) => m.kind)).toEqual(['pit-in']);
    const pitOut = feed.update(snap([car(1, 1, 2, 103, { bestLap: 19.5 })], { clock: 33.5 }));
    expect(pitOut[0].kind).toBe('pit-out');
    expect(pitOut[0].text).toContain('2.5 s');
  });
});

describe('BroadcastDirector', () => {
  it('shows the grid from above during the start lights', () => {
    const d = new BroadcastDirector();
    const call = d.update(0.016, snap([car(1, 1, 0, 0), car(2, 2, 0, 0)], { phase: 'countdown' }), new RaceTiming());
    expect(call.shot).toBe('overview');
  });

  it('picks a close battle over the leader running alone', () => {
    const d = new BroadcastDirector();
    const timing = new RaceTiming();
    const cars = [car(1, 1, 1, 300), car(2, 2, 1, 120), car(3, 3, 1, 115)];
    timing.update(0, [car(1, 1, 0, 0), car(2, 2, 0, 0), car(3, 3, 0, 0)], LENGTH);
    // The leader is well clear: it passed these loops seconds earlier.
    timing.update(1, [car(1, 1, 1, 300)], LENGTH);
    timing.update(4, [car(2, 2, 1, 120), car(3, 3, 0, 470)], LENGTH);
    timing.update(4.2, cars, LENGTH);
    const call = d.update(0.016, snap(cars, { clock: 4.2 }), timing);
    expect(call.carId).toBe(3);
    expect(call.otherId).toBe(2);
    expect(call.caption).toContain('Battle for P2');
  });

  it('holds a shot for a few seconds, then cuts to a different angle', () => {
    const d = new BroadcastDirector();
    const timing = new RaceTiming();
    const s = snap([car(1, 1, 1, 100)], { clock: 5 });
    const first = d.update(0.016, s, timing);
    let call = first;
    for (let i = 0; i < 60; i++) call = d.update(0.05, s, timing);
    expect(call.cut).toBe(first.cut);
    for (let i = 0; i < 400 && call.cut === first.cut; i++) call = d.update(0.05, s, timing);
    expect(call.cut).toBeGreaterThan(first.cut);
    expect(call.shot === first.shot && call.carId === first.carId).toBe(false);
  });

  it('follows a pinned car until it is released', () => {
    const d = new BroadcastDirector();
    const timing = new RaceTiming();
    const s = snap([car(1, 1, 1, 100), car(2, 2, 1, 50)], { clock: 5 });
    d.pinned = 2;
    expect(d.update(0.016, s, timing).carId).toBe(2);
    d.pinned = null;
    // A car that left the session releases its pin by itself.
    d.pinned = 9;
    d.update(0.016, s, timing);
    expect(d.pinned).toBeNull();
  });
});

describe('standings gaps', () => {
  it('shows the interval to the car ahead in a race', () => {
    const timing = new RaceTiming();
    // One timing loop a second; car 2 runs 0.5 s behind car 1, car 3 1.25 s behind car 2.
    const step = LENGTH / TIMING_LOOPS;
    const at = (t: number, lag: number) => Math.max(0, t - lag) * step;
    let cars: CarVisual[] = [];
    for (let i = 0; i <= 240; i++) {
      const t = i * 0.05;
      cars = [car(1, 1, 1, at(t, 0)), car(2, 2, 1, at(t, 0.5)), car(3, 3, 1, at(t, 1.75))];
      timing.update(t, cars, LENGTH);
    }
    const gaps = standingsGaps({ type: 'race', phase: 'running' }, cars, timing, LENGTH);
    expect(gaps.get(1)).toBe('Leader');
    expect(gaps.get(2)).toBe('+0.500');
    expect(gaps.get(3)).toBe('+1.250');
  });

  it('keeps growing the gap of a car that has stopped', () => {
    const timing = new RaceTiming();
    const step = LENGTH / TIMING_LOOPS;
    let cars: CarVisual[] = [];
    // Both run together for 3 s, then car 2 stops dead while car 1 drives on.
    for (let i = 0; i <= 160; i++) {
      const t = i * 0.05;
      cars = [car(1, 1, 1, t * step), car(2, 2, 1, Math.min(t, 3) * step - 0.01)];
      timing.update(t, cars, LENGTH);
    }
    const gap = Number(standingsGaps({ type: 'race', phase: 'running' }, cars, timing, LENGTH).get(2));
    // 8 s on the clock; car 1 reached the loop past car 2's at 3 s.
    expect(gap).toBeGreaterThan(4.9);
  });

  it('shows no race gaps on the grid', () => {
    const gaps = standingsGaps({ type: 'race', phase: 'countdown' }, [car(1, 1, 0, 0)], new RaceTiming(), LENGTH);
    expect(gaps.size).toBe(0);
  });

  it('shows the best-lap gap to the fastest in practice and qualifying', () => {
    const cars = [car(1, 1, 3, 0, { bestLap: 20.1 }), car(2, 2, 3, 0, { bestLap: 20.6 }), car(3, 3, 1, 0)];
    const gaps = standingsGaps({ type: 'qualifying', phase: 'running' }, cars, new RaceTiming(), LENGTH);
    expect(gaps.get(1)).toBe('Fastest');
    expect(gaps.get(2)).toBe('+0.500');
    expect(gaps.has(3)).toBe(false);
  });
});
