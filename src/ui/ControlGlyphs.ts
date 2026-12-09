import type { ControlBinding, PadButton } from './controls';
import './controls.css';

/**
 * Small inline icons for control hints, so a controller button never reads
 * like a keyboard key: keys are keycaps, mouse buttons a mouse, and gamepad
 * buttons look like the pad (coloured face buttons, trigger and bumper
 * shapes). Each icon carries the PlayStation name in its tooltip.
 */

const PS_NAME: Record<PadButton, string> = {
  A: 'Cross', B: 'Circle', X: 'Square', Y: 'Triangle', LB: 'L1', RB: 'R1', LT: 'L2', RT: 'R2', START: 'Options',
};

const PAD_TITLE: Record<PadButton, string> = {
  A: 'A button', B: 'B button', X: 'X button', Y: 'Y button',
  LB: 'Left bumper', RB: 'Right bumper', LT: 'Left trigger', RT: 'Right trigger', START: 'Start / Menu',
};

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** One controller button as a gamepad icon. */
export function padIcon(b: PadButton): string {
  const title = `${PAD_TITLE[b]} (${PS_NAME[b]})`;
  const kind = b === 'LT' || b === 'RT' ? 'trigger' : b === 'LB' || b === 'RB' ? 'bumper' : b === 'START' ? 'start' : `face face-${b.toLowerCase()}`;
  // The menu button is drawn as its three-line glyph, like on the pad.
  const label = b === 'START' ? '<i></i>' : b;
  return `<span class="pad-btn ${kind}" title="${title}" aria-label="${title}" role="img">${label}</span>`;
}

/** One key as a keycap; LMB / RMB / MMB draw a mouse with that button lit. */
export function keyIcon(k: string): string {
  const mouse = { LMB: 'left', RMB: 'right', MMB: 'middle' }[k];
  if (mouse) {
    const title = `${mouse[0].toUpperCase()}${mouse.slice(1)} mouse button`;
    return `<span class="mouse-btn ${mouse}" title="${title}" aria-label="${title}" role="img"><i></i></span>`;
  }
  return `<kbd class="key-cap${k.length > 1 ? ' wide' : ''}">${esc(k)}</kbd>`;
}

export function padIcons(buttons: readonly PadButton[] | undefined): string {
  return (buttons ?? []).map(padIcon).join('');
}

export function keyIcons(keys: readonly string[] | undefined): string {
  return (keys ?? []).map(keyIcon).join('');
}

/**
 * The always-visible HUD controls card: one row per binding, the label,
 * then the keyboard / mouse icons and the controller icons in their own
 * column so the two never mix.
 */
export function controlsCardRows(controls: readonly ControlBinding[]): string {
  const head = '<div class="ctrl-line ctrl-head"><span></span><b class="ctrl-keys" title="Keyboard / mouse">⌨</b><b class="ctrl-pads" title="Controller">🎮</b></div>';
  return head + controls.filter((c) => c.cardLabel).map((c) => `<div class="ctrl-line"><span>${esc(c.cardLabel!)}</span>`
    + `<b class="ctrl-keys">${keyIcons(c.cardKeys)}</b><b class="ctrl-pads">${padIcons(c.pad)}</b></div>`).join('');
}

/** The Controls dialog's controller cell: the icons, then the names. */
export function controllerCell(c: ControlBinding): string {
  if (!c.pad?.length) return esc(c.controller);
  return `<span class="ctrl-pad-cell"><span class="ctrl-pad-icons">${padIcons(c.pad)}</span><span class="ctrl-pad-names">${esc(c.controller)}</span></span>`;
}
