import { describe, expect, it } from 'vitest';
import {
  buildCoachReport, coachTip, compareLifts, findLiftZones, LapTraceRecorder, resampleTrace, traceFromGhost,
  TRACE_STEP, type SpeedTrace,
} from '../src/game/Coach';
import { GHOST_STEP } from '../src/game/Ghost';
import { computeReferenceLap } from '../src/game/Medals';
import { coachChartSvg, cornerLabel } from '../src/ui/LiftCoach';
import { testMap } from './helpers';

const LENGTH = 600;

/**
 * A synthetic lap: flat out at 40 m/s, and for each corner a lift at `lift`
 * scrubbing ~20 m/s² down to `apexSpeed` at `apex`, then accelerating back.
 */
function lap(corners: { lift: number; apex: number; apexSpeed?: number }[]): SpeedTrace {
  const points: { d: number; v: number }[] = [];
  for (let d = 0; d <= LENGTH; d += 1) {
    let v = 40;
    for (const c of corners) {
      const low = c.apexSpeed ?? 22;
      if (d >= c.lift && d <= c.apex) v = Math.min(v, 40 - ((40 - low) * (d - c.lift)) / (c.apex - c.lift));
      if (d > c.apex && d < c.apex + 60) v = Math.min(v, low + ((40 - low) * (d - c.apex)) / 60);
    }
    points.push({ d, v });
  }
  return resampleTrace(points, LENGTH);
}

describe('lift detection', () => {
  it('finds each lift at the speed peak before a corner', () => {
    const zones = findLiftZones(lap([{ lift: 100, apex: 150 }, { lift: 380, apex: 420 }]));
    expect(zones).toHaveLength(2);
    expect(zones[0].lift).toBeGreaterThanOrEqual(100 - TRACE_STEP);
    expect(zones[0].lift).toBeLessThanOrEqual(100 + TRACE_STEP);
    expect(zones[0].apex).toBeCloseTo(150, -1);
    expect(zones[1].lift).toBeCloseTo(380, -1);
    expect(zones[0].apexSpeed).toBeLessThan(24);
  });

  it('ignores small wobbles of a held throttle', () => {
    const points = Array.from({ length: LENGTH }, (_, d) => ({ d, v: 40 + Math.sin(d / 7) * 0.8 }));
    expect(findLiftZones(resampleTrace(points, LENGTH))).toEqual([]);
  });

  it('pairs lifts with the reference corner by corner: early, late, match, flat and extra', () => {
    const ref = lap([{ lift: 100, apex: 150 }, { lift: 300, apex: 340 }, { lift: 480, apex: 520 }]);
    const you = lap([{ lift: 84, apex: 150 }, { lift: 310, apex: 342 }, { lift: 230, apex: 250, apexSpeed: 30 }]);
    const corners = compareLifts(you, ref);
    const byCorner = (n: number) => corners.find((c) => c.corner === n)!;
    expect(byCorner(1).verdict).toBe('early');
    expect(byCorner(1).delta!).toBeCloseTo(-16, -1);
    expect(byCorner(2).verdict).toBe('late');
    expect(byCorner(2).delta!).toBeCloseTo(10, -1);
    expect(byCorner(3).verdict).toBe('missed');
    const extra = corners.find((c) => c.verdict === 'extra')!;
    expect(extra.lift!).toBeCloseTo(230, -1);
    // Corners come out in lap order.
    expect(corners.map((c) => c.refLift ?? c.lift)).toEqual([...corners.map((c) => c.refLift ?? c.lift)].sort((a, b) => a! - b!));

    const same = compareLifts(ref, ref);
    expect(same.every((c) => c.verdict === 'match' && c.delta === 0)).toBe(true);
  });

  it('gives one headline tip, deslots first', () => {
    const ref = lap([{ lift: 100, apex: 150 }]);
    const early = compareLifts(lap([{ lift: 80, apex: 150 }]), ref);
    expect(coachTip(early, [])).toMatch(/Corner 1: you lifted 2\d m early/);
    const late = compareLifts(lap([{ lift: 115, apex: 152 }]), ref);
    expect(coachTip(late, [])).toMatch(/late/);
    expect(coachTip(compareLifts(ref, ref), [])).toMatch(/matches/);
    expect(coachTip(late, [150])).toMatch(/came off at corner 1/);
    expect(cornerLabel(early[0])).toMatch(/^T1 −2\d m$/);
  });
});

describe('speed traces', () => {
  it('reads speed back from ghost frames', () => {
    const frames: number[] = [];
    for (let i = 0; i * GHOST_STEP * 30 < 300; i++) frames.push(Math.round(i * GHOST_STEP * 30 * 100) / 100, 0);
    const trace = traceFromGhost(frames, 300);
    const known = trace.v.filter(Number.isFinite);
    expect(known.length).toBe(trace.v.length);
    for (const v of known) expect(v).toBeCloseTo(30, 0);
  });

  it('records the local car lap by lap, with deslot points, from the first whole lap', () => {
    const rec = new LapTraceRecorder();
    const L = 200;
    let s = L - 5;
    let lap = 0;
    let lastLap = 0;
    let done = null;
    const laps: ReturnType<LapTraceRecorder['update']>[] = [];
    for (let i = 0; i < 4000; i++) {
      s += 25 * GHOST_STEP / 2;
      if (s >= L) {
        s -= L;
        lap++;
        if (lap >= 2) lastLap = 20;
      }
      const deslotted = lap === 1 && s > 120 && s < 130;
      done = rec.update(i * GHOST_STEP / 2, { s: deslotted ? 120 : s, lap, lastLap, deslotted }, L);
      if (done) laps.push(done);
      if (laps.length >= 2) break;
    }
    expect(laps).toHaveLength(2);
    expect(laps[0]!.deslots).toHaveLength(1);
    expect(laps[0]!.deslots[0]).toBeCloseTo(120, -1);
    expect(laps[1]!.deslots).toEqual([]);
    expect(laps[0]!.lapTime).toBe(20);
    expect(laps[1]!.v.filter(Number.isFinite).every((v) => Math.abs(v - 25) < 0.5)).toBe(true);
  });

  it('coaches a real reference lap against itself as a perfect match', () => {
    const ref = computeReferenceLap(testMap())!;
    const length = ref.frames![ref.frames!.length - 2] - ref.frames![0];
    const trace = traceFromGhost(ref.frames!, length);
    const zones = findLiftZones(trace);
    expect(zones.length).toBeGreaterThan(0);
    const report = buildCoachReport({ ...trace, lapTime: ref.lapTime, deslots: [] }, trace, 'reference', ref.lapTime);
    expect(report.corners.every((c) => c.verdict === 'match')).toBe(true);
    const svg = coachChartSvg(report);
    expect(svg).toContain('<svg');
    expect(svg).toContain('lc-mark lc-match');
  });
});
