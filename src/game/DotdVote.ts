/**
 * Driver of the Day phone vote. After the flag every phone gets a short vote
 * for any finisher except themselves; the host tallies one vote per voter
 * (a later vote replaces an earlier one) and announces the winner. Plain
 * data, no DOM, no transport.
 */

export const DOTD_VOTE_MS = 15_000;

export interface DotdCandidate {
  carId: number;
  name: string;
  colorIndex: number;
  /** Persistent driver id for a human, null for an AI car. */
  driverId: string | null;
  /** Finishing position (breaks a tie in the vote). */
  position: number;
}

export interface DotdTallyRow {
  carId: number;
  driverId: string | null;
  name: string;
  votes: number;
}

/**
 * The vote's outcome, handed to whoever wants it (the post-race awards).
 * `winnerDriverId` is null for an AI winner or when nobody voted.
 */
export interface DotdResult {
  winnerCarId: number | null;
  winnerDriverId: string | null;
  winnerName: string | null;
  /** Every candidate, most votes first (ties: better finishing position). */
  tally: DotdTallyRow[];
  totalVotes: number;
}

export type VoteResult = 'ok' | 'closed' | 'invalid' | 'self';

/** Count the votes (voter key → car id) for a set of candidates. */
export function tallyDotd(candidates: readonly DotdCandidate[], votes: ReadonlyMap<string, number>): DotdResult {
  const counts = new Map<number, number>();
  for (const carId of votes.values()) counts.set(carId, (counts.get(carId) ?? 0) + 1);
  const ranked = [...candidates]
    .map((c) => ({ c, votes: counts.get(c.carId) ?? 0 }))
    .sort((x, y) => y.votes - x.votes || x.c.position - y.c.position);
  const tally = ranked.map(({ c, votes: n }) => ({ carId: c.carId, driverId: c.driverId, name: c.name, votes: n }));
  const totalVotes = tally.reduce((sum, r) => sum + r.votes, 0);
  const top = ranked[0];
  const winner = top && top.votes > 0 ? top.c : null;
  return {
    winnerCarId: winner?.carId ?? null,
    winnerDriverId: winner?.driverId ?? null,
    winnerName: winner?.name ?? null,
    tally,
    totalVotes,
  };
}

export class DotdVote {
  phase: 'idle' | 'open' | 'closed' = 'idle';
  candidates: DotdCandidate[] = [];
  /** Voter key → the car voted for. */
  readonly votes = new Map<string, number>();
  /** Host clock (ms) when the vote closes. */
  closesAt = 0;
  result: DotdResult | null = null;

  /** Open a vote for these finishers. Nobody to vote for: stays idle. */
  open(candidates: readonly DotdCandidate[], now: number, durationMs = DOTD_VOTE_MS): boolean {
    this.votes.clear();
    this.result = null;
    this.candidates = [...candidates];
    if (this.candidates.length === 0) {
      this.phase = 'idle';
      return false;
    }
    this.phase = 'open';
    this.closesAt = now + durationMs;
    return true;
  }

  /**
   * One vote per voter: a second vote replaces the first. A driver cannot
   * vote for their own car (`voterCarId`); spectators pass null.
   */
  vote(voterKey: string, voterCarId: number | null, carId: number, now: number): VoteResult {
    if (this.phase !== 'open' || now >= this.closesAt) return 'closed';
    if (!voterKey || !this.candidates.some((c) => c.carId === carId)) return 'invalid';
    if (voterCarId !== null && voterCarId === carId) return 'self';
    this.votes.set(voterKey, carId);
    return 'ok';
  }

  /** Seconds left to vote (0 once closed). */
  remaining(now: number): number {
    return this.phase === 'open' ? Math.max(0, (this.closesAt - now) / 1000) : 0;
  }

  /** Close the vote once its time is up; returns the result exactly once. */
  update(now: number): DotdResult | null {
    if (this.phase !== 'open' || now < this.closesAt) return null;
    return this.close();
  }

  /** Close now (time up, or a new session started) and tally. */
  close(): DotdResult | null {
    if (this.phase !== 'open') return null;
    this.phase = 'closed';
    this.result = tallyDotd(this.candidates, this.votes);
    return this.result;
  }

  /** The vote on screen is over and dismissed. */
  reset(): void {
    this.phase = 'idle';
    this.candidates = [];
    this.votes.clear();
    this.result = null;
    this.closesAt = 0;
  }

  get voteCount(): number {
    return this.votes.size;
  }
}
