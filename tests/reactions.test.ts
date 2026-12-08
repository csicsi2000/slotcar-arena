import { describe, expect, it } from 'vitest';
import { isReactionId, REACTION_BURST, REACTION_INTERVAL_MS, REACTIONS, ReactionLimiter } from '../src/net/Reactions';
import { validateNetMessage } from '../src/net/validate';

describe('reaction rate limiting', () => {
  it('allows a small burst, then one per interval', () => {
    const limiter = new ReactionLimiter();
    const t0 = 1000;
    for (let i = 0; i < REACTION_BURST; i++) expect(limiter.allow('ann', t0)).toBe(true);
    expect(limiter.allow('ann', t0)).toBe(false);
    expect(limiter.allow('ann', t0 + REACTION_INTERVAL_MS - 1)).toBe(false);
    expect(limiter.allow('ann', t0 + REACTION_INTERVAL_MS)).toBe(true);
    expect(limiter.allow('ann', t0 + REACTION_INTERVAL_MS + 10)).toBe(false);
  });

  it('limits each sender on their own', () => {
    const limiter = new ReactionLimiter(1500, 1);
    expect(limiter.allow('ann', 0)).toBe(true);
    expect(limiter.allow('ann', 10)).toBe(false);
    expect(limiter.allow('ben', 10)).toBe(true);
  });

  it('never refills beyond the burst, however long a sender waits', () => {
    const limiter = new ReactionLimiter(1500, 3);
    for (let i = 0; i < 3; i++) limiter.allow('ann', 0);
    const later = 10 * 60_000;
    let allowed = 0;
    for (let i = 0; i < 10; i++) if (limiter.allow('ann', later)) allowed++;
    expect(allowed).toBe(3);
  });

  it('mints nothing from a clock that runs backwards or a NaN time', () => {
    const limiter = new ReactionLimiter(1500, 1);
    expect(limiter.allow('ann', 10_000)).toBe(true);
    expect(limiter.allow('ann', 0)).toBe(false);
    expect(limiter.allow('ann', Number.NaN)).toBe(false);
    expect(limiter.allow('ann', 11_499)).toBe(false);
    expect(limiter.allow('ann', 11_500)).toBe(true);
  });

  it('forgets a sender on request', () => {
    const limiter = new ReactionLimiter(1500, 1);
    limiter.allow('ann', 0);
    limiter.forget('ann');
    expect(limiter.allow('ann', 1)).toBe(true);
  });
});

describe('reaction validation', () => {
  it('knows exactly the fixed set of six', () => {
    expect(REACTIONS).toHaveLength(6);
    for (const r of REACTIONS) expect(isReactionId(r.id)).toBe(true);
    expect(isReactionId('poop')).toBe(false);
    expect(isReactionId(3)).toBe(false);
    expect(isReactionId('__proto__')).toBe(false);
  });

  it('drops a guest reaction with an unknown id and rebuilds a good one', () => {
    expect(validateNetMessage({ type: 'react', id: 'rocket' })).toBeNull();
    expect(validateNetMessage({ type: 'react', id: ['fire'] })).toBeNull();
    expect(validateNetMessage({ type: 'react', id: 'fire', extra: 'x' })).toEqual({ type: 'react', id: 'fire' });
  });

  it('caps the relayed name and clamps the paint', () => {
    const msg = validateNetMessage({ type: 'reaction', id: 'clap', name: 'x'.repeat(200), colorIndex: 1e9 });
    expect(msg).toMatchObject({ type: 'reaction', id: 'clap', colorIndex: 63 });
    expect((msg as { name: string }).name.length).toBe(40);
    expect(validateNetMessage({ type: 'reaction', id: 'clap', name: 5 })).toBeNull();
    expect(validateNetMessage({ type: 'reaction', id: 'clap', name: 'Ann', colorIndex: Number.NaN })).toEqual({
      type: 'reaction', id: 'clap', name: 'Ann',
    });
  });
});
