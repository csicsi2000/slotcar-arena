import type { MapDefinition, Vec2 } from '../core/types';
import { validateMap } from './MapFormat';
import { piecesToPoints } from './Pieces';

/**
 * Tracks in a link: the whole map travels in the URL hash (`#track=…`), so
 * sharing needs no server at all. The payload is a compact JSON form of the
 * map, deflate-compressed when the browser has CompressionStream, then
 * base64url-encoded. The first character says which:
 *
 *   `z…`  deflate-raw + base64url
 *   `j…`  plain UTF-8 JSON + base64url (fallback, longer)
 *
 * The compact form drops what the receiver regenerates: the id (importing
 * always assigns a fresh one), and for piece-built tracks the control points
 * (rebuilt deterministically from the piece list). Control points are
 * stored as delta-coded centimetres.
 */

const HASH_KEY = 'track=';
/** Bump if the compact layout changes incompatibly. */
const WIRE_VERSION = 1;
/** Refuse absurd payloads before decompressing them. */
const MAX_PAYLOAD = 64_000;
const MAX_JSON = 512_000;

interface Wire {
  /** Compact layout version. */
  w: number;
  /** The map minus `points` and `id`. */
  m: Record<string, unknown>;
  /** Control points as delta-coded centimetres [x0, z0, dx1, dz1, …]; absent when rebuilt from pieces. */
  p?: number[];
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const r2 = (v: number) => Math.round(v * 100) / 100;

function packPoints(points: Vec2[]): number[] {
  const out: number[] = [];
  let px = 0;
  let pz = 0;
  for (const p of points) {
    const x = Math.round(p.x * 100);
    const z = Math.round(p.z * 100);
    out.push(x - px, z - pz);
    px = x;
    pz = z;
  }
  return out;
}

function unpackPoints(packed: unknown): Vec2[] | null {
  if (!Array.isArray(packed) || packed.length % 2 !== 0) return null;
  const out: Vec2[] = [];
  let x = 0;
  let z = 0;
  for (let i = 0; i < packed.length; i += 2) {
    const dx = packed[i];
    const dz = packed[i + 1];
    if (!Number.isInteger(dx) || !Number.isInteger(dz)) return null;
    x += dx;
    z += dz;
    out.push({ x: x / 100, z: z / 100 });
  }
  return out;
}

/** True when the pieces reproduce the map's points (so points can be dropped). */
function piecesReproducePoints(map: MapDefinition): boolean {
  if (!map.pieces?.length) return false;
  try {
    const rebuilt = piecesToPoints(map.pieces);
    return rebuilt.length === map.points.length
      && rebuilt.every((p, i) => Math.abs(p.x - map.points[i].x) < 0.01 && Math.abs(p.z - map.points[i].z) < 0.01);
  } catch {
    return false;
  }
}

function toWire(map: MapDefinition): Wire {
  const { points, id: _id, ...rest } = map;
  const m: Record<string, unknown> = { ...rest };
  // Round the fractions — 1e-4 of a lap is centimetres on any track.
  m.pit = { start: r4(map.pit.start), end: r4(map.pit.end) };
  if (map.safetySpot !== undefined) m.safetySpot = r4(map.safetySpot);
  if (map.laneChanges) m.laneChanges = map.laneChanges.map((z) => ({ at: r4(z.at), dir: z.dir }));
  if (map.elevations) m.elevations = map.elevations.map((e) => ({ at: r4(e.at), height: r2(e.height) }));
  for (const key of Object.keys(m)) if (m[key] === undefined) delete m[key];
  const wire: Wire = { w: WIRE_VERSION, m };
  if (!piecesReproducePoints(map)) wire.p = packPoints(points);
  return wire;
}

function fromWire(input: unknown): MapDefinition | null {
  if (!input || typeof input !== 'object') return null;
  const wire = input as Wire;
  if (wire.w !== WIRE_VERSION || !wire.m || typeof wire.m !== 'object') return null;
  const raw: Record<string, unknown> = { ...wire.m };
  let points: Vec2[] | null = null;
  if (wire.p !== undefined) {
    points = unpackPoints(wire.p);
  } else if (Array.isArray(raw.pieces)) {
    try {
      points = piecesToPoints(raw.pieces as never);
    } catch {
      points = null;
    }
  }
  if (!points) return null;
  raw.points = points;
  delete raw.id;
  const result = validateMap(raw);
  return result.ok && result.map ? result.map : null;
}

// --- base64url ---------------------------------------------------------------

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// --- compression ---------------------------------------------------------------

async function pipe(bytes: Uint8Array, stream: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    return await pipe(bytes, new CompressionStream('deflate-raw') as TransformStream<Uint8Array, Uint8Array>);
  } catch {
    return null;
  }
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const out = await pipe(bytes, new DecompressionStream('deflate-raw') as TransformStream<Uint8Array, Uint8Array>);
    return out.length > MAX_JSON ? null : out;
  } catch {
    return null;
  }
}

// --- public API ------------------------------------------------------------------

/** The `#track=` payload for a map (without the URL around it). */
export async function encodeTrackPayload(map: MapDefinition): Promise<string> {
  const json = JSON.stringify(toWire(map));
  const bytes = new TextEncoder().encode(json);
  const packed = await deflate(bytes);
  return packed ? `z${toBase64Url(packed)}` : `j${toBase64Url(bytes)}`;
}

/**
 * A full shareable URL for `map`: `<base>#track=<payload>`. `base` defaults
 * to the current page without its query or hash.
 */
export async function encodeTrackLink(map: MapDefinition, base?: string): Promise<string> {
  const root = base ?? (typeof location !== 'undefined' ? location.origin + location.pathname : '');
  return `${root}#${HASH_KEY}${await encodeTrackPayload(map)}`;
}

/** Decode a `#track=` payload into a validated map, or null on any failure. */
export async function decodeTrackPayload(payload: string): Promise<MapDefinition | null> {
  try {
    if (typeof payload !== 'string' || payload.length < 2 || payload.length > MAX_PAYLOAD) return null;
    const kind = payload[0];
    const bytes = fromBase64Url(payload.slice(1));
    if (!bytes) return null;
    let json: Uint8Array | null;
    if (kind === 'z') json = await inflate(bytes);
    else if (kind === 'j') json = bytes.length > MAX_JSON ? null : bytes;
    else return null;
    if (!json) return null;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(json);
    return fromWire(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The `#track=` payload of a location (default: the current page), or null. */
export function trackPayloadFromLocation(loc?: Location): string | null {
  const where = loc ?? (typeof location !== 'undefined' ? location : undefined);
  if (!where) return null;
  const hash = where.hash.startsWith('#') ? where.hash.slice(1) : where.hash;
  for (const part of hash.split('&')) {
    if (part.startsWith(HASH_KEY)) {
      const value = part.slice(HASH_KEY.length);
      return value ? value : null;
    }
  }
  return null;
}
