/**
 * Prints geometry stats for every built-in circuit: lap length, tightest
 * corners, crossings and where pit / safety lanes land — plus an ASCII map
 * and, for circuits authored in src/track (the piece-built ones), a
 * corner-by-corner curvature plateau check: every designed corner must hold
 * one flat curvature through its middle instead of sharpening mid-turn.
 * Run with
 *   npx vite-node scripts/analyze-tracks.ts
 */
import { BUILTIN_CORNERS, BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';

/** ASCII map so a spec's shape can be eyeballed while tuning it. */
function plot(track: TrackModel, width = 78): string {
  const b = track.bounds();
  const spanX = Math.max(1e-6, b.maxX - b.minX);
  const spanZ = Math.max(1e-6, b.maxZ - b.minZ);
  const cols = width;
  const rows = Math.max(8, Math.round((width * spanZ) / (spanX * 2)));
  const grid: string[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ' '));
  const put = (x: number, z: number, ch: string) => {
    const c = Math.min(cols - 1, Math.max(0, Math.round(((x - b.minX) / spanX) * (cols - 1))));
    const r = Math.min(rows - 1, Math.max(0, Math.round(((z - b.minZ) / spanZ) * (rows - 1))));
    if (grid[r][c] === ' ') grid[r][c] = ch;
  };
  for (const s of track.samples) put(s.pos.x, s.pos.z, '·');
  // corners: number by order; crossings: X; start: S
  const corners = BUILTIN_CORNERS[track.map.id] ?? [];
  corners.forEach((c, i) => {
    const mid = track.wrapS(((c.from + c.to) / 2) * track.length);
    put(track.pointAt(mid).x, track.pointAt(mid).z, String((i + 1) % 10));
  });
  for (const c of track.crossings) put(c.pos.x, c.pos.z, 'X');
  put(track.pointAt(0).x, track.pointAt(0).z, 'S');
  return grid.map((row) => row.join('')).join('\n');
}

/**
 * For each designed corner: sample the smoothed curvature through the middle
 * half of the corner. The spline deliberately blends entry and exit from the
 * straight into the arc, so the ends are allowed to be gentler than the design
 * radius — what must never happen is the bend getting *sharper* than its
 * design radius mid-turn, which is what used to deslot cars. Report the
 * effective mid-corner radius too, so an over-smoothed corner (much wider
 * than authored) is visible.
 */
function plateauReport(track: TrackModel, name: string): void {
  const corners = BUILTIN_CORNERS[track.map.id] ?? [];
  if (!corners.length) return;
  console.log('  designed corners (mid-corner curvature vs design):');
  let worstSharpening = 0;
  for (const c of corners) {
    const L = track.length;
    const span = c.to > c.from ? c.to - c.from : c.to + 1 - c.from;
    // Middle 50% of the designed arc: clear of both entry and exit blends.
    const s0 = (c.from + span * 0.25) * L;
    const s1 = (c.from + span * 0.75) * L;
    const design = 1 / c.radius;
    let peak = 0;
    let sum = 0;
    let n = 0;
    for (let s = s0; s <= s1; s += 0.5) {
      const k = Math.abs(track.curvatureAt(s));
      peak = Math.max(peak, k);
      sum += k;
      n++;
    }
    const sharpening = peak / design - 1;
    worstSharpening = Math.max(worstSharpening, sharpening);
    if (sharpening > 0.2) {
      console.log(`    ! ${c.name}: design R=${c.radius.toFixed(1)}, mid ~R=${(n ? 1 / (sum / n) : 0).toFixed(1)}, sharper by ${(sharpening * 100).toFixed(0)}%`);
    }
  }
  console.log(`    worst mid-corner sharpening: ${(worstSharpening * 100).toFixed(0)}%${worstSharpening < 0.2 ? ' ✓ never sharpens mid-turn' : ''}`);
}

for (const map of BUILTIN_MAPS) {
  const track = new TrackModel(map);
  const L = track.length;
  let maxK = 0;
  for (const sample of track.samples) maxK = Math.max(maxK, Math.abs(sample.curvature));
  const b = track.bounds();
  console.log(`\n${map.name}  L=${L.toFixed(0)}m  points=${map.points.length}  size=${(b.maxX - b.minX).toFixed(0)}x${(b.maxZ - b.minZ).toFixed(0)}  minR=${(1 / maxK).toFixed(1)}m`);
  console.log(plot(track));
  plateauReport(track, map.name);
  console.log('  crossings:', track.crossings.map((c) =>
    `${(c.sA / L * 100).toFixed(0)}%x${(c.sB / L * 100).toFixed(0)}% angle ${(c.angle * 180 / Math.PI).toFixed(0)}° dy=${(track.heightAtS(c.sA) - track.heightAtS(c.sB)).toFixed(1)}`).join(', ') || 'none');
  const straightness = (from: number, len: number) => {
    let worst = 0;
    for (let s = 0; s <= len; s += 2) worst = Math.max(worst, Math.abs(track.curvatureAt(from + s)));
    return worst;
  };
  console.log(`  pit ${(map.pit.start * 100).toFixed(0)}-${(map.pit.end * 100).toFixed(0)}%  maxK=${straightness(track.pitEntryS, track.forwardDistance(track.pitEntryS, track.pitExitS) + 16).toFixed(3)}  pitLen=${track.forwardDistance(track.pitEntryS, track.pitExitS).toFixed(0)}m`);
  console.log(`  safety lane ${(track.safetyLaneStartS / L * 100).toFixed(0)}%  maxK=${straightness(track.safetyLaneStartS, 62).toFixed(3)}  y=${track.sampleAt(track.safetyLaneStartS).y.toFixed(1)}..${track.sampleAt(track.safetyLaneEndS).y.toFixed(1)}`);
  console.log(`  grid maxK=${straightness(L - 70, 70).toFixed(3)}  lane changes: ${track.laneChangeZones.map((z) => `${(z.s / L * 100).toFixed(0)}%:k${Math.abs(track.curvatureAt(z.s)).toFixed(3)}`).join(' ')}`);
}
