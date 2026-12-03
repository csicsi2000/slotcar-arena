import { describe, expect, it } from 'vitest';
import { branchProfile } from '../src/track/TrackModel';
import { makeCenterStrip } from '../src/render/TrackRenderer';
import { DATA_BODIES, NUMBER_DECALS, extrudeProfile } from '../src/render/CarRenderer';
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

/**
 * The racing-number decals are flat planes hovering just off the sculpted
 * bodywork. If a plane is placed at — or worse inside — the body surface,
 * it z-fights with it and the number flickers as the car drives. These
 * tests sample the real body surfaces under every decal and assert the
 * plane clears them: never touching (min clearance), but never so far
 * above that the number looks like it floats (max clearance).
 */

/** Extruded bodywork silhouettes per style, mirroring CarRenderer.build().
 * Update together with NUMBER_DECALS when the bodies are resculpted. */
const BODY_PROFILES: Record<number, {
  pts: [number, number][];
  width: number;
  bevel: number;
  /** Longitudinal (z) offset of the extruded part. */
  z?: number;
}[]> = {
  0: [
    { pts: [[-1.3, 0.24], [1.46, 0.24], [1.54, 0.35], [0.85, 0.56], [0.18, 0.64], [-0.55, 0.64], [-0.85, 0.96], [-1.18, 0.92], [-1.32, 0.48]], width: 0.58, bevel: 0.06 },
    { pts: [[-0.95, 0.24], [0.45, 0.24], [0.58, 0.44], [0.35, 0.58], [-0.72, 0.54], [-1.02, 0.38]], width: 0.34, bevel: 0.05, z: 0.44 },
  ],
  1: [
    { pts: [[-1.35, 0.24], [1.36, 0.24], [1.44, 0.42], [1.18, 0.58], [0.55, 0.66], [-1.18, 0.72], [-1.38, 0.66]], width: 1.34, bevel: 0.07 },
    { pts: [[-0.95, 0.64], [0.55, 0.62], [0.18, 1.04], [-0.48, 1.04], [-1.08, 0.72]], width: 1.02, bevel: 0.06 },
    { pts: [[-0.52, 1.01], [0.15, 1.01], [0.05, 1.08], [-0.45, 1.08]], width: 0.88, bevel: 0.03 },
  ],
  2: [
    { pts: [[-1.38, 0.24], [1.42, 0.24], [1.48, 0.38], [0.95, 0.56], [-1.25, 0.58], [-1.38, 0.48]], width: 1.38, bevel: 0.06 },
    { pts: [[0.35, 0.48], [1.32, 0.38], [1.22, 0.64], [0.55, 0.66]], width: 0.36, bevel: 0.04, z: 0.48 },
    { pts: [[-1.32, 0.48], [-0.35, 0.48], [-0.52, 0.68], [-1.26, 0.66]], width: 0.36, bevel: 0.04, z: 0.48 },
    { pts: [[-0.78, 0.54], [0.62, 0.52], [0.22, 0.96], [-0.32, 0.96], [-0.82, 0.62]], width: 0.76, bevel: 0.06 },
    { pts: [[-1.26, 0.58], [-0.3, 0.92], [-0.45, 1.08], [-1.26, 1.08]], width: 0.05, bevel: 0.01 },
  ],
  3: [
    { pts: [[-1.36, 0.26], [1.38, 0.26], [1.4, 0.58], [1.26, 0.66], [0.42, 0.68], [-1.22, 0.72], [-1.38, 0.66]], width: 1.36, bevel: 0.06 },
    { pts: [[-0.86, 0.68], [0.44, 0.66], [0.16, 1.08], [-0.54, 1.08], [-0.95, 0.72]], width: 1.08, bevel: 0.05 },
    { pts: [[-0.56, 1.05], [0.15, 1.05], [0.06, 1.12], [-0.48, 1.12]], width: 0.96, bevel: 0.03 },
  ],
};

/** Detail boxes ([size, position]) that sit anywhere near the decals. */
const BODY_BOXES: Record<number, [number, number, number][]> = {
  0: [
    [[0.05, 0.22, 0.04], [0.22, 0.74, 0]],  // nose crest pylon
    [[0.05, 0.03, 1.38], [0.95, 0.34, 0]],   // front wishbone
    [[0.05, 0.03, 1.38], [0.83, 0.42, 0]],   // front wishbone
  ],
  1: [
    [[2.1, 0.08, 1.44], [0, 0.25, 0]],       // side skirt
    [[0.14, 0.1, 0.18], [0.28, 0.78, 0.7]],  // door mirror
    [[0.14, 0.1, 0.18], [0.28, 0.78, -0.7]], // door mirror
    [[0.12, 0.44, 0.04], [-1.16, 0.94, 0.36]], // wing mount
    [[0.12, 0.44, 0.04], [-1.16, 0.94, -0.36]], // wing mount
  ],
  2: [
    [[0.36, 0.05, 1.44], [-1.28, 1.06, 0]],    // rear wing
    [[0.46, 0.48, 0.04], [-1.26, 0.86, 0.72]], // wing endplate
    [[0.46, 0.48, 0.04], [-1.26, 0.86, -0.72]], // wing endplate
  ],
  3: [
    [[0.52, 0.14, 0.38], [0.72, 0.72, 0]],  // supercharger
  ],
};

// The data-driven styles are checked against the exact geometry the
// renderer builds (mirrored parts and boxes included).
for (const [styleStr, body] of Object.entries(DATA_BODIES)) {
  const style = Number(styleStr);
  BODY_PROFILES[style] = body.parts.flatMap((p) => {
    const part = { pts: p.pts, width: p.width, bevel: p.bevel, z: p.z };
    return p.mirror ? [part, { ...part, z: -(p.z ?? 0) }] : [part];
  });
  BODY_BOXES[style] = body.boxes.flatMap((b) => {
    const box: [number, number, number][] = [b.size, b.pos];
    return b.mirror ? [box, [b.size, [b.pos[0], b.pos[1], -b.pos[2]]] as [number, number, number][]] : [box];
  });
}

/** Highest point of a polygon's outline at the given x (-Infinity if the
 * outline does not span x at all). */
function outlineYAt(pts: [number, number][], x: number): number {
  let best = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[(i + 1) % pts.length]!;
    if (x1 === x2) continue;
    if (x < Math.min(x1, x2) || x > Math.max(x1, x2)) continue;
    best = Math.max(best, y1 + ((x - x1) / (x2 - x1)) * (y2 - y1));
  }
  return best;
}

/** Conservative upper bound of an extruded part's top surface at x: the
 * bevel expands the outline outward, and a vertical bevel offset is never
 * smaller than the true perpendicular one. */
function surfaceTopAt(part: (typeof BODY_PROFILES)[0][number], x: number): number {
  const y = outlineYAt(part.pts, x);
  return y === -Infinity ? -Infinity : y + part.bevel;
}

describe('car number decals', () => {
  for (const styleStr of Object.keys(NUMBER_DECALS)) {
    const style = Number(styleStr);
    const decal = NUMBER_DECALS[style]!;

    it(`style ${style}: top roundel clears the bodywork without floating`, () => {
      const half = decal.top.size / 2;
      const slope = Math.tan(decal.top.tilt);
      const planeY = (x: number) => decal.top.y - slope * (x - decal.top.x);

      // Highest surface under the decal footprint at each x.
      let minClear = Infinity;
      let maxClear = -Infinity;
      for (let x = decal.top.x - half; x <= decal.top.x + half + 1e-9; x += 0.01) {
        let surface = -Infinity;
        for (const part of BODY_PROFILES[style] ?? []) {
          const zc = part.z ?? 0;
          if (zc + part.width / 2 + part.bevel < -half || zc - part.width / 2 - part.bevel > half) continue;
          surface = Math.max(surface, surfaceTopAt(part, x));
        }
        if (surface === -Infinity) continue;
        const clear = planeY(x) - surface;
        minClear = Math.min(minClear, clear);
        maxClear = Math.max(maxClear, clear);
      }
      // A gap under ~5mm risks z-fighting at grazing camera angles; one
      // over ~9cm makes the roundel look like a sticker in mid-air.
      expect(minClear).toBeGreaterThanOrEqual(0.005);
      expect(maxClear).toBeLessThanOrEqual(0.09);

      // Near-decal boxes must pass fully below (or above) the plane.
      for (const [size, pos] of BODY_BOXES[style] ?? []) {
        const [sx, sy, sz] = size;
        const [px, py, pz] = pos;
        const xOver = px - sx / 2 < decal.top.x + half && px + sx / 2 > decal.top.x - half;
        const zOver = pz - sz / 2 < half && pz + sz / 2 > -half;
        if (!xOver || !zOver) continue;
        const xHi = Math.min(px + sx / 2, decal.top.x + half);
        const xLo = Math.max(px - sx / 2, decal.top.x - half);
        const below = py + sy / 2 + 0.005 <= planeY(xHi);
        const above = py - sy / 2 - 0.005 >= planeY(xLo);
        expect(below || above, `box ${size}@${pos} intersects the roundel`).toBe(true);
      }
    });

    it(`style ${style}: top roundel never overhangs the panel it sits on`, () => {
      // Every slice of the decal needs a part under it as wide as the decal
      // itself — a roundel wider than the nose hangs in the air.
      const half = decal.top.size / 2;
      for (let x = decal.top.x - half; x <= decal.top.x + half + 1e-9; x += 0.02) {
        const covered = (BODY_PROFILES[style] ?? []).some((part) => {
          const zc = part.z ?? 0;
          const reach = part.width / 2 + part.bevel;
          return outlineYAt(part.pts, x) > -Infinity && zc - reach <= -half && zc + reach >= half;
        });
        expect(covered, `x=${x.toFixed(2)} is unsupported`).toBe(true);
      }
    });

    if (!decal.side) {
      it(`style ${style}: open-wheeler has no side numbers`, () => {
        expect(decal.side).toBeNull();
      });
      continue;
    }
    const side = decal.side;

    it(`style ${style}: side numbers clear the widest flank panel`, () => {
      const half = side.size / 2;
      for (const part of BODY_PROFILES[style] ?? []) {
        const zc = part.z ?? 0;
        const xs = part.pts.map((p) => p[0]);
        const ys = part.pts.map((p) => p[1]);
        const xOver = Math.min(...xs) - part.bevel < side.x + half && Math.max(...xs) + part.bevel > side.x - half;
        const yOver = Math.min(...ys) - part.bevel < side.y + half && Math.max(...ys) + part.bevel > side.y - half;
        if (!xOver || !yOver) continue;
        expect(side.z, `part z-extent overlaps the side plane`).toBeGreaterThanOrEqual(zc + part.width / 2 + 0.005);
      }
      // Boxes whose x and y windows overlap the side number must not
      // straddle its plane.
      for (const [size, pos] of BODY_BOXES[style] ?? []) {
        const [sx, sy, sz] = size;
        const [px, py, pz] = pos;
        const xOver = px - sx / 2 < side.x + half && px + sx / 2 > side.x - half;
        const yOver = py - sy / 2 < side.y + half && py + sy / 2 > side.y - half;
        const straddle = Math.abs(pz) - sz / 2 <= side.z && Math.abs(pz) + sz / 2 >= side.z;
        expect(
          !(xOver && yOver && straddle),
          `box ${size}@${pos} clips the side number`,
        ).toBe(true);
      }
    });
  }

  it('every decal layout keeps the extruded parts buildable', () => {
    // Smoke: the mirrored geometry specs are valid ExtrudeGeometry inputs.
    for (const parts of Object.values(BODY_PROFILES)) {
      for (const part of parts) {
        const geo = extrudeProfile(part.pts, part.width, part.bevel);
        expect(geo.getAttribute('position').count).toBeGreaterThan(0);
        geo.dispose();
      }
    }
  });
});
