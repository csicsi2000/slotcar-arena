/** Standard-gamepad buttons the game binds, by their Xbox names. */
export type PadButton = 'A' | 'B' | 'X' | 'Y' | 'LB' | 'RB' | 'LT' | 'RT' | 'START';

/**
 * The one list of driving controls. The HUD card, the Controls dialog and
 * the README all describe these bindings, so they live here once instead of
 * being retyped (and drifting apart) in three places.
 */
export interface ControlBinding {
  action: string;
  keyboard: string;
  controller: string;
  /** Controller buttons, drawn as gamepad icons (in the order they are listed). */
  pad?: PadButton[];
  /** Short form for the always-visible HUD card; omitted = not on the card. */
  card?: string;
  /** The HUD card's label and its keys / mouse buttons, drawn as keycaps
   * (LMB / RMB draw a mouse). */
  cardLabel?: string;
  cardKeys?: string[];
}

export const CONTROLS: ControlBinding[] = [
  { action: 'Throttle (analog)', keyboard: 'Throttle lever, hold left mouse, W / ↑', controller: 'Right trigger (RT / R2)', pad: ['RT'], card: 'Lever / W / RT', cardLabel: 'Throttle', cardKeys: ['LMB', 'W'] },
  { action: 'Lane change / enter box (hold)', keyboard: 'Space, F, right mouse or the LANE CHANGE button — at the pit-entry line it takes you into the box', controller: 'A / Cross or RB / R1', pad: ['A', 'RB'], card: 'Space / F / RMB / A', cardLabel: 'Lane / box', cardKeys: ['Space', 'RMB'] },
  { action: 'Horn (hold)', keyboard: 'E or the HORN button', controller: 'X / Square', pad: ['X'], card: 'E / X', cardLabel: 'Horn', cardKeys: ['E'] },
  { action: 'Push-to-pass: boost / DRS (hold)', keyboard: 'Shift or the BOOST button — only in races with push-to-pass on', controller: 'LT / L2 or B / Circle', pad: ['LT', 'B'], card: 'Shift / LT', cardLabel: 'Boost / DRS', cardKeys: ['Shift'] },
  { action: 'Ready up (race weekend)', keyboard: 'R or the READY button', controller: '—' },
  { action: 'Camera view (cycle)', keyboard: 'C or the VIEW button — Follow → Cockpit → Overview', controller: 'Y / Triangle', pad: ['Y'], card: 'C / Y', cardLabel: 'Camera', cardKeys: ['C'] },
  { action: 'Zoom / pan camera', keyboard: 'Mouse wheel, + / −, pinch or ZOOM buttons; middle-mouse drag pans', controller: '—' },
  { action: 'Menu', keyboard: 'Esc', controller: 'Start / Options', pad: ['START'] },
];

/** Standard-gamepad button indices used by the game. */
export const PAD = {
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  RB: 5,
  LT: 6,
  RT: 7,
  START: 9,
} as const;
