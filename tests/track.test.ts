import { describe, expect, it } from 'vitest';
import { validateMap } from '../src/track/MapFormat';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel, zoneIndex } from '../src/track/TrackModel';
import { makeTrack, testMap } from './helpers';

describe('TrackModel', () => {
  it('maps road lanes and the pit lane to consistent lateral offsets', () => {
    const track = makeTrack();
    expect(track.laneOffset(0)).toBeCloseTo(-track.laneWidth / 2, 6);
    expect(track.laneOffset(1)).toBeCloseTo(track.laneWidth / 2, 6);
    expect(track.isPitLane(track.pitLane)).toBe(true);
    expect(track.laneOffset(track.pitLane)).toBeCloseTo(track.pitOffset, 6);
    expect(track.roadEdgeLane).toBe(1);
  });

  it('detects lane-change markers crossed between two positions', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones[1];
    expect(track.crossedLaneChanges(zone.s - 2, zone.s - 1).length).toBe(0);
    const crossed = track.crossedLaneChanges(zone.s - 1, zone.s + 1);
    expect(crossed.length).toBe(1);
    expect(crossed[0].s).toBe(zone.s);
  });

  it('handles a pit zone that wraps around the start line', () => {
    const map = testMap();
    map.pit = { start: 0.95, end: 0.15 };
    const track = makeTrack(map);
    expect(track.inPitZone(track.wrapS(0.98 * track.length))).toBe(true);
    expect(track.inPitZone(track.wrapS(0.05 * track.length))).toBe(true);
    expect(track.inPitZone(track.wrapS(0.5 * track.length))).toBe(false);
  });

  it('rejects maps whose control points have no usable length', () => {
    const map = testMap();
    map.points = [
      { x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 },
    ];
    const result = validateMap(map);
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toMatch(/close together|usable area/);
  });

  it('projects world points back onto the correct lane', () => {
    const track = makeTrack();
    const s = 0.35 * track.length;
    for (const lane of [0, 1, track.pitLane]) {
      const lateral = track.laneOffset(lane);
      const p = track.pointAt(s, lateral);
      const proj = track.project(p);
      expect(Math.abs(proj.s - s)).toBeLessThan(2);
      expect(proj.lateral).toBeCloseTo(lateral, 1);
    }
  });

  it('glides cars across the start line instead of hopping over it', () => {
    // The lap's last stretch is the closing segment between the final sample
    // and sample 0. Bracketing it with the second-to-last sample clamped the
    // interpolation to the final sample's position, freezing a car there for
    // that whole stretch and snapping it forward at the wrap — a visible hop
    // on every start-line crossing.
    const track = makeTrack();
    const L = track.length;
    const step = 0.02;
    let prev = track.pointAt(L - 2, 0);
    for (let u = L - 2 + step; u <= L + 2; u += step) {
      const pos = track.pointAt(track.wrapS(u), 0);
      const moved = Math.hypot(pos.x - prev.x, pos.z - prev.z);
      expect(moved).toBeLessThan(step * 1.5);
      prev = pos;
    }
  });

  it('keeps every built-in circuit free of sample-to-sample curvature wiggle', () => {
    // Spline wiggle between unevenly spaced control points used to survive
    // sampling and turned into fake grip demand at speed, deslotting cars on
    // flat straights. Smoothing must remove fast oscillation while genuine
    // direction changes pass through a smooth zero crossing.
    for (const map of BUILTIN_MAPS) {
      const track = new TrackModel(map);
      const k = track.samples.map((s) => s.curvature);
      for (let i = 0; i < k.length; i++) {
        const a = k[i];
        const b = k[(i + 1) % k.length];
        if (Math.sign(a) !== Math.sign(b) && Math.abs(a) > 5e-3 && Math.abs(b) > 5e-3) {
          throw new Error(`${map.name}: curvature oscillates between samples ${i} and ${i + 1}`);
        }
      }
    }
  });

  it('still preserves genuine alternating corners on the esses circuit', () => {
    const map = BUILTIN_MAPS.find((m) => m.id === 'builtin_esses_eight')!;
    const track = new TrackModel(map);
    const k = track.samples.map((s) => s.curvature);
    expect(Math.max(...k)).toBeGreaterThan(0.02);
    expect(Math.min(...k)).toBeLessThan(-0.02);
  });

  it('reports the surface pitch along the lap so cars can angle on slopes', () => {
    // A circuit without elevations is table-flat: no pitch anywhere.
    const flat = makeTrack();
    expect(flat.slopeAt(0)).toBe(0);
    expect(flat.slopeAt(flat.length * 0.5)).toBe(0);

    // A climb, a plateau, then the descent — built on the test oval.
    const hilly = testMap();
    hilly.elevations = [
      { at: 0, height: 0 }, { at: 0.30, height: 0 }, { at: 0.40, height: 5.2 },
      { at: 0.60, height: 5.2 }, { at: 0.70, height: 0 },
    ];
    const bridge = makeTrack(hilly);
    const at = (frac: number) => frac * bridge.length;
    expect(bridge.slopeAt(at(0.345))).toBeGreaterThan(0.02);
    expect(bridge.slopeAt(at(0.45))).toBeCloseTo(0, 2);
    expect(bridge.slopeAt(at(0.65))).toBeLessThan(-0.02);
    expect(bridge.slopeAt(at(0.1))).toBeCloseTo(0, 2);
  });
});

describe('bank zones', () => {
  const DEG = Math.PI / 180;
  /** Largest |bank| (degrees) over lap fractions [from, to], kept `pad` away from the ends. */
  const maxBank = (track: TrackModel, from: number, to: number, pad = 0.07) => {
    let m = 0;
    for (const sample of track.samples) {
      const f = sample.s / track.length;
      const inside = from <= to ? f >= from + pad && f <= to - pad : f >= from + pad || f <= to - pad;
      if (inside) m = Math.max(m, Math.abs(track.bankAt(sample.s)) / DEG);
    }
    return m;
  };

  it('finds the zone a lap fraction is in, including zones that wrap the line', () => {
    const zones = [{ from: 0.2, to: 0.4, banking: 10 }, { from: 0.9, to: 0.1, banking: 0 }];
    expect(zoneIndex(zones, 0.3)).toBe(0);
    expect(zoneIndex(zones, 0.4)).toBe(-1);
    expect(zoneIndex(zones, 0.95)).toBe(1);
    expect(zoneIndex(zones, 0.05)).toBe(1);
    expect(zoneIndex(zones, 0.5)).toBe(-1);
    expect(zoneIndex([], 0.5)).toBe(-1);
  });

  it('leaves maps without zones exactly as banked as before', () => {
    const banked = { ...testMap(), banking: 20 };
    const plain = makeTrack(banked);
    const empty = makeTrack({ ...banked, bankZones: [] });
    for (const sample of plain.samples) expect(empty.bankAt(sample.s)).toBe(plain.bankAt(sample.s));
    expect(plain.hasBanking).toBe(true);
    expect(makeTrack().hasBanking).toBe(false);
  });

  it('flattens a stretch of a banked map', () => {
    const track = makeTrack({ ...testMap(), banking: 20, bankZones: [{ from: 0.5, to: 1, banking: 0 }] });
    expect(maxBank(track, 0, 0.5)).toBeGreaterThan(15);
    expect(maxBank(track, 0.5, 1)).toBe(0);
  });

  it('banks a stretch of an otherwise flat map, against its own tightest corner', () => {
    const track = makeTrack({ ...testMap(), bankZones: [{ from: 0.5, to: 1, banking: 12 }] });
    expect(track.hasBanking).toBe(true);
    expect(maxBank(track, 0, 0.5)).toBe(0);
    expect(maxBank(track, 0.5, 1)).toBeGreaterThan(8);
    expect(maxBank(track, 0.5, 1)).toBeLessThanOrEqual(12.001);
  });

  it('handles a zone that wraps round the start line', () => {
    const track = makeTrack({ ...testMap(), banking: 20, bankZones: [{ from: 0.75, to: 0.25, banking: 0 }] });
    expect(maxBank(track, 0.75, 0.25)).toBe(0);
    expect(maxBank(track, 0.25, 0.75)).toBeGreaterThan(15);
  });

  it('keeps well-formed zones from a map file and drops the rest', () => {
    const result = validateMap({
      ...testMap(),
      bankZones: [
        { from: -0.5, to: 0.5, banking: 45 },
        { from: 0.3, to: 0.3, banking: 5 },
        { from: 'x', to: 0.2, banking: 5 },
        null,
        { from: 0.6, to: 0.8, banking: 12.34 },
      ],
    });
    expect(result.ok).toBe(true);
    expect(result.map!.bankZones).toEqual([
      { from: 0, to: 0.5, banking: 30 },
      { from: 0.6, to: 0.8, banking: 12.3 },
    ]);
    expect('bankZones' in validateMap(testMap()).map!).toBe(false);
    expect('bankZones' in validateMap({ ...testMap(), bankZones: 'nope' }).map!).toBe(false);
  });
});
