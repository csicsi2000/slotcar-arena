import type { CoachReport, CornerCoach, SpeedTrace } from '../game/Coach';
import './progress.css';

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

const W = 320;
const H = 104;
const PAD_Y = 8;
const AXIS = 14;

/** A short label for one corner's verdict ("T3 −12 m"). */
export function cornerLabel(c: CornerCoach): string {
  if (c.verdict === 'extra') return 'extra lift';
  const name = `T${c.corner}`;
  if (c.verdict === 'missed') return `${name} flat`;
  if (c.verdict === 'match') return `${name} ✓`;
  const d = Math.round(c.delta ?? 0);
  return `${name} ${d < 0 ? '−' : '+'}${Math.abs(d)} m`;
}

function polyline(trace: SpeedTrace, x: (d: number) => number, y: (v: number) => number): string {
  const every = Math.max(1, Math.floor(trace.v.length / 260));
  const pts: string[] = [];
  for (let i = 0; i < trace.v.length; i += every) {
    const v = trace.v[i];
    if (Number.isFinite(v)) pts.push(`${x(i * trace.step).toFixed(1)},${y(v).toFixed(1)}`);
  }
  return pts.join(' ');
}

function speedAt(trace: SpeedTrace, d: number): number {
  const i = Math.max(0, Math.min(trace.v.length - 1, Math.round(d / trace.step)));
  const v = trace.v[i];
  return Number.isFinite(v) ? v : 0;
}

/** The speed-trace chart with lift and deslot markers, as SVG markup. */
export function coachChartSvg(report: CoachReport): string {
  const all = [...report.player.v, ...report.ref.v].filter(Number.isFinite);
  const lo = Math.max(0, Math.min(...all) - 2);
  const hi = Math.max(...all) + 2;
  const x = (d: number) => (d / Math.max(1, report.length)) * W;
  const y = (v: number) => PAD_Y + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - PAD_Y - AXIS);
  let marks = '';
  for (const c of report.corners) {
    if (c.refLift !== null) {
      const px = x(c.refLift);
      const py = y(speedAt(report.ref, c.refLift));
      marks += `<path class="lc-ref-mark" d="M${px.toFixed(1)},${(py - 7).toFixed(1)}l-4,-6h8z"/>`;
    }
    if (c.lift !== null) {
      const px = x(c.lift);
      const py = y(speedAt(report.player, c.lift));
      marks += `<circle class="lc-mark lc-${c.verdict}" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.6"><title>${esc(cornerLabel(c))}</title></circle>`;
    }
    if (c.corner > 0) {
      marks += `<text class="lc-turn" x="${x(c.apex).toFixed(1)}" y="${H - 3}">${c.corner}</text>`;
    }
  }
  for (const d of report.deslots) {
    const px = x(d);
    marks += `<g class="lc-deslot"><path d="M${(px - 4).toFixed(1)},${(H - AXIS - 8).toFixed(1)}l8,8m0,-8l-8,8"/><title>Deslot</title></g>`;
  }
  const summary = report.corners.filter((c) => c.verdict !== 'match').map(cornerLabel).join(', ') || 'all lift points match';
  return `<svg class="lc-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Speed trace against the reference: ${esc(summary)}${report.deslots.length ? `, ${report.deslots.length} deslot${report.deslots.length > 1 ? 's' : ''}` : ''}">
    <line class="lc-axis" x1="0" x2="${W}" y1="${H - AXIS}" y2="${H - AXIS}"/>
    <polyline class="lc-ref" points="${polyline(report.ref, x, y)}"/>
    <polyline class="lc-you" points="${polyline(report.player, x, y)}"/>
    ${marks}
  </svg>`;
}

/**
 * The lift-off coach panel: appears after a time-trial lap with the speed
 * trace against the target ghost or the medal reference. It sits out of the
 * way (over the standings on desktop, a one-line chip on phones that opens
 * on tap) and can be collapsed or closed at any time.
 */
export class LiftCoachPanel {
  readonly el: HTMLElement;
  private report: CoachReport | null = null;
  private collapsed = false;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('section');
    this.el.className = 'lift-coach';
    this.el.setAttribute('aria-label', 'Lift-off coach');
    this.el.hidden = true;
    this.el.addEventListener('click', (e) => {
      const action = (e.target as HTMLElement).closest<HTMLElement>('[data-coach]')?.dataset.coach;
      if (action === 'close') this.hide();
      else if (action === 'collapse') this.setCollapsed(true);
      else if (action === 'expand') this.setCollapsed(false);
    });
    parent.appendChild(this.el);
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  /** Show a lap's report. Phones start collapsed so the track stays clear. */
  show(report: CoachReport): void {
    this.report = report;
    if (this.el.hidden) this.collapsed = document.documentElement.classList.contains('mobile-ui');
    this.el.hidden = false;
    this.render();
  }

  hide(): void {
    this.el.hidden = true;
  }

  private setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.render();
  }

  private render(): void {
    const r = this.report;
    if (!r) return;
    this.el.classList.toggle('collapsed', this.collapsed);
    const diff = r.lapTime - r.refTime;
    const head = `${r.lapTime.toFixed(3)} <span class="${diff <= 0 ? 'ahead' : 'behind'}">${diff <= 0 ? '−' : '+'}${Math.abs(diff).toFixed(3)}</span> vs ${esc(r.refLabel)}`;
    if (this.collapsed) {
      this.el.innerHTML = `<button class="lc-chip" data-coach="expand" aria-expanded="false" title="Open the lift-off coach">
        <b>COACH</b><span>${esc(r.tip)}</span></button>
        <button class="lc-x" data-coach="close" aria-label="Close the lift-off coach">×</button>`;
      return;
    }
    const chips = r.corners.map((c) => `<span class="lc-c lc-${c.verdict}">${esc(cornerLabel(c))}</span>`).join('');
    this.el.innerHTML = `
      <header class="lc-head">
        <h4>Lift-off coach</h4>
        <span class="lc-time">${head}</span>
        <button class="lc-x" data-coach="collapse" aria-expanded="true" aria-label="Collapse the lift-off coach">–</button>
        <button class="lc-x" data-coach="close" aria-label="Close the lift-off coach">×</button>
      </header>
      <p class="lc-tip">${esc(r.tip)}</p>
      ${coachChartSvg(r)}
      <div class="lc-legend"><span class="lc-key you">you</span><span class="lc-key ref">reference</span><span class="lc-key lift">lift point</span>${r.deslots.length ? '<span class="lc-key off">deslot</span>' : ''}</div>
      <div class="lc-corners">${chips}</div>`;
  }
}
