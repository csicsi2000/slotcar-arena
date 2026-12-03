import { PIT_QTE_ROUNDS, QTE_GOOD, QTE_MISS, QTE_NONE, QTE_PERFECT, type PitQteView } from '../game/PitQte';

const SIZE = 150;
const R = 58;
const C = SIZE / 2;

/** Point on the dial at `deg` clockwise from 12 o'clock. */
function polar(deg: number, r = R): [number, number] {
  const a = (deg - 90) * Math.PI / 180;
  return [C + Math.cos(a) * r, C + Math.sin(a) * r];
}

/** SVG path of an arc band centred on `center`, `width` degrees wide. */
function arc(center: number, width: number, r = R): string {
  const [x1, y1] = polar(center - width / 2, r);
  const [x2, y2] = polar(center + width / 2, r);
  const large = width > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

const VERDICT: Record<number, [string, string]> = {
  [QTE_PERFECT]: ['PERFECT!', 'perfect'],
  [QTE_GOOD]: ['GOOD', 'good'],
  [QTE_MISS]: ['MISSED', 'miss'],
};

/**
 * The pit-crew dial shown while the car is stopped in its box: a pointer
 * spins round, and the driver stops it in the green with the lane-change
 * control or a tap on the dial itself.
 */
export class PitQteDial {
  private el: HTMLElement;
  private green: SVGPathElement;
  private perfect: SVGPathElement;
  private needle: SVGLineElement;
  private label: HTMLElement;
  private verdict: HTMLElement;
  private timer: HTMLElement;
  private dots: HTMLElement;
  private lastKey = '';
  private tapped = false;

  constructor(root: HTMLElement, extraClass = '') {
    this.el = document.createElement('div');
    this.el.className = `pit-qte ${extraClass}`.trim();
    this.el.style.display = 'none';
    this.el.innerHTML = `
      <div class="pit-qte-title">PIT CREW <span class="pit-qte-label"></span></div>
      <svg viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}" aria-hidden="true">
        <circle cx="${C}" cy="${C}" r="${R}" class="pit-qte-track"/>
        <path class="pit-qte-green"/>
        <path class="pit-qte-perfect"/>
        <line class="pit-qte-needle" x1="${C}" y1="${C}" x2="${C}" y2="${C - R - 6}"/>
        <circle cx="${C}" cy="${C}" r="6" class="pit-qte-hub"/>
      </svg>
      <div class="pit-qte-verdict"></div>
      <div class="pit-qte-dots"></div>
      <div class="pit-qte-timer"></div>
      <div class="pit-qte-hint">Hit the green on all three to leave the box — LANE CHANGE, click or tap</div>`;
    this.green = this.el.querySelector('.pit-qte-green')!;
    this.perfect = this.el.querySelector('.pit-qte-perfect')!;
    this.needle = this.el.querySelector('.pit-qte-needle')!;
    this.label = this.el.querySelector('.pit-qte-label')!;
    this.verdict = this.el.querySelector('.pit-qte-verdict')!;
    this.timer = this.el.querySelector('.pit-qte-timer')!;
    this.dots = this.el.querySelector('.pit-qte-dots')!;
    // The dial is its own button: a tap must not also reach the game canvas.
    this.el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.tapped = true;
    });
    root.appendChild(this.el);
  }

  /** True once after the dial was tapped or clicked. */
  takeTap(): boolean {
    const tapped = this.tapped;
    this.tapped = false;
    return tapped;
  }

  update(view: PitQteView | null, pitTimer: number): void {
    if (!view) {
      if (this.el.style.display !== 'none') this.el.style.display = 'none';
      this.lastKey = '';
      return;
    }
    this.el.style.display = '';
    const key = `${view.round}|${view.greenCenter}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.green.setAttribute('d', arc(view.greenCenter, view.greenWidth));
      this.perfect.setAttribute('d', arc(view.greenCenter, view.perfectWidth));
      this.label.textContent = `· ${view.label}`;
    }
    this.needle.setAttribute('transform', `rotate(${view.pointer.toFixed(1)} ${C} ${C})`);
    const [text, cls] = VERDICT[view.result] ?? ['', ''];
    this.verdict.textContent = text;
    this.verdict.className = `pit-qte-verdict ${cls}`;
    const done = view.results.length >= PIT_QTE_ROUNDS;
    this.el.classList.toggle('done', done && view.result === QTE_NONE);
    this.el.classList.toggle('paused', view.paused && !done);
    let dots = '';
    for (let i = 0; i < PIT_QTE_ROUNDS; i++) {
      const r = view.results[i];
      const c = r === QTE_PERFECT ? 'perfect' : r === QTE_GOOD ? 'good' : r === QTE_MISS ? 'miss' : '';
      dots += `<span class="${c}"></span>`;
    }
    if (this.dots.innerHTML !== dots) this.dots.innerHTML = dots;
    // While events are left the service timer only matters as a floor; the
    // car leaves once the last one is hit.
    this.timer.textContent = done
      ? (pitTimer > 0.1 ? `Crew finishing · ${pitTimer.toFixed(1)} s` : 'GO!')
      : `${PIT_QTE_ROUNDS - view.results.length} to go${view.misses ? ` · ${view.misses} missed` : ''}`;
  }
}
