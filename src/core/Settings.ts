import {
  clamp, PUSH_TO_PASS_OPTIONS, RACE_LENGTH_OPTIONS, RACE_MODE_OPTIONS, type PushToPass, type RaceMode,
} from './types';
import type { SoundLevels } from '../audio/SoundManager';
import { DESLOT_PENALTY_MAX, DESLOT_PENALTY_MIN, PHYSICS } from '../physics/CarPhysics';

/** Things a driver does with a key. Player 2 has their own set for the
 * shared-keyboard split screen. */
export type KeyAction = 'throttle' | 'lane' | 'horn' | 'boost';

export type KeyBindings = Record<KeyAction, string[]>;

/** Graphics presets: low drops shadows, antialiasing and most smoke and
 * renders at native pixel density; high is the full show. */
export type GraphicsQuality = 'low' | 'medium' | 'high';

/** On-screen throttle: 'press' is full power while held and nothing when
 * let go; 'slide' reads the finger's height for analog power. */
export type ThrottleMode = 'press' | 'slide';

export interface GameSettings {
  sound: SoundLevels;
  /** Player 1 keys (solo, or the left driver in split screen). */
  keys: KeyBindings;
  /** Player 2 keys in split screen. */
  keys2: KeyBindings;
  graphics: GraphicsQuality;
  /** How the on-screen throttle (touch pedal, desktop lever) reads a press. */
  throttleMode: ThrottleMode;
  /** Race distance (an id from RACE_LENGTH_OPTIONS). */
  raceLength: string;
  /** Race format: classic fuel-and-tyres or the joker-lap race. */
  raceMode: RaceMode;
  /** Push-to-pass race option (boost or DRS), independent of the race mode. */
  pushToPass: PushToPass;
  /** Cars may knock the car ahead out of the slot from behind. Off by
   * default: it is too easy to abuse. */
  rearKnockOff: boolean;
  /** Seconds added for each deslot (DESLOT_PENALTY_MIN..MAX). */
  deslotPenalty: number;
  /** The first-launch tutorial has been seen (or skipped). */
  tutorialDone: boolean;
  /** Show the network-quality strip in multiplayer. */
  netOverlay?: boolean;
  /** Calm the UI's animations: 'auto' follows the system setting. */
  reduceMotion: 'auto' | 'on' | 'off';
  /** Size of the on-screen interface (HUD, menus), 1 = as designed. */
  uiScale: number;
  /** Bold, numbered car markers that never rely on colour alone. */
  contrastMarkers: boolean;
  /** Controller and phone vibration. */
  vibration: boolean;
  /** Show the on-screen throttle and horn on desktop too. */
  screenControls: boolean;
  /** Where the track is laid out: open country, or a living-room floor. */
  scenery: 'landscape' | 'room';
  /** Hide emoji reactions (and the bar that sends them) on this screen. */
  hideReactions: boolean;
}

export const UI_SCALES = [0.85, 1, 1.15, 1.3] as const;

export const SETTINGS_KEY = 'slotcar.settings';

/** Key names are KeyboardEvent.key, lower-cased (' ' is the space bar). */
export const DEFAULT_KEYS: KeyBindings = {
  throttle: ['w', 'arrowup'],
  lane: [' ', 'f'],
  horn: ['e'],
  boost: ['shift'],
};

/** Shared keyboard: player 2 gets the arrows and the keys around them;
 * player 1 keeps every one of their own keys that player 2 does not use. */
export const DEFAULT_KEYS_P2: KeyBindings = {
  throttle: ['arrowup'],
  lane: ['arrowleft', 'enter'],
  horn: ['arrowright'],
  boost: ['arrowdown'],
};

/** Keys the game itself uses; a binding never steals them. */
export const RESERVED_KEYS = ['escape', 'c', 'v', 'r', '+', '=', '-', '_'];

export function defaultSettings(): GameSettings {
  return {
    sound: { master: 1, engine: 1, effects: 1, horn: 1 },
    keys: cloneKeys(DEFAULT_KEYS),
    keys2: cloneKeys(DEFAULT_KEYS_P2),
    graphics: defaultQuality(),
    throttleMode: 'press',
    raceLength: 'l8',
    raceMode: 'joker',
    pushToPass: 'off',
    rearKnockOff: false,
    deslotPenalty: PHYSICS.deslotPenalty,
    tutorialDone: false,
    reduceMotion: 'auto',
    uiScale: 1,
    contrastMarkers: false,
    vibration: true,
    screenControls: false,
    scenery: 'landscape',
    hideReactions: false,
  };
}

/** Phones and tablets start on medium; desktops on high. */
function defaultQuality(): GraphicsQuality {
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) return 'medium';
  } catch { /* no matchMedia (tests) */ }
  return 'high';
}

function cloneKeys(keys: KeyBindings): KeyBindings {
  return {
    throttle: [...keys.throttle], lane: [...keys.lane], horn: [...keys.horn], boost: [...keys.boost],
  };
}

function sanitizeKeys(raw: unknown, fallback: KeyBindings): KeyBindings {
  const out = cloneKeys(fallback);
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  const saved = new Set<KeyAction>();
  for (const action of Object.keys(out) as KeyAction[]) {
    const list = r[action];
    if (!Array.isArray(list)) continue;
    const keys = list
      .filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 20)
      .map((k) => k.toLowerCase())
      .filter((k) => !RESERVED_KEYS.includes(k))
      .slice(0, 3);
    if (keys.length) {
      out[action] = keys;
      saved.add(action);
    }
  }
  // An action added after these keys were saved (push-to-pass) falls back
  // to its default, minus any key the player already gave another action.
  const taken = new Set([...saved].flatMap((a) => out[a]));
  for (const action of Object.keys(out) as KeyAction[]) {
    if (!saved.has(action)) out[action] = out[action].filter((k) => !taken.has(k));
  }
  return out;
}

export function sanitizeSettings(raw: unknown): GameSettings {
  const base = defaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, any>;
  const level = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0, 1) : d);
  return {
    sound: {
      master: level(r.sound?.master, 1),
      engine: level(r.sound?.engine, 1),
      effects: level(r.sound?.effects, 1),
      horn: level(r.sound?.horn, 1),
    },
    keys: sanitizeKeys(r.keys, DEFAULT_KEYS),
    keys2: sanitizeKeys(r.keys2, DEFAULT_KEYS_P2),
    graphics: r.graphics === 'low' || r.graphics === 'medium' || r.graphics === 'high' ? r.graphics : base.graphics,
    throttleMode: r.throttleMode === 'slide' ? 'slide' : 'press',
    raceLength: RACE_LENGTH_OPTIONS.some((o) => o.id === r.raceLength) ? r.raceLength : base.raceLength,
    raceMode: RACE_MODE_OPTIONS.some((o) => o.id === r.raceMode) ? r.raceMode : base.raceMode,
    pushToPass: PUSH_TO_PASS_OPTIONS.some((o) => o.id === r.pushToPass) ? r.pushToPass : base.pushToPass,
    rearKnockOff: r.rearKnockOff === true,
    deslotPenalty: sanitizeDeslotPenalty(r.deslotPenalty),
    tutorialDone: r.tutorialDone === true,
    netOverlay: r.netOverlay !== false,
    reduceMotion: r.reduceMotion === 'on' || r.reduceMotion === 'off' ? r.reduceMotion : 'auto',
    uiScale: UI_SCALES.includes(r.uiScale) ? r.uiScale : 1,
    contrastMarkers: r.contrastMarkers === true,
    vibration: r.vibration !== false,
    screenControls: r.screenControls === true,
    scenery: r.scenery === 'room' ? 'room' : 'landscape',
    hideReactions: r.hideReactions === true,
  };
}

/** A whole number of seconds in the allowed range (the default otherwise). */
export function sanitizeDeslotPenalty(v: unknown): number {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n)) return PHYSICS.deslotPenalty;
  return clamp(Math.round(n), DESLOT_PENALTY_MIN, DESLOT_PENALTY_MAX);
}

export function loadSettings(): GameSettings {
  try {
    const text = localStorage.getItem(SETTINGS_KEY);
    if (text) return sanitizeSettings(JSON.parse(text));
  } catch { /* blocked storage or corrupt JSON */ }
  return defaultSettings();
}

export function saveSettings(settings: GameSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch { /* storage full or blocked */ }
}

/** Human name for a key, for the settings screen and the controls card. */
export function keyLabel(key: string): string {
  const names: Record<string, string> = {
    ' ': 'Space', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
    enter: 'Enter', shift: 'Shift', control: 'Ctrl', alt: 'Alt', tab: 'Tab', backspace: 'Backspace',
  };
  return names[key] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1));
}

export function keysLabel(keys: string[]): string {
  return keys.length ? keys.map(keyLabel).join(' / ') : '—';
}
