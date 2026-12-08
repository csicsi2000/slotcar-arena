/**
 * Emoji reactions: a small fixed set that phones and online guests can send.
 * The host rate-limits each sender with a token bucket and relays what it
 * accepts. Plain data, no DOM, no transport.
 */

export const REACTIONS = [
  { id: 'cheer', emoji: '🎉', label: 'Cheer' },
  { id: 'fire', emoji: '🔥', label: 'On fire' },
  { id: 'clap', emoji: '👏', label: 'Applause' },
  { id: 'wow', emoji: '😮', label: 'Wow' },
  { id: 'laugh', emoji: '😂', label: 'Laugh' },
  { id: 'ouch', emoji: '😬', label: 'Ouch' },
] as const;

export type ReactionId = typeof REACTIONS[number]['id'];

export function isReactionId(value: unknown): value is ReactionId {
  return typeof value === 'string' && REACTIONS.some((r) => r.id === value);
}

export function reactionEmoji(id: ReactionId): string {
  return REACTIONS.find((r) => r.id === id)?.emoji ?? '';
}

/** One reaction every 1.5 s per sender, with a burst of three. */
export const REACTION_INTERVAL_MS = 1500;
export const REACTION_BURST = 3;

/**
 * A token bucket per sender: `burst` reactions at once, then one more every
 * `intervalMs`. Keyed by a stable sender identity, so reconnecting does not
 * refill the bucket.
 */
export class ReactionLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();

  constructor(readonly intervalMs = REACTION_INTERVAL_MS, readonly burst = REACTION_BURST) {}

  /** May `key` send a reaction at `now` (ms)? Takes a token if so. */
  allow(key: string, now: number): boolean {
    if (!Number.isFinite(now)) return false;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.burst, at: now };
      this.buckets.set(key, bucket);
    }
    // A clock that runs backwards never mints tokens.
    const elapsed = Math.max(0, now - bucket.at);
    bucket.tokens = Math.min(this.burst, bucket.tokens + elapsed / this.intervalMs);
    bucket.at = Math.max(bucket.at, now);
    this.prune(now);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  /** Senders idle long enough to have a full bucket again carry no state. */
  private prune(now: number): void {
    if (this.buckets.size < 64) return;
    const full = this.intervalMs * this.burst;
    for (const [key, b] of this.buckets) if (now - b.at > full) this.buckets.delete(key);
  }

  forget(key: string): void {
    this.buckets.delete(key);
  }

  clear(): void {
    this.buckets.clear();
  }

  get size(): number {
    return this.buckets.size;
  }
}
