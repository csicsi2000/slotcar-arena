import { CAR_COLORS } from '../core/types';
import type { RaceAward } from '../game/Awards';
import { esc, hex } from './Panels';
import './progression.css';

const paint = (a: RaceAward) => hex(CAR_COLORS[a.colorIndex % CAR_COLORS.length]);

/** Award cards for the results screen. The container id lets the game
 * re-render it in place when the Driver of the Day changes (a vote). */
export function awardsHtml(awards: RaceAward[], localId: number): string {
  if (!awards.length) return '';
  return `<section class="awards" id="race-awards" aria-label="Awards">${awardsInner(awards, localId)}</section>`;
}

export function awardsInner(awards: RaceAward[], localId: number): string {
  return `<h3>Awards</h3><div class="award-cards">${awards.map((a) => `
    <div class="award-card ${a.carId === localId ? 'me' : ''} ${a.id === 'driverOfTheDay' ? 'dotd' : ''}">
      <div class="award-icon" aria-hidden="true">${a.icon}</div>
      <div class="award-title">${esc(a.title)}</div>
      <div class="award-name"><i style="background:${paint(a)}"></i>${esc(a.name)}</div>
      <div class="award-value">${esc(a.value)}</div>
    </div>`).join('')}</div>`;
}

/** A compact strip of awards under the party-mode podium. */
export function podiumAwardsHtml(awards: RaceAward[]): string {
  if (!awards.length) return '';
  return `<div class="bc-awards">${awards.map((a) => `
    <div class="bc-award ${a.id === 'driverOfTheDay' ? 'dotd' : ''}"><b>${a.icon} ${esc(a.title)}</b>${esc(a.name)} · ${esc(a.value)}</div>`).join('')}</div>`;
}
