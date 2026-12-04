import type { MapDefinition } from '../core/types';
import { TrackModel } from '../track/TrackModel';

/** What the menu needs to draw a circuit card: the smoothed centreline
 * split by bridge level, its bounds and the lap length. */
export interface MapOutline {
  /** Lap length of the centreline in metres. */
  length: number;
  /** Runs of the centreline, each on one level (0 = table, 1 = first bridge…),
   * so a bridge can be drawn over the road it crosses. */
  runs: { level: number; points: { x: number; z: number }[] }[];
  start: { x: number; z: number };
  /** Unit tangent at the start line, for the chequered start mark. */
  startDir: { x: number; z: number };
  minX: number; maxX: number; minZ: number; maxZ: number;
  roadWidth: number;
}

const cache = new Map<string, MapOutline | null>();

/** Cheap identity for a layout: id plus a checksum of the geometry, so an
 * edited custom track gets a fresh outline. */
function layoutKey(map: MapDefinition): string {
  let sum = 0;
  for (const p of map.points) sum = (sum * 31 + p.x * 7 + p.z * 13) % 1e9;
  for (const e of map.elevations ?? []) sum = (sum * 31 + e.at * 1000 + e.height) % 1e9;
  return `${map.id}|${map.width}|${map.laneCount}|${map.points.length}|${sum.toFixed(2)}|${(map.crossings ?? []).join(',')}`;
}

/** The track's real, spline-smoothed outline (the same centreline the cars
 * drive), cached per layout. Null if the layout cannot be built. */
export function mapOutline(map: MapDefinition): MapOutline | null {
  const key = layoutKey(map);
  if (cache.has(key)) return cache.get(key)!;
  let outline: MapOutline | null = null;
  try {
    const track = new TrackModel(map);
    // Around 3 m per point keeps every corner round without bloating the SVG.
    const count = Math.min(400, Math.max(60, Math.round(track.length / 3)));
    const runs: MapOutline['runs'] = [];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i <= count; i++) {
      const sample = track.sampleAt((i / count) * track.length);
      const p = { x: sample.pos.x, z: sample.pos.z };
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      const level = sample.y > 1.5 ? Math.max(1, Math.round(sample.y / 5)) : 0;
      const last = runs[runs.length - 1];
      if (last && last.level === level) last.points.push(p);
      else {
        // Overlap one point so neighbouring runs join without a gap.
        const prev = last?.points[last.points.length - 1];
        runs.push({ level, points: prev ? [prev, p] : [p] });
      }
    }
    const s0 = track.sampleAt(0);
    outline = {
      length: track.length,
      runs,
      start: { x: s0.pos.x, z: s0.pos.z },
      startDir: { x: s0.tangent.x, z: s0.tangent.z },
      minX, maxX, minZ, maxZ,
      roadWidth: track.map.width,
    };
  } catch {
    outline = null;
  }
  if (cache.size > 64) cache.clear();
  cache.set(key, outline);
  return outline;
}

/** "1.24 km" or "860 m". */
export function formatTrackLength(metres: number): string {
  return metres >= 1000 ? `${(metres / 1000).toFixed(2)} km` : `${Math.round(metres)} m`;
}

/** Lap length label for a map, or '' if it cannot be built. */
export function mapLengthLabel(map: MapDefinition): string {
  const outline = mapOutline(map);
  return outline ? formatTrackLength(outline.length) : '';
}

const f = (n: number) => n.toFixed(1);

/**
 * A small top-down picture of the circuit: the smoothed road at its real
 * width, bridges drawn over the road they cross with a shadow casing, and a
 * chequered start line.
 */
export function mapPreviewSvg(map: MapDefinition): string {
  const o = mapOutline(map);
  if (!o) return '';
  const span = Math.max(o.maxX - o.minX, o.maxZ - o.minZ, 20);
  const road = Math.max(o.roadWidth, span * 0.035);
  const pad = road * 1.6;
  const vx = o.minX - pad;
  const vz = o.minZ - pad;
  const w = o.maxX - o.minX + pad * 2;
  const h = o.maxZ - o.minZ + pad * 2;
  const path = (pts: { x: number; z: number }[]) =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${f(p.x)},${f(p.z)}`).join('');

  const levels = [...new Set(o.runs.map((r) => r.level))].sort((a, b) => a - b);
  let body = '';
  for (const level of levels) {
    const d = o.runs.filter((r) => r.level === level).map((r) => path(r.points)).join('');
    // Glow under the table-level road; a dark casing under each bridge deck
    // so the crossing reads as one road passing over the other.
    body += level === 0
      ? `<path d="${d}" stroke="rgba(46,230,255,0.22)" stroke-width="${f(road * 2.2)}"/>`
      : `<path d="${d}" stroke="rgba(8,12,20,0.9)" stroke-width="${f(road * 2)}" stroke-linecap="butt"/>`;
    body += `<path d="${d}" stroke="${level === 0 ? '#5d6b82' : '#7d8aa0'}" stroke-width="${f(road)}"/>`;
    body += `<path d="${d}" stroke="rgba(232,238,248,0.9)" stroke-width="${f(Math.max(road * 0.18, span * 0.006))}"/>`;
  }
  // Chequered start line across the road.
  const n = { x: -o.startDir.z, z: o.startDir.x };
  const half = road * 0.75;
  const a = { x: o.start.x + n.x * half, z: o.start.z + n.z * half };
  const b = { x: o.start.x - n.x * half, z: o.start.z - n.z * half };
  const sw = road * 0.55;
  body += `<path d="M${f(a.x)},${f(a.z)}L${f(b.x)},${f(b.z)}" stroke="#fff" stroke-width="${f(sw)}" stroke-linecap="butt"/>`;
  body += `<path d="M${f(a.x)},${f(a.z)}L${f(b.x)},${f(b.z)}" stroke="#111" stroke-width="${f(sw)}" stroke-dasharray="${f(half / 3)}" stroke-linecap="butt"/>`;

  return `<svg class="map-thumb" viewBox="${f(vx)} ${f(vz)} ${f(w)} ${f(h)}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <g fill="none" stroke-linejoin="round" stroke-linecap="round">${body}</g>
  </svg>`;
}
