import type { BankZone, CrossingMode, ElevationPoint, LaneChangeZone, MapDefinition, Theme, Vec2 } from '../core/types';
import { uid } from '../core/types';
import { sanitizePieces } from './Pieces';

const THEMES: Theme[] = ['day', 'dusk', 'night'];

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  map?: MapDefinition;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isVec2(v: unknown): v is Vec2 {
  return !!v && typeof v === 'object' && isFiniteNumber((v as Vec2).x) && isFiniteNumber((v as Vec2).z);
}

/** Validate and normalise an unknown object into a safe MapDefinition. */
export function validateMap(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== 'object') return { ok: false, errors: ['File is not a map object'] };
  const raw = input as Record<string, unknown>;

  if (raw.format !== 'slotcar-map') errors.push('Unsupported format (expected "slotcar-map")');
  if (!isFiniteNumber(raw.version) || raw.version !== 1) errors.push('Unsupported map version');
  if (!Array.isArray(raw.points)) errors.push('Missing point list');
  const points = Array.isArray(raw.points) ? raw.points : [];
  if (points.length < 4) errors.push('A track needs at least 4 control points');
  if (points.length > 200) errors.push('Too many control points (max 200)');
  points.forEach((p, i) => { if (!isVec2(p)) errors.push(`Point ${i} is invalid`); });
  // A set of identical/collinear points passes the basic shape check but gives
  // the spline a zero-length centreline, which yields NaN everywhere downstream.
  if (points.length >= 4 && points.every(isVec2)) {
    let perimeter = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      perimeter += Math.hypot(b.x - a.x, b.z - a.z);
    }
    if (perimeter < 1) errors.push('Control points are too close together');
    const xs = points.map((p) => p.x);
    const zs = points.map((p) => p.z);
    const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs));
    if (area < 1) errors.push('Control points must enclose a usable area');
    if (points.some((p) => Math.abs(p.x) > 5000 || Math.abs(p.z) > 5000)) {
      errors.push('Control points are too far from the origin');
    }
  }

  const width = isFiniteNumber(raw.width) ? raw.width : 7.6;
  const laneCount = isFiniteNumber(raw.laneCount) ? Math.round(raw.laneCount) : 2;
  if (width < 3 || width > 30) errors.push('Width must be between 3 and 30 metres');
  if (laneCount < 2 || laneCount > 4) errors.push('Lane count must be 2, 3 or 4');

  const pit = raw.pit as Record<string, unknown> | undefined;
  const pitStart = pit && isFiniteNumber(pit.start) ? pit.start : 0.02;
  const pitEnd = pit && isFiniteNumber(pit.end) ? pit.end : 0.16;
  if (pitStart < 0 || pitStart > 1 || pitEnd < 0 || pitEnd > 1) errors.push('Pit positions must be fractions between 0 and 1');
  if (pitStart >= pitEnd) errors.push('Pit lane end must come after its start');

  const theme = THEMES.includes(raw.theme as Theme) ? (raw.theme as Theme) : 'day';

  const elevations: ElevationPoint[] = Array.isArray(raw.elevations)
    ? raw.elevations.filter((e): e is ElevationPoint =>
      !!e && isFiniteNumber((e as ElevationPoint).at) && isFiniteNumber((e as ElevationPoint).height))
      .map((e) => ({ at: Math.max(0, Math.min(1, e.at)), height: Math.max(0, Math.min(20, e.height)) }))
      .sort((a, b) => a.at - b.at)
    : [];
  const laneChanges: LaneChangeZone[] = Array.isArray(raw.laneChanges)
    ? raw.laneChanges.filter((z): z is LaneChangeZone =>
      !!z && isFiniteNumber((z as LaneChangeZone).at) && [-1, 0, 1].includes((z as LaneChangeZone).dir))
      .map((z) => ({ at: Math.max(0, Math.min(1, z.at)), dir: z.dir }))
      .sort((a, b) => a.at - b.at)
    : [
      { at: 0.08, dir: 0 }, { at: 0.25, dir: 1 }, { at: 0.42, dir: 0 },
      { at: 0.60, dir: -1 }, { at: 0.78, dir: 0 }, { at: 0.92, dir: 1 },
    ];
  const safetySpot = isFiniteNumber(raw.safetySpot)
    ? Math.max(0, Math.min(1, raw.safetySpot))
    : Math.min(0.98, pitStart + 0.01);

  const crossings: CrossingMode[] | undefined = Array.isArray(raw.crossings)
    ? raw.crossings.slice(0, 64).map((c) => (c === 'flat' ? 'flat' : 'bridge'))
    : undefined;

  // Banked corners: degrees, 0–30. Zero (flat) is stored by omitting the field.
  const banking = isFiniteNumber(raw.banking)
    ? Math.round(Math.max(0, Math.min(30, raw.banking)) * 10) / 10
    : 0;
  // Per-section banking overrides: well-formed zones are kept (clamped like
  // `banking`), anything else is dropped.
  const bankZones: BankZone[] = Array.isArray(raw.bankZones)
    ? raw.bankZones.slice(0, 16).filter((z): z is BankZone =>
      !!z && isFiniteNumber((z as BankZone).from) && isFiniteNumber((z as BankZone).to)
      && isFiniteNumber((z as BankZone).banking))
      .map((z) => ({
        from: Math.max(0, Math.min(1, z.from)),
        to: Math.max(0, Math.min(1, z.to)),
        banking: Math.round(Math.max(0, Math.min(30, z.banking)) * 10) / 10,
      }))
      .filter((z) => z.from !== z.to)
    : [];
  // Editor-only piece list: kept when well-formed, silently dropped otherwise.
  const pieces = raw.pieces === undefined ? null : sanitizePieces(raw.pieces);

  if (errors.length) return { ok: false, errors };

  const map: MapDefinition = {
    format: 'slotcar-map',
    version: 1,
    id: typeof raw.id === 'string' && raw.id ? raw.id : uid('map_'),
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : 'Untitled Track',
    author: typeof raw.author === 'string' ? raw.author.trim().slice(0, 40) : 'Unknown',
    theme,
    width: Math.min(30, Math.max(3, width)),
    laneCount: Math.min(4, Math.max(2, laneCount)),
    points: points.map((p) => ({ x: (p as Vec2).x, z: (p as Vec2).z })),
    pit: { start: pitStart, end: pitEnd },
    description: typeof raw.description === 'string' ? raw.description.slice(0, 240) : undefined,
    elevations,
    laneChanges,
    safetySpot,
    ...(crossings ? { crossings } : {}),
    ...(banking > 0 ? { banking } : {}),
    ...(bankZones.length ? { bankZones } : {}),
    ...(pieces ? { pieces } : {}),
  };
  return { ok: true, errors: [], map };
}

/**
 * A short FNV-1a fingerprint of a circuit, sent with the map so a guest can
 * tell that the circuit arrived intact (and a room can advertise which
 * circuit it runs).
 */
export function mapChecksum(map: MapDefinition): string {
  const text = JSON.stringify(map);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function serializeMap(map: MapDefinition): string {
  return JSON.stringify(map, null, 2);
}

export function parseMap(text: string): ValidationResult {
  try {
    return validateMap(JSON.parse(text));
  } catch {
    return { ok: false, errors: ['Invalid JSON syntax'] };
  }
}

export function downloadMap(map: MapDefinition): void {
  const blob = new Blob([serializeMap(map)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${map.name.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase() || 'track'}.slotcar.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readMapFile(file: File): Promise<ValidationResult> {
  return file.text().then(parseMap);
}
