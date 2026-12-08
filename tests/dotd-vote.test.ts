import { describe, expect, it } from 'vitest';
import { DOTD_VOTE_MS, DotdVote, tallyDotd, type DotdCandidate } from '../src/game/DotdVote';

function cand(carId: number, position: number, driverId: string | null = `pid-${carId}-xxxx`): DotdCandidate {
  return { carId, name: `Car ${carId}`, colorIndex: carId, driverId, position };
}

const FIELD = [cand(1, 1), cand(2, 2), cand(100, 3, null)];

describe('Driver of the Day tally', () => {
  it('ranks by votes, ties going to the better finisher', () => {
    const votes = new Map([['a', 2], ['b', 100], ['c', 2], ['d', 100]]);
    const result = tallyDotd(FIELD, votes);
    expect(result.winnerCarId).toBe(2);
    expect(result.winnerDriverId).toBe('pid-2-xxxx');
    expect(result.tally.map((t) => [t.carId, t.votes])).toEqual([[2, 2], [100, 2], [1, 0]]);
    expect(result.totalVotes).toBe(4);
  });

  it('has no winner without a vote, and an AI winner has no driver id', () => {
    expect(tallyDotd(FIELD, new Map()).winnerCarId).toBeNull();
    const ai = tallyDotd(FIELD, new Map([['a', 100]]));
    expect(ai.winnerCarId).toBe(100);
    expect(ai.winnerDriverId).toBeNull();
    expect(ai.winnerName).toBe('Car 100');
  });
});

describe('Driver of the Day vote', () => {
  it('takes one vote per voter: a second vote replaces the first', () => {
    const vote = new DotdVote();
    vote.open(FIELD, 0);
    expect(vote.vote('ann', 1, 2, 100)).toBe('ok');
    expect(vote.vote('ann', 1, 100, 200)).toBe('ok');
    expect(vote.vote('ben', 2, 100, 300)).toBe('ok');
    expect(vote.voteCount).toBe(2);
    const result = vote.close()!;
    expect(result.tally.find((t) => t.carId === 100)?.votes).toBe(2);
    expect(result.totalVotes).toBe(2);
  });

  it('refuses a vote for yourself or for a car that did not finish', () => {
    const vote = new DotdVote();
    vote.open(FIELD, 0);
    expect(vote.vote('ann', 1, 1, 10)).toBe('self');
    expect(vote.vote('ann', 1, 7, 10)).toBe('invalid');
    expect(vote.vote('', null, 1, 10)).toBe('invalid');
    // A spectator has no car of their own.
    expect(vote.vote('sam', null, 1, 10)).toBe('ok');
    expect(vote.voteCount).toBe(1);
  });

  it('closes after fifteen seconds and reports the result exactly once', () => {
    const vote = new DotdVote();
    vote.open(FIELD, 1000);
    vote.vote('ann', 1, 2, 2000);
    expect(vote.remaining(1000)).toBe(DOTD_VOTE_MS / 1000);
    expect(vote.update(1000 + DOTD_VOTE_MS - 1)).toBeNull();
    const result = vote.update(1000 + DOTD_VOTE_MS);
    expect(result?.winnerCarId).toBe(2);
    expect(vote.update(1000 + DOTD_VOTE_MS + 50)).toBeNull();
    expect(vote.close()).toBeNull();
    expect(vote.vote('ben', 1, 2, 1000 + DOTD_VOTE_MS + 60)).toBe('closed');
    expect(vote.phase).toBe('closed');
  });

  it('rejects a vote that arrives after the deadline even before update runs', () => {
    const vote = new DotdVote();
    vote.open(FIELD, 0, 5000);
    expect(vote.vote('ann', 1, 2, 5000)).toBe('closed');
  });

  it('does not open without finishers', () => {
    const vote = new DotdVote();
    expect(vote.open([], 0)).toBe(false);
    expect(vote.phase).toBe('idle');
    expect(vote.vote('ann', null, 1, 1)).toBe('closed');
  });
});
