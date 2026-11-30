import { describe, expect, it } from 'vitest';
import { validateMap } from '../src/track/MapFormat';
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
});
