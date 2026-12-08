import type { CarVisual } from '../core/types';
import { authorRevealed, MEDAL_LABEL, MEDALS, medalRank, type Medal, type MedalTimes } from '../game/Medals';
import { displaySplits, formatSplit, SECTOR_COLOR_NAME, SECTOR_COUNT, type SectorTimes } from '../game/Sectors';
import './progress.css';

/**
 * Markup for medals and sector splits: track-card medal badges, the racer
 * card's medal count, the time-trial target table, live sector chips (HUD,
 * Lap Times panel, party timing tower) and the medal-unlock banner.
 */

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** A round medal disc (decorative; the label carries the meaning). */
export function medalDiscHtml(medal: Medal, size: 'sm' | 'md' = 'sm'): string {
  return `<span class="medal-disc medal-${medal} ${size}" aria-hidden="true"></span>`;
}

/** Wrap a track thumbnail with the best medal won there (unchanged without one). */
export function thumbWithMedal(svg: string, medal: Medal | null): string {
  if (!medal || !svg) return svg;
  return `<div class="map-thumb-wrap">${svg}<span class="map-medal medal-${medal}" title="Best medal: ${MEDAL_LABEL[medal]}" role="img" aria-label="Best medal: ${MEDAL_LABEL[medal]}"></span></div>`;
}

/** The racer card's medal tally. */
export function medalCountHtml(counts: Record<Medal, number>, circuits: number): string {
  const total = MEDALS.reduce((n, m) => n + counts[m], 0);
  const chips = [...MEDALS].reverse()
    .filter((m) => m !== 'author' || counts.author > 0)
    .map((m) => `<span class="medal-count" title="${MEDAL_LABEL[m]} medals">${medalDiscHtml(m)}<b>${counts[m]}</b></span>`)
    .join('');
  return `<div class="profile-row medal-row"><span class="row-label">Medals</span>
    <span class="medal-counts" aria-label="${total} of ${circuits} circuits with a medal">${chips}<small>${total}/${circuits} circuits</small></span></div>`;
}

/**
 * The medal targets of a circuit for the time-trial panel. The author time
 * stays a question mark until gold is won.
 */
export function medalTargetsHtml(times: MedalTimes | null, best: Medal | null, pending: boolean, bestLap: number | null): string {
  if (!times) {
    return `<div class="medal-table"><span class="hint">${pending ? 'Working out the medal times for this circuit…' : 'Medal times are not available for this circuit.'}</span></div>`;
  }
  const rows = MEDALS.map((m) => {
    const hidden = m === 'author' && !authorRevealed(best);
    const won = medalRank(best) >= medalRank(m);
    return `<div class="medal-target ${won ? 'won' : ''}">${medalDiscHtml(m, 'md')}<span>${MEDAL_LABEL[m]}</span><b>${hidden ? '?' : times[m].toFixed(m === 'author' ? 2 : 1)}</b>${won ? '<em>✓</em>' : ''}</div>`;
  }).join('');
  return `<div class="medal-table">${rows}</div>
    <p class="hint">${best ? `Best medal: <b>${MEDAL_LABEL[best]}</b>${bestLap ? ` (${bestLap.toFixed(3)} s)` : ''}.` : 'No medal yet.'} ${authorRevealed(best) ? 'The author time is the reference lap itself.' : 'Win gold to reveal the hidden author time.'}</p>`;
}

/** Three split chips: times where known, coloured purple / green / yellow. */
export function sectorChipsHtml(sectors: SectorTimes | undefined, opts: { last?: boolean; compact?: boolean } = {}): string {
  const shown = opts.last && sectors
    ? { times: sectors.last, colors: sectors.lastC, live: false }
    : displaySplits(sectors);
  let html = '';
  for (let i = 0; i < SECTOR_COUNT; i++) {
    const t = shown.times[i];
    const color = t > 0 ? SECTOR_COLOR_NAME[shown.colors[i] ?? 0] : 'none';
    html += `<span class="sec sec-${color}" title="Sector ${i + 1}${t > 0 ? `: ${formatSplit(t)} s` : ''}">${opts.compact ? '' : `<small>S${i + 1}</small>${t > 0 ? formatSplit(t) : '—'}`}</span>`;
  }
  return `<span class="sec-chips ${opts.compact ? 'compact' : ''}">${html}</span>`;
}

/** The Lap Times panel's sector block for one car: last lap and bests. */
export function lapSectorsHtml(car: CarVisual, bestSectors: number[] | undefined): string {
  const s = car.sectors;
  if (!s || (s.last.length === 0 && s.cur.length === 0)) return '';
  const best = s.best.map((t, i) => {
    const overall = t > 0 && bestSectors && bestSectors[i] > 0 && t <= bestSectors[i] + 1e-9;
    return `<span class="sec sec-${t > 0 ? (overall ? 'purple' : 'green') : 'none'}"><small>S${i + 1}</small>${formatSplit(t)}</span>`;
  }).join('');
  const ideal = s.best.every((t) => t > 0) ? s.best.reduce((a, b) => a + b, 0) : 0;
  return `<div class="lap-sectors">
    <div><span class="hint">This lap</span>${sectorChipsHtml(s)}</div>
    ${s.last.length ? `<div><span class="hint">Last lap</span>${sectorChipsHtml(s, { last: true })}</div>` : ''}
    <div><span class="hint">Best sectors</span><span class="sec-chips">${best}</span>${ideal ? `<span class="hint">ideal ${ideal.toFixed(3)}</span>` : ''}</div>
  </div>`;
}

/** The big-screen tower's mini-sector bars. */
export function towerSectorsHtml(sectors: SectorTimes | undefined): string {
  return sectorChipsHtml(sectors, { compact: true }).replace('sec-chips', 'sec-chips bc-sec');
}

/**
 * The medal-unlock celebration: a banner over the HUD that a screen reader
 * announces (role=status, aria-live) and that clears itself.
 */
export class MedalBanner {
  readonly el: HTMLElement;
  private timer = 0;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'medal-banner';
    this.el.setAttribute('role', 'status');
    this.el.setAttribute('aria-live', 'assertive');
    this.el.setAttribute('aria-atomic', 'true');
    this.el.hidden = true;
    parent.appendChild(this.el);
  }

  show(medal: Medal, lapTime: number, next: { medal: Medal; time: number | null } | null): void {
    window.clearTimeout(this.timer);
    this.el.className = `medal-banner medal-${medal}`;
    this.el.innerHTML = `${medalDiscHtml(medal, 'md')}<div><strong>${esc(MEDAL_LABEL[medal])} medal!</strong>
      <span>${lapTime.toFixed(3)} s${next ? ` · next: ${esc(MEDAL_LABEL[next.medal])}${next.time ? ` ${next.time.toFixed(next.medal === 'author' ? 2 : 1)} s` : ''}` : ' · every medal won'}</span></div>`;
    this.el.hidden = false;
    this.timer = window.setTimeout(() => { this.el.hidden = true; }, 4500);
  }

  hide(): void {
    window.clearTimeout(this.timer);
    this.el.hidden = true;
  }
}
