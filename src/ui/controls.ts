/**
 * The one list of driving controls. The HUD card, the Controls dialog and
 * the README all describe these bindings, so they live here once instead of
 * being retyped (and drifting apart) in three places.
 */
export interface ControlBinding {
  action: string;
  keyboard: string;
  controller: string;
  /** Short form for the always-visible HUD card; omitted = not on the card. */
  card?: string;
}

export const CONTROLS: ControlBinding[] = [
  { action: 'Throttle (analog)', keyboard: 'Throttle lever, hold left mouse, W / ↑', controller: 'Right trigger (RT / R2)', card: 'Lever / W / RT' },
  { action: 'Lane change / enter box (hold)', keyboard: 'Space, F, right mouse or the LANE CHANGE button — at the pit-entry line it takes you into the box', controller: 'A / Cross or RB / R1', card: 'Space / F / RMB / A' },
  { action: 'Horn (hold)', keyboard: 'E or the HORN button', controller: 'X / Square', card: 'E / X' },
  { action: 'Push-to-pass: boost / DRS (hold)', keyboard: 'Shift or the BOOST button — only in races with push-to-pass on', controller: 'LT / L2 or B / Circle', card: 'Shift / LT' },
  { action: 'Ready up (race weekend)', keyboard: 'R or the READY button', controller: '—' },
  { action: 'Camera view (cycle)', keyboard: 'C or the VIEW button — Follow → Cockpit → Overview', controller: 'Y / Triangle', card: 'C / Y' },
  { action: 'Zoom / pan camera', keyboard: 'Mouse wheel, + / −, pinch or ZOOM buttons; middle-mouse drag pans', controller: '—' },
  { action: 'Menu', keyboard: 'Esc', controller: 'Start' },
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
