import type { TrackPiece, Vec2 } from '../core/types';
import {
  CURVE_ANGLES, LANE_CHANGE_LENGTH, RADIUS_CLASSES, STRAIGHT_LENGTHS,
  chainGap, closeLoop, layoutPieces, piecePolyline, poseOnPiece,
  type ChainGap, type PieceLayout,
} from '../track/Pieces';
import './editor-pieces.css';

export interface PieceEditorHost {
  /** The piece list changed: rebuild the map and redraw. */
  onChange(): void;
  setStatus(text: string, error: boolean): void;
}

const MAX_UNDO = 100;

/**
 * The "Set pieces" half of the track editor: a palette of Carrera-style set
 * pieces, the piece chain with its selection and undo history, and the
 * canvas overlay that draws the chain. MapEditor owns the canvas, the map
 * and everything shared with freehand mode.
 */
export class PieceEditor {
  pieces: TrackPiece[];
  selected = -1;
  readonly panel: HTMLElement;
  private host: PieceEditorHost;
  private radiusClass = 2;
  private history: TrackPiece[][] = [];
  private cache: { layout: PieceLayout; gap: ChainGap; lines: Vec2[][] } | null = null;
  private info: HTMLElement;
  private selInfo: HTMLElement;

  constructor(pieces: TrackPiece[], host: PieceEditorHost) {
    this.pieces = pieces.map((p) => ({ ...p }));
    this.host = host;
    this.panel = document.createElement('div');
    this.panel.className = 'pieces-panel';
    const straightBtns = STRAIGHT_LENGTHS.map((len) =>
      `<button class="pc-btn" data-straight="${len}" title="Straight, ${len} m">${pieceIcon({ kind: 'straight', length: len })}<span>${len} m</span></button>`).join('');
    const curveBtns = (sign: 1 | -1) => CURVE_ANGLES.map((deg) =>
      `<button class="pc-btn" data-curve="${sign * deg}" title="${sign > 0 ? 'Left' : 'Right'} curve, ${deg}°">${pieceIcon({ kind: 'curve', radius: 2, angle: sign * deg })}<span>${sign > 0 ? '↰' : '↱'} ${deg}°</span></button>`).join('');
    const radiusBtns = Object.entries(RADIUS_CLASSES).map(([cls, m]) =>
      `<button class="pc-seg-btn" data-radius="${cls}" title="Radius class ${cls}: ${m} m">R${cls}<small>${m} m</small></button>`).join('');
    const laneBtns = ([[0, '⇄', 'Both ways'], [1, '↗', 'Outward'], [-1, '↘', 'Inward']] as const).map(([dir, icon, label]) =>
      `<button class="pc-btn lc lc${dir}" data-lane="${dir}" title="Lane-change straight (${LANE_CHANGE_LENGTH} m): ${label.toLowerCase()}"><b>${icon}</b><span>${label}</span></button>`).join('');
    this.panel.innerHTML = `
      <div class="pc-group">
        <div class="pc-title">Straights</div>
        <div class="pc-row four">${straightBtns}</div>
      </div>
      <div class="pc-group">
        <div class="pc-title">Curves <span class="hint">pick a radius class, then left ↰ or right ↱</span></div>
        <div class="pc-seg">${radiusBtns}</div>
        <div class="pc-row three">${curveBtns(1)}</div>
        <div class="pc-row three">${curveBtns(-1)}</div>
      </div>
      <div class="pc-group">
        <div class="pc-title">Lane change <span class="hint">${LANE_CHANGE_LENGTH} m straight</span></div>
        <div class="pc-row three">${laneBtns}</div>
      </div>
      <div class="pc-selection" id="pc-sel"></div>
      <div class="pc-row three">
        <button class="btn small" data-pc="undo" title="Undo the last change (Ctrl+Z)">Undo</button>
        <button class="btn small" data-pc="pop" title="Remove the last piece">Remove last</button>
        <button class="btn small primary" data-pc="close" title="Close the gap by adding or stretching straights">Close loop</button>
      </div>
      <div class="pc-gap" id="pc-gap"></div>`;
    this.info = this.panel.querySelector('#pc-gap') as HTMLElement;
    this.selInfo = this.panel.querySelector('#pc-sel') as HTMLElement;
    this.bind();
    this.refreshPanel();
  }

  private bind(): void {
    this.panel.querySelectorAll<HTMLButtonElement>('[data-straight]').forEach((b) => {
      b.onclick = () => this.place({ kind: 'straight', length: Number(b.dataset.straight) });
    });
    this.panel.querySelectorAll<HTMLButtonElement>('[data-curve]').forEach((b) => {
      b.onclick = () => this.place({ kind: 'curve', radius: this.radiusClass, angle: Number(b.dataset.curve) });
    });
    this.panel.querySelectorAll<HTMLButtonElement>('[data-lane]').forEach((b) => {
      b.onclick = () => this.place({
        kind: 'straight', length: LANE_CHANGE_LENGTH, laneChange: Number(b.dataset.lane) as -1 | 0 | 1,
      });
    });
    this.panel.querySelectorAll<HTMLButtonElement>('[data-radius]').forEach((b) => {
      b.onclick = () => { this.radiusClass = Number(b.dataset.radius); this.refreshPanel(); };
    });
    this.panel.querySelectorAll<HTMLButtonElement>('[data-pc]').forEach((b) => {
      b.onclick = () => {
        switch (b.dataset.pc) {
          case 'undo': this.undo(); break;
          case 'pop': this.removeLast(); break;
          case 'close': this.closeLoop(); break;
        }
      };
    });
  }

  /** Append a piece, or replace the selected one. */
  place(piece: TrackPiece): void {
    this.remember();
    if (this.selected >= 0 && this.selected < this.pieces.length) {
      this.pieces[this.selected] = piece;
    } else {
      this.pieces.push(piece);
    }
    this.changed();
  }

  deleteSelected(): void {
    if (this.selected < 0 || this.selected >= this.pieces.length) return;
    this.remember();
    this.pieces.splice(this.selected, 1);
    this.selected = Math.min(this.selected, this.pieces.length - 1);
    if (!this.pieces.length) this.selected = -1;
    this.changed();
  }

  removeLast(): void {
    if (!this.pieces.length) return;
    this.remember();
    this.pieces.pop();
    if (this.selected >= this.pieces.length) this.selected = -1;
    this.changed();
  }

  clear(): void {
    if (!this.pieces.length) return;
    this.remember();
    this.pieces = [];
    this.selected = -1;
    this.changed();
  }

  undo(): void {
    const prev = this.history.pop();
    if (!prev) { this.host.setStatus('Nothing to undo', false); return; }
    this.pieces = prev;
    if (this.selected >= this.pieces.length) this.selected = -1;
    this.changed();
  }

  select(index: number): void {
    this.selected = index >= 0 && index < this.pieces.length ? index : -1;
    this.refreshPanel();
  }

  closeLoop(): void {
    const res = closeLoop(this.pieces);
    if (!res.ok) { this.host.setStatus(res.reason, true); return; }
    if (chainGap(this.pieces).closed) { this.host.setStatus(res.note, false); return; }
    this.remember();
    this.pieces = res.pieces;
    this.selected = -1;
    this.changed();
    this.host.setStatus(`${res.note} — the loop is closed`, false);
  }

  private remember(): void {
    this.history.push(this.pieces.map((p) => ({ ...p })));
    if (this.history.length > MAX_UNDO) this.history.shift();
  }

  private changed(): void {
    this.cache = null;
    this.refreshPanel();
    this.host.onChange();
  }

  private geometry() {
    if (!this.cache) {
      const layout = layoutPieces(this.pieces);
      this.cache = {
        layout,
        gap: chainGap(this.pieces),
        lines: layout.placed.map((pp) => piecePolyline(pp, 1.5)),
      };
    }
    return this.cache;
  }

  layout(): PieceLayout { return this.geometry().layout; }
  gap(): ChainGap { return this.geometry().gap; }

  bounds(): { minX: number; maxX: number; minZ: number; maxZ: number } | null {
    const lines = this.geometry().lines;
    if (!lines.length) return null;
    let minX = 0, maxX = 0, minZ = 0, maxZ = 0;
    for (const line of lines) {
      for (const p of line) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      }
    }
    return { minX, maxX, minZ, maxZ };
  }

  /** Index of the piece under a world position, or -1. */
  hitTest(world: Vec2, tolerance: number): number {
    const lines = this.geometry().lines;
    let best = -1;
    let bestD = tolerance;
    lines.forEach((line, i) => {
      for (let k = 0; k + 1 < line.length; k++) {
        const d = segDist(world, line[k], line[k + 1]);
        if (d < bestD) { bestD = d; best = i; }
      }
    });
    return best;
  }

  /** Readouts: selection and the gap between the chain's end and start. */
  refreshPanel(): void {
    this.panel.querySelectorAll<HTMLButtonElement>('[data-radius]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.radius) === this.radiusClass);
    });
    if (this.selected >= 0) {
      this.selInfo.innerHTML = `<span><b>Piece ${this.selected + 1}</b> · ${describe(this.pieces[this.selected])}<br>
        <span class="hint">The palette now replaces this piece</span></span>
        <span class="pc-sel-actions">
          <button class="btn small danger" data-sel="delete" title="Delete (Del)">Delete</button>
          <button class="btn small ghost" data-sel="none" title="Deselect (Esc)">Done</button>
        </span>`;
      (this.selInfo.querySelector('[data-sel="delete"]') as HTMLButtonElement).onclick = () => this.deleteSelected();
      (this.selInfo.querySelector('[data-sel="none"]') as HTMLButtonElement).onclick = () => this.select(-1);
    } else {
      this.selInfo.innerHTML = `<span class="hint">${this.pieces.length
        ? 'The palette adds pieces to the end of the chain. Click a piece on the canvas to replace or delete it.'
        : 'Start laying track: the first piece starts at the green start line, heading right.'}</span>`;
    }
    const g = this.gap();
    const L = this.layout().length;
    if (!this.pieces.length) {
      this.info.className = 'pc-gap';
      this.info.textContent = '';
    } else if (g.closed) {
      this.info.className = 'pc-gap ok';
      this.info.textContent = `✓ Closed loop · ${this.pieces.length} pieces · ${Math.round(L)} m lap`;
    } else {
      this.info.className = 'pc-gap open';
      this.info.innerHTML = `Open: end is <b>${g.gap.toFixed(1)} m</b> from the start, heading off by <b>${fmtDeg(g.headingError)}</b>`
        + `<br><span class="hint">${this.pieces.length} pieces · ${Math.round(L)} m · turned ${fmtDeg(Math.abs(g.totalTurn))}${g.totalTurn > 0 ? ' left' : g.totalTurn < 0 ? ' right' : ''} (a lap needs 360°)</span>`;
    }
  }

  /**
   * Draw the chain. With `onlyOverlay` the real spline has already been
   * drawn underneath (closed loop), so only joints and the selection go on
   * top; an open chain is drawn in full with its gap.
   */
  draw(
    ctx: CanvasRenderingContext2D,
    toScreen: (p: Vec2) => Vec2,
    scale: number,
    width: number,
    onlyOverlay: boolean,
  ): void {
    const { layout, lines, gap } = this.geometry();
    const path = (line: Vec2[]) => {
      ctx.beginPath();
      line.forEach((p, i) => {
        const s = toScreen(p);
        if (i === 0) ctx.moveTo(s.x, s.z); else ctx.lineTo(s.x, s.z);
      });
    };
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    if (!onlyOverlay) {
      lines.forEach((line, i) => {
        const piece = this.pieces[i];
        path(line);
        ctx.lineWidth = Math.max(4, width * scale);
        ctx.strokeStyle = piece.laneChange !== undefined
          ? (piece.laneChange === 0 ? 'rgba(46,200,230,0.55)' : 'rgba(255,176,46,0.5)')
          : i % 2 ? 'rgba(72,88,118,0.92)' : 'rgba(60,74,100,0.92)';
        ctx.stroke();
        path(line);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(215,230,255,0.55)';
        ctx.stroke();
      });
    }
    // Joints between pieces.
    const half = width / 2 + 0.6;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(12,16,24,0.9)';
    for (const pp of layout.placed) {
      const nx = -Math.sin(pp.start.h);
      const nz = Math.cos(pp.start.h);
      const a = toScreen({ x: pp.start.x + nx * half, z: pp.start.z + nz * half });
      const b = toScreen({ x: pp.start.x - nx * half, z: pp.start.z - nz * half });
      ctx.beginPath(); ctx.moveTo(a.x, a.z); ctx.lineTo(b.x, b.z); ctx.stroke();
    }
    // Selected piece.
    if (this.selected >= 0 && lines[this.selected]) {
      path(lines[this.selected]);
      ctx.lineWidth = Math.max(4, width * scale) + 4;
      ctx.strokeStyle = 'rgba(255,59,92,0.55)';
      ctx.stroke();
      const mid = poseOnPiece(layout.placed[this.selected], layout.placed[this.selected].length / 2);
      const m = toScreen(mid);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(this.selected + 1), m.x, m.z + 4);
      ctx.textAlign = 'start';
    }
    if (onlyOverlay) return;

    // Start line and the open end.
    const sA = toScreen({ x: 0, z: -half });
    const sB = toScreen({ x: 0, z: half });
    ctx.beginPath(); ctx.moveTo(sA.x, sA.z); ctx.lineTo(sB.x, sB.z);
    ctx.lineWidth = 3; ctx.strokeStyle = '#4ee36a'; ctx.stroke();
    const end = layout.end;
    const e = toScreen(end);
    // Heading arrow at the end of the chain: where the next piece goes.
    const tip = toScreen({ x: end.x + Math.cos(end.h) * 6, z: end.z + Math.sin(end.h) * 6 });
    ctx.beginPath(); ctx.moveTo(e.x, e.z); ctx.lineTo(tip.x, tip.z);
    ctx.lineWidth = 3; ctx.strokeStyle = '#2ee6ff'; ctx.stroke();
    const ang = Math.atan2(tip.z - e.z, tip.x - e.x);
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.z);
    ctx.lineTo(tip.x - Math.cos(ang - 0.5) * 9, tip.z - Math.sin(ang - 0.5) * 9);
    ctx.lineTo(tip.x - Math.cos(ang + 0.5) * 9, tip.z - Math.sin(ang + 0.5) * 9);
    ctx.closePath(); ctx.fillStyle = '#2ee6ff'; ctx.fill();
    if (this.pieces.length && !gap.closed) {
      const o = toScreen({ x: 0, z: 0 });
      ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.moveTo(e.x, e.z); ctx.lineTo(o.x, o.z);
      ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,176,46,0.9)'; ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffca6b';
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText(`gap ${gap.gap.toFixed(1)} m · ${fmtDeg(gap.headingError)}`, (e.x + o.x) / 2 + 8, (e.z + o.z) / 2 - 6);
    }
  }
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / lenSq));
  return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
}

function fmtDeg(v: number): string {
  return `${Number.isInteger(v) ? v : v.toFixed(1)}°`;
}

export function describe(piece: TrackPiece): string {
  if (piece.kind === 'curve') {
    const deg = Math.abs(piece.angle ?? 0);
    return `${(piece.angle ?? 0) > 0 ? 'Left' : 'Right'} curve R${piece.radius} (${RADIUS_CLASSES[piece.radius ?? 1]} m), ${fmtDeg(deg)}`;
  }
  const len = `${Number.isInteger(piece.length) ? piece.length : piece.length?.toFixed(1)} m`;
  if (piece.laneChange === undefined) return `Straight, ${len}`;
  return `Lane change (${['inward only', 'both ways', 'outward only'][piece.laneChange + 1]}), ${len}`;
}

/** A tiny SVG of a piece for the palette buttons. */
function pieceIcon(piece: TrackPiece): string {
  if (piece.kind === 'straight') {
    const w = 8 + (piece.length ?? 10) * 0.6;
    return `<svg viewBox="0 0 30 16" width="30" height="16"><rect x="${15 - w / 2}" y="5" width="${w}" height="6" rx="1" fill="currentColor"/></svg>`;
  }
  const deg = Math.abs(piece.angle ?? 0);
  const left = (piece.angle ?? 0) > 0;
  // Drawn heading up the icon from a short lead-in stub, turning left
  // (anticlockwise) or right, with an arrowhead where the piece ends.
  const r = 12;
  const a = (deg * Math.PI) / 180;
  const sy = 13;
  const sx = left ? 15 + r * 0.45 : 15 - r * 0.45;
  const cx = left ? sx - r : sx + r;
  const ex = left ? cx + r * Math.cos(a) : cx - r * Math.cos(a);
  const ey = sy - r * Math.sin(a);
  // Direction of travel at the end of the arc.
  const dx = left ? -Math.sin(a) : Math.sin(a);
  const dy = -Math.cos(a);
  const tipX = ex + dx * 3.5;
  const tipY = ey + dy * 3.5;
  const head = `${(tipX).toFixed(1)},${(tipY).toFixed(1)} ${(ex - dy * 3).toFixed(1)},${(ey + dx * 3).toFixed(1)} ${(ex + dy * 3).toFixed(1)},${(ey - dx * 3).toFixed(1)}`;
  return `<svg viewBox="0 0 30 18" width="30" height="18"><path d="M${sx} 18 L${sx} ${sy}" stroke="currentColor" stroke-opacity=".35" stroke-width="3" fill="none"/>`
    + `<path d="M${sx} ${sy} A${r} ${r} 0 0 ${left ? 0 : 1} ${ex.toFixed(1)} ${ey.toFixed(1)}" stroke="currentColor" stroke-width="3" fill="none"/>`
    + `<polygon points="${head}" fill="currentColor"/></svg>`;
}
