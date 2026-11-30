import { describe, expect, it } from 'vitest';
import { branchProfile } from '../src/track/TrackModel';
import { makeCenterStrip } from '../src/render/TrackRenderer';
import { makeTrack } from './helpers';

/**
 * Branch centre curves clamp their progress to [0, 1], so just before the
 * branch mouth they report the far lane — a full lane-width jump at the
 * strip's first vertex. The width-scaling slope must never sample across
 * that jump, or the strip's first cross-section explodes into a huge
 * stripe sprayed across (and far past) the road.
 */
describe('makeCenterStrip', () => {
  it('keeps a branch strip at true width at a discontinuous branch mouth', () => {
    const track = makeTrack();
    const startS = track.length * 0.5;
    const fromLat = track.laneOffset(0);
    const toLat = track.laneOffset(1);
    const center = (s: number) => {
      const u = Math.max(0, Math.min(1, track.forwardDistance(startS, s) / 9));
      return fromLat + (toLat - fromLat) * branchProfile(u);
    };

    const geo = makeCenterStrip(track, startS, 9, center, -0.19, 0.19, 0.03, () => 0);
    const pos = geo.getAttribute('position');

    // Each cross-section is a consecutive vertex pair; its on-road width is
    // 0.38 m plus a little for the diagonal of the S-curve. Before the fix
    // the first cross-section was ~12 m wide.
    let maxWidth = 0;
    for (let i = 0; i < pos.count; i += 2) {
      const dx = pos.getX(i) - pos.getX(i + 1);
      const dz = pos.getZ(i) - pos.getZ(i + 1);
      maxWidth = Math.max(maxWidth, Math.hypot(dx, dz));
    }
    expect(maxWidth).toBeLessThan(0.6);
  });

  it('still widens a strip that runs diagonally across the road', () => {
    const track = makeTrack();
    const startS = track.length * 0.25;
    const length = 9;
    // A steady diagonal drift of one lane width over 9 m — slope ~0.36, so
    // the true-width scaling must widen the strip a little compared with a
    // lane-parallel one, without ever exploding it.
    const diag = makeCenterStrip(
      track, startS, length,
      (s) => -1.6 + 3.2 * Math.max(0, Math.min(1, track.forwardDistance(startS, s) / length)),
      -0.19, 0.19, 0.03, () => 0,
    );
    const flat = makeCenterStrip(track, startS, length, () => -1.6, -0.19, 0.19, 0.03, () => 0);
    const width = (geo: typeof diag, i: number) => {
      const pos = geo.getAttribute('position');
      return Math.hypot(pos.getX(i) - pos.getX(i + 1), pos.getZ(i) - pos.getZ(i + 1));
    };
    const mid = Math.floor((diag.getAttribute('position').count / 4)) * 2;
    expect(width(diag, mid)).toBeGreaterThan(width(flat, mid));
    expect(width(diag, mid)).toBeLessThan(0.6);
  });
});
