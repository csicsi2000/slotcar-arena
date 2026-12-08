import { describe, expect, it } from 'vitest';
import {
  emptyH2H, h2hText, headToHead, loadH2H, pairText, recordHeadToHead, rivalLines, roomPairs, sanitizeH2H, saveH2H,
  type H2HRacer,
} from '../src/game/HeadToHead';

const ANN = 'ann-0000-0000';
const BEN = 'ben-0000-0000';
const CAT = 'cat-0000-0000';

function racer(driverId: string, name: string, position: number, finished = true): H2HRacer {
  return { driverId, name, position, finished };
}

describe('head-to-head accounting', () => {
  it('counts a win for the better finisher when both finished', () => {
    const store = emptyH2H();
    recordHeadToHead(store, [racer(ANN, 'Ann', 1), racer(BEN, 'Ben', 2)]);
    recordHeadToHead(store, [racer(ANN, 'Ann', 3), racer(BEN, 'Ben', 1)]);
    recordHeadToHead(store, [racer(BEN, 'Ben', 4), racer(ANN, 'Ann', 2)]);
    expect(headToHead(store, ANN, BEN)).toEqual({ mine: 2, theirs: 1 });
    expect(headToHead(store, BEN, ANN)).toEqual({ mine: 1, theirs: 2 });
  });

  it('ignores a race where either driver did not finish', () => {
    const store = emptyH2H();
    expect(recordHeadToHead(store, [racer(ANN, 'Ann', 1), racer(BEN, 'Ben', 2, false)])).toBe(false);
    // A DNF classified ahead still does not count.
    recordHeadToHead(store, [racer(ANN, 'Ann', 1, false), racer(BEN, 'Ben', 2)]);
    expect(headToHead(store, ANN, BEN)).toEqual({ mine: 0, theirs: 0 });
    // The finishers among a bigger field still count against each other.
    recordHeadToHead(store, [racer(ANN, 'Ann', 1), racer(BEN, 'Ben', 2, false), racer(CAT, 'Cat', 3)]);
    expect(headToHead(store, ANN, CAT)).toEqual({ mine: 1, theirs: 0 });
    expect(headToHead(store, ANN, BEN)).toEqual({ mine: 0, theirs: 0 });
  });

  it('keys by driver id: namesakes stay apart and a rename keeps the record', () => {
    const store = emptyH2H();
    recordHeadToHead(store, [racer(ANN, 'Alex', 1), racer(BEN, 'Alex', 2)]);
    expect(headToHead(store, ANN, BEN)).toEqual({ mine: 1, theirs: 0 });
    // Ben renames himself; the record follows his id and shows the new name.
    recordHeadToHead(store, [racer(ANN, 'Alex', 2), racer(BEN, 'Benny', 1)]);
    expect(headToHead(store, ANN, BEN)).toEqual({ mine: 1, theirs: 1 });
    expect(rivalLines(store, ANN, [BEN])).toEqual([{ id: BEN, name: 'Benny', mine: 1, theirs: 1 }]);
    // A live roster name wins over the stored one.
    expect(rivalLines(store, ANN, [BEN], new Map([[BEN, 'B']]))[0].name).toBe('B');
  });

  it('keeps only the local driver\'s pairs when asked', () => {
    const store = emptyH2H();
    recordHeadToHead(store, [racer(ANN, 'Ann', 1), racer(BEN, 'Ben', 2), racer(CAT, 'Cat', 3)], { only: ANN });
    expect(headToHead(store, ANN, BEN).mine).toBe(1);
    expect(headToHead(store, ANN, CAT).mine).toBe(1);
    expect(headToHead(store, BEN, CAT)).toEqual({ mine: 0, theirs: 0 });
    // The party screen keeps every pair of the room.
    const room = emptyH2H();
    recordHeadToHead(room, [racer(ANN, 'Ann', 1), racer(BEN, 'Ben', 2), racer(CAT, 'Cat', 3)]);
    expect(roomPairs(room, [ANN, BEN, CAT])).toHaveLength(3);
    expect(roomPairs(room, [BEN, CAT])).toHaveLength(1);
  });

  it('never counts the same race twice', () => {
    const store = emptyH2H();
    const field = [racer(ANN, 'Ann', 1), racer(BEN, 'Ben', 2)];
    expect(recordHeadToHead(store, field, { raceKey: 'map:12.000' })).toBe(true);
    expect(recordHeadToHead(store, field, { raceKey: 'map:12.000' })).toBe(false);
    expect(headToHead(store, ANN, BEN)).toEqual({ mine: 1, theirs: 0 });
  });

  it('ignores a duplicated driver id and drivers without one', () => {
    const store = emptyH2H();
    recordHeadToHead(store, [racer(ANN, 'Ann', 1), racer(ANN, 'Ann (tab 2)', 2), racer('', 'Nobody', 3)]);
    expect(Object.keys(store.pairs)).toHaveLength(0);
  });

  it('words the record from the reader\'s side', () => {
    expect(h2hText({ name: 'Alex', mine: 7, theirs: 4 })).toBe('You lead Alex 7–4');
    expect(h2hText({ name: 'Alex', mine: 2, theirs: 5 })).toBe('Alex leads you 5–2');
    expect(h2hText({ name: 'Alex', mine: 3, theirs: 3 })).toBe('You and Alex are level 3–3');
    expect(pairText({ aName: 'Ann', bName: 'Ben', aWins: 1, bWins: 4 })).toBe('Ben leads Ann 4–1');
  });
});

describe('head-to-head storage', () => {
  it('round-trips through storage and survives junk', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
    const store = emptyH2H();
    recordHeadToHead(store, [racer(ANN, 'Ann', 1), racer(BEN, 'Ben', 2)]);
    saveH2H(store, storage);
    expect(headToHead(loadH2H(storage), ANN, BEN)).toEqual({ mine: 1, theirs: 0 });
    data.set('slotcar.h2h', '{not json');
    expect(loadH2H(storage).pairs).toEqual({});
  });

  it('rebuilds stored pairs, re-ordering ids and dropping bad counts', () => {
    const store = sanitizeH2H({
      format: 'slotcar-h2h',
      pairs: {
        x: { a: BEN, b: ANN, aWins: 3, bWins: 'lots', updated: 5 },
        y: { a: ANN, b: ANN, aWins: 1, bWins: 1 },
        z: null,
      },
      names: { [ANN]: 'Ann', [BEN]: 42 },
    });
    expect(Object.keys(store.pairs)).toEqual([`${ANN}|${BEN}`]);
    expect(headToHead(store, BEN, ANN)).toEqual({ mine: 3, theirs: 0 });
    expect(store.names).toEqual({ [ANN]: 'Ann' });
  });
});
