/**
 * Draft-mode ASCII plotter and sanity report for authoring specs: fillets
 * each corner polygon, draws the driven centreline and prints the filleted
 * straight lengths, net turn and the tightest corner. Run with
 *   npx vite-node scripts/plot-tracks.ts [name-filter]
 */
import { ALL_SPECS, CIRCUIT_SCALE, polygonToElements } from '../src/track/circuitSpecs';

const filter = (process.argv[2] ?? '').toLowerCase();

for (const spec of ALL_SPECS) {
  if (filter && !spec.name.toLowerCase().includes(filter)) continue;
  let elements;
  try {
    // Fillet the polygon exactly as the game builds it: stretched by the
    // circuit scale, corner radii kept.
    elements = polygonToElements(spec.points.map((p) => ({ ...p, x: p.x * CIRCUIT_SCALE, z: p.z * CIRCUIT_SCALE })));
  } catch (err) {
    console.log(`\n${spec.name}: ${(err as Error).message}`);
    continue;
  }

  // Sample the filleted path.
  const pts: { x: number; z: number }[] = [{ x: 0, z: 0 }];
  let x = 0, z = 0, h = 0, turn = 0;
  const straights: number[] = [];
  for (const el of elements) {
    if (el.t === 'straight') {
      straights.push(el.len);
      const steps = Math.max(1, Math.ceil(el.len / 6));
      for (let k = 1; k <= steps; k++) {
        pts.push({ x: x + Math.cos(h) * (el.len * k) / steps, z: z + Math.sin(h) * (el.len * k) / steps });
      }
      x += Math.cos(h) * el.len;
      z += Math.sin(h) * el.len;
    } else {
      const sign = el.dir === 'L' ? 1 : -1;
      const th = (el.deg * Math.PI) / 180;
      const cx = x - Math.sin(h) * sign * el.r;
      const cz = z + Math.cos(h) * sign * el.r;
      const steps = Math.max(6, Math.ceil(el.deg / 6));
      for (let k = 1; k <= steps; k++) {
        const phi = (th * k) / steps * sign;
        const vx = x - cx, vz = z - cz;
        pts.push({ x: cx + vx * Math.cos(phi) - vz * Math.sin(phi), z: cz + vx * Math.sin(phi) + vz * Math.cos(phi) });
      }
      const vx = x - cx, vz = z - cz;
      x = cx + vx * Math.cos(th * sign) - vz * Math.sin(th * sign);
      z = cz + vx * Math.sin(th * sign) + vz * Math.cos(th * sign);
      h += sign * th;
      turn += sign * el.deg;
    }
  }
  const gap = Math.hypot(x, z);
  const minR = Math.min(...elements.filter((e) => e.t === 'arc').map((e) => (e as { r: number }).r));
  const minS = Math.min(...straights);

  const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
  const minX = Math.min(...xs, 0), maxX = Math.max(...xs, 0);
  const minZ = Math.min(...zs, 0), maxZ = Math.max(...zs, 0);
  const spanX = Math.max(1e-6, maxX - minX), spanZ = Math.max(1e-6, maxZ - minZ);
  const cols = 100;
  const rows = Math.max(12, Math.round((cols * spanZ) / (spanX * 2.1)));
  const grid: string[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ' '));
  const put = (px: number, pz: number, ch: string) => {
    const c = Math.min(cols - 1, Math.max(0, Math.round(((px - minX) / spanX) * (cols - 1))));
    const r = Math.min(rows - 1, Math.max(0, Math.round(((pz - minZ) / spanZ) * (rows - 1))));
    grid[r][c] = ch;
  };
  for (const p of pts) put(p.x, p.z, '·');
  put(pts[0].x, pts[0].z, 'S');

  console.log(
    `\n${spec.name}  corners=${spec.points.length}  gap=${gap.toFixed(2)}m`
    + `  net=${turn.toFixed(1)}°  minR=${minR}m  minStraight=${minS.toFixed(1)}m`
    + `  size=${(maxX - minX).toFixed(0)}x${(maxZ - minZ).toFixed(0)}m`,
  );
  console.log(grid.map((row) => row.join('')).join('\n'));
  console.log(`  straights: ${straights.map((s) => s.toFixed(0)).join(', ')}`);
}
