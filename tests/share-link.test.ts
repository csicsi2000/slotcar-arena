import { describe, expect, it } from 'vitest';
import type { MapDefinition } from '../src/core/types';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { piecesToMap, starterPieces } from '../src/track/Pieces';
import {
  decodeTrackPayload, encodeTrackLink, encodeTrackPayload, trackPayloadFromLocation,
} from '../src/track/ShareLink';
import { checkTrack } from '../src/track/TrackCheck';

const BASE = 'https://example.test/slotcar-arena/';

function payloadOf(link: string): string {
  return trackPayloadFromLocation({ hash: new URL(link).hash } as Location)!;
}

function b64url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('track share links', () => {
  it('round-trips every built-in circuit', async () => {
    const lengths: number[] = [];
    for (const map of BUILTIN_MAPS) {
      const link = await encodeTrackLink(map, BASE);
      expect(link.startsWith(`${BASE}#track=z`)).toBe(true);
      lengths.push(link.length);
      const back = await decodeTrackPayload(payloadOf(link));
      expect(back, map.name).not.toBeNull();
      expect(back!.name).toBe(map.name);
      expect(back!.points).toHaveLength(map.points.length);
      back!.points.forEach((p, i) => {
        expect(Math.abs(p.x - map.points[i].x)).toBeLessThan(0.006);
        expect(Math.abs(p.z - map.points[i].z)).toBeLessThan(0.006);
      });
      expect(back!.pit.start).toBeCloseTo(map.pit.start, 3);
      expect(back!.laneChanges).toHaveLength(map.laneChanges!.length);
      expect(back!.elevations?.length ?? 0).toBe(map.elevations?.length ?? 0);
      expect(back!.bankZones ?? []).toEqual(map.bankZones ?? []);
      expect(checkTrack(back!).errors, map.name).toEqual([]);
    }
    console.log(`share link lengths: min ${Math.min(...lengths)}, max ${Math.max(...lengths)}, `
      + `avg ${Math.round(lengths.reduce((a, b) => a + b) / lengths.length)}`);
    expect(Math.max(...lengths)).toBeLessThan(4000);
  });

  it('round-trips a piece map without sending its points', async () => {
    const base: MapDefinition = {
      format: 'slotcar-map', version: 1, id: 'x', name: 'Pieces', author: 'me', theme: 'night',
      width: 7.6, laneCount: 2, points: [], pit: { start: 0.01, end: 0.15 }, banking: 15,
    };
    const map = piecesToMap(base, starterPieces());
    const payload = await encodeTrackPayload(map);
    expect(payload.length).toBeLessThan(400);
    const back = await decodeTrackPayload(payload);
    expect(back).not.toBeNull();
    expect(back!.pieces).toEqual(map.pieces);
    expect(back!.points).toEqual(map.points);
    expect(back!.banking).toBe(15);
    expect(back!.theme).toBe('night');
    expect(back!.laneChanges).toEqual(map.laneChanges);
  });

  it('falls back to uncompressed payloads when CompressionStream is missing', async () => {
    const g = globalThis as { CompressionStream?: unknown };
    const saved = g.CompressionStream;
    delete g.CompressionStream;
    try {
      const payload = await encodeTrackPayload(BUILTIN_MAPS[0]);
      expect(payload[0]).toBe('j');
      const back = await decodeTrackPayload(payload);
      expect(back?.name).toBe(BUILTIN_MAPS[0].name);
    } finally {
      g.CompressionStream = saved;
    }
  });

  it('returns null for malformed payloads', async () => {
    expect(await decodeTrackPayload('')).toBeNull();
    expect(await decodeTrackPayload('zzzz')).toBeNull();
    expect(await decodeTrackPayload('q' + 'A'.repeat(20))).toBeNull();
    expect(await decodeTrackPayload('j!!not base64')).toBeNull();
    expect(await decodeTrackPayload('j' + b64url(JSON.stringify({ w: 1, m: { format: 'nope' }, p: [0, 0] })))).toBeNull();
    expect(await decodeTrackPayload('j' + b64url('{not json'))).toBeNull();
    expect(await decodeTrackPayload('j' + b64url(JSON.stringify({ w: 1, m: { pieces: [{ kind: 'x' }] } })))).toBeNull();
    // A truncated compressed link must not decode to a half map.
    const good = await encodeTrackPayload(BUILTIN_MAPS[1]);
    expect(await decodeTrackPayload(good.slice(0, Math.floor(good.length / 2)))).toBeNull();
  });

  it('reads the payload from a location hash', () => {
    expect(trackPayloadFromLocation({ hash: '#track=zABC' } as Location)).toBe('zABC');
    expect(trackPayloadFromLocation({ hash: '#room=X&track=jQQ' } as Location)).toBe('jQQ');
    expect(trackPayloadFromLocation({ hash: '' } as Location)).toBeNull();
    expect(trackPayloadFromLocation({ hash: '#track=' } as Location)).toBeNull();
  });
});
