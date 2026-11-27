import type { MapDefinition, Theme, Vec2 } from '../core/types';
import { uid } from '../core/types';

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
  };
  return { ok: true, errors: [], map };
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
