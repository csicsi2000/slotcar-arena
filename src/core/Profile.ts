import { CAR_COLORS, DEFAULT_SETUP, sanitizeColor, sanitizeDesign, sanitizeSetup, type CarSetup } from './types';

/** The player's racer setup, kept in browser local storage between visits. */
export interface PlayerProfile {
  name: string;
  /** Paint, an index into CAR_COLORS. */
  colorIndex: number;
  /** Body style, an index into CAR_DESIGNS. */
  design: number;
  /** Garage setup: magnet strength and gear ratio (0..1 each). */
  setup: CarSetup;
}

export const PROFILE_KEY = 'slotcar.profile';
/** The name used to live on its own before profiles existed. */
const LEGACY_NAME_KEY = 'slotcar.name';
export const MAX_NAME = 18;

/** Minimal storage surface (localStorage in the browser, a stub in tests). */
export interface ProfileStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultProfile(): PlayerProfile {
  return { name: 'Player 1', colorIndex: 0, design: 0, setup: { ...DEFAULT_SETUP } };
}

/** Clean a racer name: trimmed, single-spaced, capped, never empty. */
export function cleanName(name: unknown, fallback = 'Player'): string {
  const text = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '';
  return text || fallback;
}

/** Turn anything (stored JSON, a network hello) into a safe profile. */
export function sanitizeProfile(raw: unknown): PlayerProfile {
  const base = defaultProfile();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const colorIndex = sanitizeColor(r.colorIndex, base.colorIndex);
  return {
    name: cleanName(r.name, base.name),
    colorIndex,
    design: sanitizeDesign(r.design, colorIndex),
    setup: sanitizeSetup(r.setup),
  };
}

export function loadProfile(storage: ProfileStorage | null = safeStorage()): PlayerProfile {
  if (!storage) return defaultProfile();
  try {
    const stored = storage.getItem(PROFILE_KEY);
    if (stored) return sanitizeProfile(JSON.parse(stored));
  } catch {
    /* corrupt entry: fall through to the defaults */
  }
  const legacyName = storage.getItem(LEGACY_NAME_KEY);
  return legacyName ? { ...defaultProfile(), name: cleanName(legacyName) } : defaultProfile();
}

export function saveProfile(profile: PlayerProfile, storage: ProfileStorage | null = safeStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(PROFILE_KEY, JSON.stringify(sanitizeProfile(profile)));
  } catch {
    /* storage full or blocked (private mode): the setup just isn't remembered */
  }
}

function safeStorage(): ProfileStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** CSS colour string for a paint index (menu swatches, standings dots). */
export function paintCss(colorIndex: number): string {
  return '#' + CAR_COLORS[colorIndex % CAR_COLORS.length].toString(16).padStart(6, '0');
}
