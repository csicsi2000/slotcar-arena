import { describe, expect, it } from 'vitest';
import { RaceManager } from '../src/game/RaceManager';
import { KEY_EVERY, REPEAT, SnapshotDecoder, SnapshotEncoder } from '../src/net/SnapshotDelta';
import { validateNetMessage } from '../src/net/validate';
import { makeTrack } from './helpers';

function race(): RaceManager {
  const r = new RaceManager(makeTrack());
  r.addCar(0, 'Host', 0);
  r.addCar(1, 'Guest', 1);
  r.startSession('practice');
  r.update(4, new Map());
  return r;
}

/** Send through JSON like the wire does. */
function wire(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

describe('SnapshotDelta', () => {
  it('leaves slow fields out between key frames and restores them', () => {
    const r = race();
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    let fullBytes = 0;
    let sentBytes = 0;
    for (let n = 1; n <= KEY_EVERY * 2; n++) {
      r.update(1 / 30, new Map());
      const snap = r.snapshot();
      const encoded = wire(enc.encode(snap));
      fullBytes += JSON.stringify(snap).length;
      sentBytes += JSON.stringify(encoded).length;
      const decoded = dec.decode(encoded, n);
      expect(decoded).not.toBeNull();
      const msg = validateNetMessage({ type: 'state', snapshot: decoded, n });
      expect(msg?.type).toBe('state');
      if (msg?.type !== 'state') continue;
      const expected = validateNetMessage(wire({ type: 'state', snapshot: snap, n }));
      expect(msg).toEqual(expected);
    }
    expect(sentBytes).toBeLessThan(fullBytes * 0.9);
  });

  it('waits for a key frame when it joined between them', () => {
    const r = race();
    const enc = new SnapshotEncoder();
    for (let i = 0; i < REPEAT + 1; i++) enc.encode(r.snapshot());
    const dec = new SnapshotDecoder();
    expect(dec.decode(wire(enc.encode(r.snapshot())), 10)).toBeNull();
    enc.forceKey();
    expect(dec.decode(wire(enc.encode(r.snapshot())), 11)).not.toBeNull();
  });

  it('repeats a changed value so one lost packet never loses it', () => {
    const r = race();
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    for (let n = 1; n <= REPEAT + 2; n++) dec.decode(wire(enc.encode(r.snapshot())), n);
    r.cars[1].name = 'Renamed';
    // The first frame carrying the change is lost.
    enc.encode(r.snapshot());
    const next = dec.decode(wire(enc.encode(r.snapshot())), 100) as { cars: { id: number; name: string }[] };
    expect(next.cars.find((c) => c.id === 1)!.name).toBe('Renamed');
  });

  it('keeps an absent optional field absent', () => {
    const r = race();
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    let last: { cars: Record<string, unknown>[] } | null = null;
    for (let n = 1; n <= REPEAT + 3; n++) {
      last = dec.decode(wire(enc.encode(r.snapshot())), n) as typeof last;
    }
    expect('jokerDone' in last!.cars[0]).toBe(false);
  });

  it('marks omitted fields with a compact bitmask and still reads name lists', () => {
    const r = race();
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    dec.decode(wire(enc.encode(r.snapshot())), 1);
    const delta = wire(enc.encode(r.snapshot())) as { cars: { _o?: unknown; name?: string }[] };
    // A REPEAT window after the key frame everything slow is still sent, so
    // skip ahead until the slow fields drop out.
    let frame = delta;
    for (let n = 2; n <= REPEAT + 2; n++) frame = wire(enc.encode(r.snapshot())) as typeof delta;
    expect(typeof frame.cars[0]._o).toBe('number');
    expect(frame.cars[0].name).toBeUndefined();
    // An older host listed the omitted names instead.
    const legacy = wire(frame) as { cars: { _o?: unknown }[] };
    legacy.cars[0]._o = ['name'];
    const decoded = dec.decode(legacy, REPEAT + 3) as { cars: { name?: string }[] };
    expect(decoded.cars[0].name).toBe('Host');
  });
});
