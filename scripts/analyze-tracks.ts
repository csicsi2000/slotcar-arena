/**
 * Prints geometry stats for every built-in circuit: lap length, tightest
 * corners, crossings and where pit / safety lanes land. Run with
 *   npx vite-node scripts/analyze-tracks.ts
 */
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';

for (const map of BUILTIN_MAPS) {
  const track = new TrackModel(map);
  const L = track.length;
  const corners: { s: number; r: number }[] = [];
  let maxK = 0;
  for (const sample of track.samples) maxK = Math.max(maxK, Math.abs(sample.curvature));
  // Local curvature maxima = corner apexes.
  const n = track.samples.length;
  for (let i = 0; i < n; i++) {
    const k = Math.abs(track.samples[i].curvature);
    if (k < 0.012) continue;
    let peak = true;
    for (let d = -12; d <= 12; d++) {
      if (d && Math.abs(track.samples[(i + d + n) % n].curvature) > k) { peak = false; break; }
    }
    if (peak) corners.push({ s: track.samples[i].s, r: 1 / k });
  }
  const b = track.bounds();
  console.log(`\n${map.name}  L=${L.toFixed(0)}m  size=${(b.maxX - b.minX).toFixed(0)}x${(b.maxZ - b.minZ).toFixed(0)}  minR=${(1 / maxK).toFixed(1)}m`);
  console.log('  corners (lap%, radius m, limit km/h):', corners.map((c) =>
    `${(c.s / L * 100).toFixed(0)}%:${c.r.toFixed(0)}/${(track.cornerSpeedLimit(c.s) * 3.6).toFixed(0)}`).join('  '));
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
