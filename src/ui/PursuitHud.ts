import { CAR_COLORS, type CarVisual, type RaceSnapshot } from '../core/types';
import { alive } from '../game/Pursuit';
import './pursuit.css';

/** One rival in the pursuit readout. */
export interface PursuitRival {
  name: string;
  colorIndex: number;
  /** Metres and seconds between the two cars. */
  gap: number;
  time: number;
}

/** What the driver's HUD shows of a pursuit race. */
export interface PursuitHudData {
  /** Race lap under way and the lap limit. */
  lap: number;
  lapLimit: number;
  /** Cars still running, of how many started. */
  running: number;
  total: number;
  /** The car this driver chases, and the one chasing it. */
  target: PursuitRival | null;
  chaser: PursuitRival | null;
  /** This driver was caught: by whom, and how many went out before. */
  out: { by: string | null; index: number } | null;
  /** The chase is over: the winner's name, and whether it was this driver. */
  winner: { name: string; you: boolean; timeout: boolean } | null;
  /** The newest elimination, for the banner (counts up on every catch). */
  latest: { count: number; text: string; tone: 'you-caught' | 'you-out' | 'other' } | null;
}

/** Build the readout for car `localId` from a snapshot (host or guest). */
export function pursuitHudData(snap: RaceSnapshot, localId: number): PursuitHudData | null {
  const p = snap.session.pursuit;
  if (!p || snap.session.type !== 'race' || !p.order.includes(localId)) return null;
  const byId = new Map<number, CarVisual>(snap.cars.map((c) => [c.id, c]));
  const me = byId.get(localId);
  const name = (id: number) => byId.get(id)?.name ?? 'a rival';
  const rival = (id: number | undefined, from: CarVisual | undefined): PursuitRival | null => {
    if (id === undefined || id < 0 || !from?.pursuitGap) return null;
    const car = byId.get(id);
    if (!car) return null;
    return { name: car.name, colorIndex: car.colorIndex, gap: from.pursuitGap.gap, time: from.pursuitGap.time };
  };
  const mine = me?.pursuit;
  const chaserId = mine?.chaser;
  const outIndex = p.out.findIndex((o) => o.id === localId);
  const last = p.out[p.out.length - 1];
  let latest: PursuitHudData['latest'] = null;
  if (last) {
    const tone = last.by === localId ? 'you-caught' : last.id === localId ? 'you-out' : 'other';
    const left = p.order.length - p.out.length;
    const text = last.by < 0 ? `${name(last.id)} retires`
      : tone === 'you-caught' ? `Caught! You caught ${name(last.id)}`
        : tone === 'you-out' ? `Caught by ${name(last.by)} — you are out`
          : `${name(last.by)} catches ${name(last.id)}${left > 1 ? ` — ${left} left` : ''}`;
    latest = { count: p.out.length, text, tone };
  }
  return {
    lap: p.lap,
    lapLimit: p.lapLimit,
    running: alive(p).length,
    total: p.order.length,
    target: rival(mine?.target, me),
    // The chaser's own gap is the gap to us.
    chaser: rival(chaserId, chaserId !== undefined && chaserId >= 0 ? byId.get(chaserId) : undefined),
    out: outIndex >= 0 ? { by: p.out[outIndex].by >= 0 ? name(p.out[outIndex].by) : null, index: outIndex + 1 } : null,
    winner: p.winner !== undefined
      ? { name: name(p.winner), you: p.winner === localId, timeout: !!p.timeout }
      : null,
    latest,
  };
}

function hex(n: number): string {
  return '#' + n.toString(16).padStart(6, '0');
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** Seconds an elimination banner stays up. */
const BANNER_TIME = 3.5;

/**
 * The pursuit readout in the race panel (target and chaser with distance
 * and time gaps, lap and cars left) and the centre banner for catches and
 * the win.
 */
export class PursuitHud {
  private card: HTMLElement;
  readonly banner: HTMLElement;
  private html = '';
  private seen = 0;
  private bannerUntil = 0;
  private wonShown = false;

  constructor(panel: HTMLElement, hud: HTMLElement, before: Element | null) {
    this.card = document.createElement('div');
    this.card.className = 'pursuit-card';
    this.card.id = 'hud-pursuit';
    this.card.style.display = 'none';
    panel.insertBefore(this.card, before);
    this.banner = document.createElement('div');
    this.banner.className = 'pursuit-banner';
    this.banner.id = 'hud-pursuit-banner';
    this.banner.setAttribute('role', 'status');
    this.banner.setAttribute('aria-live', 'assertive');
    this.banner.style.display = 'none';
    hud.appendChild(this.banner);
  }

  update(data: PursuitHudData | null): void {
    if (!data) {
      if (this.card.style.display !== 'none') this.card.style.display = 'none';
      if (this.banner.style.display !== 'none') this.banner.style.display = 'none';
      this.seen = 0;
      this.wonShown = false;
      return;
    }
    if (this.card.style.display !== '') this.card.style.display = '';
    // Two lines per rival so the name always has room in the narrow race
    // panel: role and time gap on top, the car and the distance below.
    const row = (label: string, r: PursuitRival | null, cls: string) => r
      ? `<div class="pc-row ${cls}"><span class="pc-label">${label}</span><b class="pc-time">${r.time.toFixed(2)} s</b>`
        + `<span class="pc-car"><span class="pc-dot" style="background:${hex(CAR_COLORS[r.colorIndex % CAR_COLORS.length])}"></span><span class="pc-name">${esc(r.name)}</span></span>`
        + `<span class="pc-dist">${r.gap < 100 ? r.gap.toFixed(1) : Math.round(r.gap)} m</span></div>`
      : '';
    const body = data.out
      ? `<div class="pc-out">OUT${data.out.by ? ` — caught by ${esc(data.out.by)}` : ''}</div>`
      : data.winner
        ? `<div class="pc-win">${data.winner.you ? 'You win the pursuit!' : `${esc(data.winner.name)} wins`}</div>`
        : `${row('Chasing', data.target, 'target')}${row('Chased by', data.chaser, 'chaser')}`;
    // No head: the race panel above already shows the lap and the cars left.
    const html = body;
    if (html !== this.html) {
      this.html = html;
      this.card.innerHTML = html;
    }

    // Banner: every new catch, then the winner.
    const now = performance.now() / 1000;
    if (data.latest && data.latest.count > this.seen) {
      this.seen = data.latest.count;
      this.show(data.latest.text, data.latest.tone);
      this.bannerUntil = now + BANNER_TIME;
    } else if (data.latest && data.latest.count < this.seen) {
      this.seen = data.latest.count;
    }
    if (data.winner && !this.wonShown && now >= this.bannerUntil - BANNER_TIME + 1.2) {
      this.wonShown = true;
      this.show(data.winner.you ? 'You win the pursuit!' : `${data.winner.name} wins the pursuit`, data.winner.you ? 'you-caught' : 'other');
      this.bannerUntil = now + BANNER_TIME;
    }
    const up = now < this.bannerUntil;
    if (this.banner.style.display !== (up ? '' : 'none')) this.banner.style.display = up ? '' : 'none';
  }

  private show(text: string, tone: string): void {
    this.banner.textContent = text;
    this.banner.className = `pursuit-banner ${tone}`;
  }
}
