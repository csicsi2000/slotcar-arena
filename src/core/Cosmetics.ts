import type { MedalTier } from '../game/RaceEvents';

/**
 * Cosmetic unlocks: paint finishes, horn sounds, racing numbers and livery
 * stripes. They change how a car looks and sounds and nothing else, so the
 * host never checks whether a guest has really earned them: every value
 * that arrives is only mapped onto the catalogue (unknown → default).
 * Unlocking happens on the player's own screen (see game/Achievements).
 */

export type FinishId = 'gloss' | 'metallic' | 'matte' | 'chrome' | 'glow' | 'gold';
export type HornId = 'classic' | 'air' | 'truck' | 'squeeze' | 'twotone' | 'beep';
export type LiveryId = 'none' | 'twin' | 'centre' | 'side' | 'pinstripe';

/** What a car wears on top of its paint and body. */
export interface Cosmetics {
  finish: FinishId;
  horn: HornId;
  /** Racing number on the roundels; 0 = the paint's own number. */
  number: number;
  livery: LiveryId;
}

export const DEFAULT_COSMETICS: Cosmetics = { finish: 'gloss', horn: 'classic', number: 0, livery: 'none' };

/** How an item is earned. */
export type UnlockRule =
  | { kind: 'free' }
  | { kind: 'achievement'; id: string }
  /** Medals on `count` different circuits, at `tier` or better. */
  | { kind: 'medals'; tier: MedalTier; count: number };

export interface CosmeticItem<T> {
  id: T;
  label: string;
  hint: string;
  unlock: UnlockRule;
}

const FREE: UnlockRule = { kind: 'free' };
const ach = (id: string): UnlockRule => ({ kind: 'achievement', id });

export const FINISHES: CosmeticItem<FinishId>[] = [
  { id: 'gloss', label: 'Gloss', hint: 'Clear-coated factory paint', unlock: FREE },
  { id: 'metallic', label: 'Metallic', hint: 'Metal-flake paint that sparkles in the light', unlock: ach('podium') },
  { id: 'matte', label: 'Matte', hint: 'Flat, satin-black-style finish in your colour', unlock: ach('races-10') },
  { id: 'chrome', label: 'Chrome', hint: 'Mirror-polished, tinted with your paint', unlock: ach('weekend-win') },
  { id: 'glow', label: 'Night glow', hint: 'Bodywork that glows on night circuits', unlock: ach('laps-100') },
  { id: 'gold', label: 'Gold leaf', hint: 'Solid gold bodywork', unlock: { kind: 'medals', tier: 'gold', count: 3 } },
];

export const HORNS: CosmeticItem<HornId>[] = [
  { id: 'classic', label: 'Two-tone', hint: 'The classic beep-beep', unlock: FREE },
  { id: 'air', label: 'Air horn', hint: 'A three-note stadium blast', unlock: ach('honk-100') },
  { id: 'truck', label: 'Big rig', hint: 'Deep truck horn', unlock: ach('beat-hard') },
  { id: 'squeeze', label: 'Squeeze horn', hint: 'Honk-honk, like a clown car', unlock: ach('deslot-10') },
  { id: 'twotone', label: 'Euro siren', hint: 'Alternating high-low', unlock: ach('overtakes-50') },
  { id: 'beep', label: 'Pocket beep', hint: 'A tiny city-car chirp', unlock: { kind: 'medals', tier: 'bronze', count: 3 } },
];

export const LIVERIES: CosmeticItem<LiveryId>[] = [
  { id: 'none', label: 'Plain', hint: 'No extra stripes', unlock: FREE },
  { id: 'twin', label: 'Twin stripes', hint: 'Two racing stripes nose to tail', unlock: ach('clean-12') },
  { id: 'centre', label: 'Centre band', hint: 'One broad band over the top', unlock: ach('pole-win') },
  { id: 'side', label: 'Side flash', hint: 'A band along both flanks', unlock: ach('lane-switch-triple') },
  { id: 'pinstripe', label: 'Gold pinstripe', hint: 'Fine gold lines over the top', unlock: { kind: 'medals', tier: 'gold', count: 1 } },
];

/** Racing numbers: 0 is the paint's own number, always available. */
export const RACING_NUMBERS: CosmeticItem<number>[] = [
  { id: 0, label: 'Auto', hint: 'The number that goes with your paint', unlock: FREE },
  { id: 7, label: '7', hint: 'Lucky seven', unlock: ach('first-win') },
  { id: 13, label: '13', hint: 'Unlucky for some', unlock: ach('comeback') },
  { id: 27, label: '27', hint: 'For the chargers', unlock: ach('hard-charger') },
  { id: 44, label: '44', hint: 'A lap-hungry number', unlock: ach('laps-100') },
  { id: 77, label: '77', hint: 'Pit-lane royalty', unlock: ach('perfect-pit') },
  { id: 99, label: '99', hint: 'The veteran\'s number', unlock: ach('races-50') },
  { id: 1, label: '1', hint: 'Reserved for champions', unlock: ach('champion') },
];

export type CosmeticSlot = keyof Cosmetics;

/** Every catalogue, by the profile field it fills. */
export const COSMETIC_SLOTS: { slot: CosmeticSlot; label: string; items: CosmeticItem<string | number>[] }[] = [
  { slot: 'finish', label: 'Finish', items: FINISHES },
  { slot: 'livery', label: 'Livery', items: LIVERIES },
  { slot: 'number', label: 'Number', items: RACING_NUMBERS },
  { slot: 'horn', label: 'Horn', items: HORNS },
];

function pick<T extends string | number>(items: CosmeticItem<T>[], value: unknown, fallback: T): T {
  return items.some((i) => i.id === value) ? value as T : fallback;
}

/** Map anything (storage, the network) onto the catalogue: an unknown
 * value falls back to the default for that slot, never an error. */
export function sanitizeCosmetics(raw: unknown): Cosmetics {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    finish: pick(FINISHES, r.finish, DEFAULT_COSMETICS.finish),
    horn: pick(HORNS, r.horn, DEFAULT_COSMETICS.horn),
    number: pick(RACING_NUMBERS, r.number, DEFAULT_COSMETICS.number),
    livery: pick(LIVERIES, r.livery, DEFAULT_COSMETICS.livery),
  };
}

/** True when every slot holds its default (nothing worth sending). */
export function isDefaultCosmetics(c: Cosmetics | undefined): boolean {
  return !c || (c.finish === 'gloss' && c.horn === 'classic' && c.number === 0 && c.livery === 'none');
}

/** A short stable key, for render caches. */
export function cosmeticsKey(c: Cosmetics | undefined): string {
  const v = c ?? DEFAULT_COSMETICS;
  return `${v.finish}.${v.horn}.${v.number}.${v.livery}`;
}

/** What the unlock check needs to know about the player's progress. */
export interface UnlockState {
  achievements: ReadonlySet<string>;
  /** Circuits with a medal at `tier` or better. */
  medalCount(tier: MedalTier): number;
}

export function isUnlocked(rule: UnlockRule, state: UnlockState): boolean {
  if (rule.kind === 'free') return true;
  if (rule.kind === 'achievement') return state.achievements.has(rule.id);
  return state.medalCount(rule.tier) >= rule.count;
}

function itemOf(slot: CosmeticSlot, value: string | number): CosmeticItem<string | number> | undefined {
  return COSMETIC_SLOTS.find((s) => s.slot === slot)?.items.find((i) => i.id === value);
}

/** The player's own choice with every locked slot put back to its default
 * (a save from another browser, a reset progress file). */
export function allowedCosmetics(raw: unknown, state: UnlockState): Cosmetics {
  const c = sanitizeCosmetics(raw);
  const out = { ...c } as Record<CosmeticSlot, string | number>;
  for (const { slot } of COSMETIC_SLOTS) {
    const item = itemOf(slot, c[slot]);
    if (!item || !isUnlocked(item.unlock, state)) out[slot] = DEFAULT_COSMETICS[slot];
  }
  return out as unknown as Cosmetics;
}

/** Every item a set of unlocks opens, for "new unlock" toasts. */
export function unlockedItems(state: UnlockState): { slot: CosmeticSlot; item: CosmeticItem<string | number> }[] {
  const out: { slot: CosmeticSlot; item: CosmeticItem<string | number> }[] = [];
  for (const { slot, items } of COSMETIC_SLOTS) {
    for (const item of items) if (item.unlock.kind !== 'free' && isUnlocked(item.unlock, state)) out.push({ slot, item });
  }
  return out;
}

/** The label drawn on a car's roundels. */
export function racingNumberLabel(c: Cosmetics | undefined, colorIndex: number): string {
  return c && c.number > 0 ? String(c.number) : String(colorIndex + 1);
}
