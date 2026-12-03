import type { CrossingMode, MapDefinition, Theme, Vec2 } from '../core/types';
import { planBridges } from '../track/Crossings';
import { uid } from '../core/types';
import { validateMap } from '../track/MapFormat';
import { checkTrack, type TrackIssues } from '../track/TrackCheck';
import { TrackModel } from '../track/TrackModel';
import { STARTER_PIT, chainGap, piecesToMap, sanitizePieces, starterPieces } from '../track/Pieces';
import { encodeTrackLink } from '../track/ShareLink';
import { PieceEditor } from './PieceEditor';
import type { TrackPiece } from '../core/types';

type EditorMode = 'freehand' | 'pieces';

const HEAD_HINT: Record<EditorMode, string> = {
  freehand: 'Click empty space to add a point · drag points to move · right-click a point to delete · “Race this track” brings you straight back here afterwards',
  pieces: 'Snap set pieces together from the palette · click a piece to select it, then replace it from the palette or press Del · Ctrl+Z undoes · close the loop to race',
};

/** Touch screens have no right-click, Del key or Ctrl+Z. */
const HEAD_HINT_TOUCH: Record<EditorMode, string> = {
  freehand: 'Tap empty space to add a point · drag points to move · long-press a point to delete · “Race this track” brings you straight back here afterwards',
  pieces: 'Snap set pieces together from the palette · tap a piece to select it, then replace it from the palette or use Delete · Undo reverts · close the loop to race',
};

const isTouchUi = (): boolean => document.documentElement.classList.contains('mobile-ui');

interface EditorCallbacks {
  onSave(map: MapDefinition): void;
  onTest(map: MapDefinition): void;
  onExport(map: MapDefinition): void;
  onClose(): void;
}

/** A small 2D node editor for custom track control points. */
export class MapEditor {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private map: MapDefinition;
  private callbacks: EditorCallbacks;
  private selected = -1;
  private dragging = false;
  private activePointer: number | null = null;
  private observer: ResizeObserver | null = null;
  private zoom = 1;
  private pan: Vec2 = { x: 0, z: 0 };
  private status: HTMLElement;
  private scale = 1;
  private offset: Vec2 = { x: 0, z: 0 };
  /** Generate bridges at crossings automatically (new and editor-made maps). */
  private autoBridges: boolean;
  private bridgeHeight = 5;
  private crossingList: HTMLElement;
  private crossingKey = '';
  private issues: HTMLElement;
  /** Debounce handle for the usability check — it must not run per drag frame. */
  private checkTimer: number | null = null;
  private issueKey = '';
  private mode: EditorMode = 'freehand';
  private pieceEditor: PieceEditor | null = null;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(root: HTMLElement, source: MapDefinition | undefined, callbacks: EditorCallbacks) {
    this.callbacks = callbacks;
    this.map = source
      ? JSON.parse(JSON.stringify(source)) as MapDefinition
      : {
        format: 'slotcar-map', version: 1, id: uid('custom_'),
        name: 'My Custom Track', author: 'You', theme: 'day', width: 7.6, laneCount: 2,
        points: [
          { x: -55, z: 0 }, { x: 0, z: 0 }, { x: 55, z: 0 },
          { x: 80, z: -35 }, { x: 40, z: -75 }, { x: -25, z: -70 }, { x: -75, z: -35 },
        ],
        pit: { start: 0.01, end: 0.15 },
      };
    this.map.id = source?.id ?? uid('custom_');
    const storedPieces = sanitizePieces(this.map.pieces);
    if (storedPieces) this.mode = 'pieces';
    else delete this.map.pieces;

    this.root = document.createElement('div');
    this.root.className = 'editor';
    this.root.innerHTML = `
      <div class="editor-head">
        <div>
          <h2>Track Editor</h2>
          <p class="muted" id="ed-head-hint"></p>
        </div>
        <button class="btn ghost" data-act="close">Close</button>
      </div>
      <div class="editor-body">
        <div class="editor-side">
          <div class="ed-mode" role="tablist">
            <button class="ed-mode-btn" data-mode="freehand" role="tab">Freehand</button>
            <button class="ed-mode-btn" data-mode="pieces" role="tab">Set pieces</button>
          </div>
          <p class="hint ed-mode-hint" id="ed-mode-hint"></p>
          <div id="ed-pieces-slot"></div>
          <label>Name <input id="ed-name" maxlength="60" value="${escapeHtml(this.map.name)}" /></label>
          <label>Author <input id="ed-author" maxlength="40" value="${escapeHtml(this.map.author)}" /></label>
          <label>Theme <select id="ed-theme">
            <option value="day">Daylight</option><option value="dusk">Sunset</option><option value="night">Night</option>
          </select></label>
          <label>Track width <span class="value" id="ed-width-v">${this.map.width.toFixed(1)} m</span>
            <input id="ed-width" type="range" min="4" max="16" step="0.2" value="${this.map.width}" /></label>
          <label>Lanes <select id="ed-lanes"><option value="2">2 lanes</option><option value="3">3 lanes</option><option value="4">4 lanes</option></select></label>
          <label>Pit start <span class="value" id="ed-pit0-v">${Math.round(this.map.pit.start * 100)}%</span>
            <input id="ed-pit0" type="range" min="0" max="80" step="1" value="${Math.round(this.map.pit.start * 100)}" /></label>
          <label>Pit end <span class="value" id="ed-pit1-v">${Math.round(this.map.pit.end * 100)}%</span>
            <input id="ed-pit1" type="range" min="5" max="95" step="1" value="${Math.round(this.map.pit.end * 100)}" /></label>
          <label style="display:flex;gap:8px;align-items:center"><input id="ed-bridge" type="checkbox" style="width:auto;margin:0" /> Auto bridges where the track crosses itself</label>
          <label>Level height <span class="value" id="ed-bridge-h-v">5 m</span>
            <input id="ed-bridge-h" type="range" min="3" max="10" step="0.5" value="5" /></label>
          <p class="hint">Where several passes overlap, the levels stack automatically: a triple crossing becomes 5 m over 10 m over the table.</p>
          <div class="crossing-list" id="ed-crossings"></div>
          <label>Banked corners <span class="value" id="ed-bank-v">Flat</span>
            <input id="ed-bank" type="range" min="0" max="30" step="1" value="0" /></label>
          <p class="hint">How far the tightest corners lean in; gentler corners lean less and straights stay flat. Banking adds grip, so cars carry more speed.</p>
          <label class="freehand-only">Lane-change points <span class="value" id="ed-lc-v">6</span>
            <input id="ed-lc" type="range" min="0" max="12" step="1" value="6" /></label>
          <p class="hint"><span class="freehand-only">Lane-change points alternate between two-way and one-way. </span><span class="pieces-only">Lane changes come from the lane-change pieces. </span>The pit lane runs along the outside of the track between the pit start and end points of the lap. Wherever the track crosses itself, choose a bridge (one pass is lifted over the other) or a flat crossing.</p>
          <div class="editor-issues" id="ed-issues"></div>
          <div class="editor-actions">
            <button class="btn primary" data-act="save">Save to library</button>
            <button class="btn" data-act="test">Race this track</button>
            <button class="btn" data-act="export">Export JSON</button>
            <button class="btn danger" data-act="clear" id="ed-clear">Clear points</button>
            <button class="btn ed-share-btn" data-act="share">Copy share link</button>
          </div>
          <div class="ed-share" id="ed-share" hidden>
            <span class="hint">Copy this link and send it — opening it loads the track:</span>
            <input id="ed-share-url" readonly />
          </div>
          <div class="editor-status" id="ed-status"></div>
        </div>
        <canvas id="ed-canvas"></canvas>
      </div>`;
    root.appendChild(this.root);

    this.canvas = this.root.querySelector('#ed-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.status = this.root.querySelector('#ed-status') as HTMLElement;
    this.crossingList = this.root.querySelector('#ed-crossings') as HTMLElement;
    this.issues = this.root.querySelector('#ed-issues') as HTMLElement;
    // Older maps with a hand-made elevation profile keep it until the author
    // opts into automatic bridges.
    this.autoBridges = this.map.crossings !== undefined || !(this.map.elevations?.length);
    (this.root.querySelector('#ed-theme') as HTMLSelectElement).value = this.map.theme;
    (this.root.querySelector('#ed-lanes') as HTMLSelectElement).value = String(this.map.laneCount);
    const bridge = this.root.querySelector('#ed-bridge') as HTMLInputElement;
    const bridgeH = this.root.querySelector('#ed-bridge-h') as HTMLInputElement;
    const lc = this.root.querySelector('#ed-lc') as HTMLInputElement;
    bridge.checked = this.autoBridges;
    const heights = (this.map.elevations ?? []).map((e) => e.height);
    this.bridgeHeight = Math.max(3, Math.min(10, Math.max(5, ...heights.filter((h) => h > 0.6))));
    if (!heights.some((h) => h > 0.6)) this.bridgeHeight = 5;
    bridgeH.value = String(this.bridgeHeight);
    (this.root.querySelector('#ed-bridge-h-v') as HTMLElement).textContent = `${bridgeH.value} m`;
    lc.value = String(this.map.laneChanges?.length ?? 6);
    (this.root.querySelector('#ed-lc-v') as HTMLElement).textContent = lc.value;
    const bank = this.root.querySelector('#ed-bank') as HTMLInputElement;
    bank.value = String(Math.round(this.map.banking ?? 0));
    this.showBanking();
    if (storedPieces) this.startPieces(storedPieces);
    this.applyMode();

    this.bindInputs();
    this.bindCanvas();
    this.draw();
    this.observer = new ResizeObserver(() => this.draw());
    this.observer.observe(this.canvas);
    this.keyHandler = (e) => this.onKey(e);
    window.addEventListener('keydown', this.keyHandler);
  }

  // --- modes ---------------------------------------------------------------

  private startPieces(pieces: TrackPiece[]): void {
    this.pieceEditor?.panel.remove();
    this.pieceEditor = new PieceEditor(pieces, {
      onChange: () => { this.syncPieces(); this.draw(); },
      setStatus: (text, error) => this.setStatus(text, error),
    });
    const slot = this.root.querySelector('#ed-pieces-slot') as HTMLElement;
    slot.replaceChildren(this.pieceEditor.panel);
    this.syncPieces();
  }

  /** Rebuild the map from the piece chain whenever it is closed. */
  private syncPieces(): void {
    if (!this.pieceEditor) return;
    const pieces = this.pieceEditor.pieces;
    this.map.pieces = pieces.map((p) => ({ ...p }));
    if (!chainGap(pieces).closed) return;
    try {
      this.map = piecesToMap(this.map, pieces);
    } catch (err) {
      this.setStatus((err as Error).message, true);
    }
    this.syncLaneSlider();
  }

  private syncPitSliders(): void {
    const pit0 = this.root.querySelector('#ed-pit0') as HTMLInputElement;
    const pit1 = this.root.querySelector('#ed-pit1') as HTMLInputElement;
    pit0.value = String(Math.round(this.map.pit.start * 100));
    pit1.value = String(Math.round(this.map.pit.end * 100));
    (this.root.querySelector('#ed-pit0-v') as HTMLElement).textContent = `${pit0.value}%`;
    (this.root.querySelector('#ed-pit1-v') as HTMLElement).textContent = `${pit1.value}%`;
  }

  private syncLaneSlider(): void {
    const lc = this.root.querySelector('#ed-lc') as HTMLInputElement;
    lc.value = String(this.map.laneChanges?.length ?? 0);
    (this.root.querySelector('#ed-lc-v') as HTMLElement).textContent = lc.value;
  }

  private pieceChainOpen(): boolean {
    return this.mode === 'pieces' && (!this.pieceEditor || !this.pieceEditor.gap().closed);
  }

  private setMode(next: EditorMode): void {
    if (next === this.mode) return;
    if (next === 'freehand') {
      if (this.pieceChainOpen()) {
        this.setStatus('Close the loop first — only a closed piece track can become freehand points', true);
        return;
      }
      // One-way: the pieces become plain control points.
      delete this.map.pieces;
      this.pieceEditor?.panel.remove();
      this.pieceEditor = null;
      this.mode = 'freehand';
      this.setStatus('Converted the pieces to freehand control points', false);
    } else {
      const drawn = this.map.points.length >= 4;
      if (drawn && !window.confirm('Set pieces mode starts a new layout from a starter oval and replaces the freehand drawing. Continue?')) {
        return;
      }
      this.mode = 'pieces';
      this.selected = -1;
      this.map.pit = { ...STARTER_PIT };
      this.syncPitSliders();
      this.startPieces(starterPieces());
      this.setStatus('Started from a starter oval — add, replace or delete pieces', false);
    }
    this.crossingKey = '';
    this.applyMode();
    this.draw();
  }

  /** Show the controls of the current mode. */
  private applyMode(): void {
    const pieces = this.mode === 'pieces';
    this.root.classList.toggle('mode-pieces', pieces);
    this.root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
      const on = b.dataset.mode === this.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    (this.root.querySelector('#ed-head-hint') as HTMLElement).textContent = (isTouchUi() ? HEAD_HINT_TOUCH : HEAD_HINT)[this.mode];
    (this.root.querySelector('#ed-mode-hint') as HTMLElement).textContent = pieces
      ? 'Switching to Freehand turns the pieces into control points — that is one way, the piece list is not kept.'
      : 'Set pieces starts a new layout from real slot-car set pieces.';
    (this.root.querySelector('#ed-clear') as HTMLElement).textContent = pieces ? 'Clear pieces' : 'Clear points';
    this.canvas.style.cursor = pieces ? 'pointer' : '';
  }

  private onKey(e: KeyboardEvent): void {
    if (this.mode !== 'pieces' || !this.pieceEditor) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      this.pieceEditor.undo();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.pieceEditor.selected >= 0) { e.preventDefault(); this.pieceEditor.deleteSelected(); }
    } else if (e.key === 'Escape' && this.pieceEditor.selected >= 0) {
      e.preventDefault();
      e.stopPropagation();
      this.pieceEditor.select(-1);
      this.draw();
    }
  }

  private showBanking(): void {
    const v = Number((this.root.querySelector('#ed-bank') as HTMLInputElement).value);
    (this.root.querySelector('#ed-bank-v') as HTMLElement).textContent = v > 0 ? `${v}°` : 'Flat';
  }

  private bindInputs(): void {
    const name = this.root.querySelector('#ed-name') as HTMLInputElement;
    const author = this.root.querySelector('#ed-author') as HTMLInputElement;
    const theme = this.root.querySelector('#ed-theme') as HTMLSelectElement;
    const width = this.root.querySelector('#ed-width') as HTMLInputElement;
    const lanes = this.root.querySelector('#ed-lanes') as HTMLSelectElement;
    const pit0 = this.root.querySelector('#ed-pit0') as HTMLInputElement;
    const pit1 = this.root.querySelector('#ed-pit1') as HTMLInputElement;

    name.oninput = () => { this.map.name = name.value || 'Untitled'; };
    author.oninput = () => { this.map.author = author.value; };
    theme.onchange = () => { this.map.theme = theme.value as Theme; this.draw(); };
    width.oninput = () => {
      this.map.width = Number(width.value);
      (this.root.querySelector('#ed-width-v') as HTMLElement).textContent = `${this.map.width.toFixed(1)} m`;
      this.draw();
    };
    lanes.onchange = () => { this.map.laneCount = Number(lanes.value); this.draw(); };
    pit0.oninput = () => {
      this.map.pit.start = Number(pit0.value) / 100;
      (this.root.querySelector('#ed-pit0-v') as HTMLElement).textContent = `${pit0.value}%`;
      this.draw();
    };
    pit1.oninput = () => {
      this.map.pit.end = Number(pit1.value) / 100;
      (this.root.querySelector('#ed-pit1-v') as HTMLElement).textContent = `${pit1.value}%`;
      this.draw();
    };

    const bridge = this.root.querySelector('#ed-bridge') as HTMLInputElement;
    const bridgeH = this.root.querySelector('#ed-bridge-h') as HTMLInputElement;
    const lc = this.root.querySelector('#ed-lc') as HTMLInputElement;
    const updateElevation = () => {
      this.autoBridges = bridge.checked;
      this.bridgeHeight = Number(bridgeH.value);
      if (!this.autoBridges) delete this.map.crossings;
      this.crossingKey = '';
      this.draw();
    };
    bridge.onchange = updateElevation;
    bridgeH.oninput = () => {
      (this.root.querySelector('#ed-bridge-h-v') as HTMLElement).textContent = `${bridgeH.value} m`;
      updateElevation();
    };
    const bank = this.root.querySelector('#ed-bank') as HTMLInputElement;
    bank.oninput = () => {
      const v = Math.max(0, Math.min(30, Number(bank.value)));
      if (v > 0) this.map.banking = v; else delete this.map.banking;
      this.showBanking();
    };
    this.root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
      b.onclick = () => this.setMode(b.dataset.mode as EditorMode);
    });
    lc.oninput = () => {
      const n = Number(lc.value);
      (this.root.querySelector('#ed-lc-v') as HTMLElement).textContent = lc.value;
      const dirs: (-1 | 0 | 1)[] = [0, 1, 0, -1];
      this.map.laneChanges = Array.from({ length: n }, (_, i) => ({
        at: Math.min(0.97, (i + 0.5) / Math.max(1, n)),
        dir: dirs[i % dirs.length],
      }));
      this.draw();
    };

    this.root.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((btn) => {
      btn.onclick = () => {
        switch (btn.dataset.act) {
          case 'close': this.callbacks.onClose(); break;
          case 'clear':
            if (this.pieceEditor) this.pieceEditor.clear();
            else { this.map.points = []; this.selected = -1; this.draw(); }
            break;
          case 'share': void this.share(); break;
          case 'save': this.submit('save'); break;
          case 'test': this.submit('test'); break;
          case 'export': this.submit('export'); break;
        }
      };
    });
  }

  /** Validate and check the map; null (with the reason shown) if it is not usable yet. */
  private prepare(): MapDefinition | null {
    if (this.pieceChainOpen()) {
      const g = this.pieceEditor?.gap();
      this.setStatus(g && this.pieceEditor?.pieces.length
        ? `The piece track is not closed yet (gap ${g.gap.toFixed(1)} m) — try “Close loop”`
        : 'Lay down some pieces first', true);
      return null;
    }
    const result = validateMap(this.map);
    if (!result.ok || !result.map) {
      this.setStatus(result.errors.join(' · '), true);
      return null;
    }
    this.map = result.map;
    // A track may only be saved, exported or raced once it is actually
    // usable: no overlapping sections, no impossible corners, drivable lanes.
    const issues = this.runCheck(true);
    if (issues.errors.length) {
      this.setStatus(`Not raceable — ${issues.errors[0]}${issues.errors.length > 1
        ? ` (and ${issues.errors.length - 1} more)` : ''}`, true);
      return null;
    }
    const warn = issues.warnings.length
      ? ` — ${issues.warnings.length} warning${issues.warnings.length === 1 ? '' : 's'}, see the list` : '';
    this.setStatus(`Track looks good!${warn}`, false);
    return this.map;
  }

  private submit(mode: 'save' | 'test' | 'export'): void {
    if (!this.prepare()) return;
    if (mode === 'save') this.callbacks.onSave(this.map);
    else if (mode === 'test') this.callbacks.onTest(this.map);
    else this.callbacks.onExport(this.map);
  }

  /** Copy a `#track=` link to the clipboard; show it in a field if that fails. */
  private async share(): Promise<void> {
    const map = this.prepare();
    if (!map) return;
    const box = this.root.querySelector('#ed-share') as HTMLElement;
    const field = this.root.querySelector('#ed-share-url') as HTMLInputElement;
    let link: string;
    try {
      link = await encodeTrackLink(map);
    } catch (err) {
      this.setStatus(`Could not build the link: ${(err as Error).message}`, true);
      return;
    }
    field.value = link;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(link);
      box.hidden = true;
      this.setStatus(`Share link copied to the clipboard (${link.length} characters)`, false);
    } catch {
      box.hidden = false;
      field.focus();
      field.select();
      this.setStatus('Could not reach the clipboard — copy the link below', false);
    }
  }

  private setStatus(text: string, error: boolean): void {
    this.status.textContent = text;
    this.status.className = `editor-status ${error ? 'error' : 'ok'}`;
  }

  /**
   * Run the usability check and paint the issue list. The editor redraws on
   * every drag frame, so `scheduleCheck` debounces it: the list refreshes a
   * moment after the last edit instead of stalling the pointer.
   */
  private scheduleCheck(): void {
    if (this.checkTimer !== null) return;
    this.checkTimer = window.setTimeout(() => {
      this.checkTimer = null;
      this.runCheck();
    }, 350);
  }

  private runCheck(force = false): TrackIssues {
    let issues: TrackIssues;
    if (this.pieceChainOpen()) {
      const g = this.pieceEditor?.gap();
      issues = {
        errors: [!g || !this.pieceEditor?.pieces.length
          ? 'Lay down some pieces to start a track'
          : `The track is not closed: the end is ${g.gap.toFixed(1)} m from the start`
            + `${Math.abs(g.headingError) > 1 ? ` and points ${Math.round(Math.abs(g.headingError))}° off` : ''}`],
        warnings: [],
      };
    } else {
      issues = checkTrack(this.map);
    }
    const key = JSON.stringify(issues);
    if (!force && key === this.issueKey) return issues;
    this.issueKey = key;
    if (!issues.errors.length && !issues.warnings.length) {
      this.issues.innerHTML = '<div class="issue ok">✓ No problems found — this track is good to race</div>';
    } else {
      this.issues.innerHTML = [
        ...issues.errors.map((e) => `<div class="issue error">✕ ${escapeHtml(e)}</div>`),
        ...issues.warnings.map((w) => `<div class="issue warn">⚠ ${escapeHtml(w)}</div>`),
      ].join('');
    }
    return issues;
  }

  private updateTransform(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pts = this.map.points;
    let minX = -80, maxX = 80, minZ = -80, maxZ = 80;
    const pieceBounds = this.pieceEditor?.bounds();
    if (pieceBounds) {
      ({ minX, maxX, minZ, maxZ } = pieceBounds);
    } else if (this.mode === 'pieces') {
      minX = -40; maxX = 80; minZ = -60; maxZ = 60;
    } else if (pts.length) {
      minX = Math.min(...pts.map((p) => p.x));
      maxX = Math.max(...pts.map((p) => p.x));
      minZ = Math.min(...pts.map((p) => p.z));
      maxZ = Math.max(...pts.map((p) => p.z));
    }
    const spanX = Math.max(40, maxX - minX + 30);
    const spanZ = Math.max(40, maxZ - minZ + 30);
    this.scale = Math.min(w / spanX, h / spanZ) * this.zoom;
    this.offset = {
      x: w / 2 - ((minX + maxX) / 2 + this.pan.x) * this.scale,
      z: h / 2 - ((minZ + maxZ) / 2 + this.pan.z) * this.scale,
    };
  }

  private toScreen(p: Vec2): Vec2 {
    return { x: p.x * this.scale + this.offset.x, z: p.z * this.scale + this.offset.z };
  }

  private toWorld(x: number, z: number): Vec2 {
    return { x: (x - this.offset.x) / this.scale, z: (z - this.offset.z) / this.scale };
  }

  private longPress: { start: Vec2; timer: number } | null = null;
  private lastTouchDelete = -Infinity;

  private cancelLongPress(): void {
    if (!this.longPress) return;
    window.clearTimeout(this.longPress.timer);
    this.longPress = null;
  }

  private deletePoint(index: number): void {
    this.map.points.splice(index, 1);
    this.selected = -1;
    this.draw();
  }

  private bindCanvas(): void {
    const local = (e: PointerEvent | MouseEvent): Vec2 => {
      const rect = this.canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, z: e.clientY - rect.top };
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.activePointer !== null) return;
      const p = local(e);
      if (this.pieceEditor) {
        const hit = this.pieceEditor.hitTest(this.toWorld(p.x, p.z), Math.max(this.map.width / 2 + 1, 10 / this.scale));
        this.pieceEditor.select(hit === this.pieceEditor.selected ? -1 : hit);
        this.draw();
        return;
      }
      let nearest = -1;
      // A fingertip needs a bigger target than a mouse pointer.
      let best = e.pointerType === 'touch' ? 26 : 16;
      this.map.points.forEach((point, i) => {
        const s = this.toScreen(point);
        const d = Math.hypot(s.x - p.x, s.z - p.z);
        if (d < best) { best = d; nearest = i; }
      });
      if (nearest >= 0) {
        this.selected = nearest;
        this.dragging = true;
        this.activePointer = e.pointerId;
        try { this.canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
        // Touch has no right-click: holding a point still deletes it.
        if (e.pointerType === 'touch') {
          const index = nearest;
          const start = p;
          this.longPress = {
            start,
            timer: window.setTimeout(() => {
              this.longPress = null;
              if (this.activePointer !== e.pointerId || this.selected !== index) return;
              this.dragging = false;
              this.activePointer = null;
              this.lastTouchDelete = performance.now();
              this.deletePoint(index);
            }, 550),
          };
        }
      } else {
        const wPos = this.toWorld(p.x, p.z);
        if (this.map.points.length >= 2) {
          let bestSeg = this.map.points.length;
          let bestSegDist = Infinity;
          const n = this.map.points.length;
          for (let i = 0; i < n; i++) {
            const a = this.map.points[i];
            const b = this.map.points[(i + 1) % n];
            const dx = b.x - a.x, dz = b.z - a.z;
            const lenSq = dx * dx + dz * dz || 1e-9;
            const t = Math.max(0, Math.min(1, ((wPos.x - a.x) * dx + (wPos.z - a.z) * dz) / lenSq));
            const dist = Math.hypot(wPos.x - (a.x + dx * t), wPos.z - (a.z + dz * t));
            if (dist < bestSegDist) { bestSegDist = dist; bestSeg = i + 1; }
          }
          this.map.points.splice(bestSeg, 0, wPos);
          this.selected = bestSeg;
        } else {
          this.map.points.push(wPos);
          this.selected = this.map.points.length - 1;
        }
      }
      this.draw();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging || this.selected < 0 || e.pointerId !== this.activePointer) return;
      const p = local(e);
      // A real drag cancels a pending long-press delete.
      if (this.longPress && Math.hypot(p.x - this.longPress.start.x, p.z - this.longPress.start.z) > 8) this.cancelLongPress();
      if (this.longPress) return;
      this.map.points[this.selected] = this.toWorld(p.x, p.z);
      this.draw();
    });

    const end = (e: PointerEvent) => {
      if (e.pointerId !== this.activePointer) return;
      this.cancelLongPress();
      this.dragging = false;
      this.activePointer = null;
    };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
    this.canvas.addEventListener('lostpointercapture', end);

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.pieceEditor) return;
      // Android also fires contextmenu on a long-press: the touch handler
      // already deleted that point, so do not take a neighbour with it.
      if (performance.now() - this.lastTouchDelete < 1000) return;
      const p = local(e);
      const idx = this.map.points.findIndex((point) => {
        const s = this.toScreen(point);
        return Math.hypot(s.x - p.x, s.z - p.z) < 16;
      });
      if (idx >= 0) this.deletePoint(idx);
    });

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = Math.max(0.5, Math.min(3, this.zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
      this.draw();
    }, { passive: false });
  }

  private draw(): void {
    this.updateTransform();
    const ctx = this.ctx;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0c1018';
    ctx.fillRect(0, 0, w, h);

    // 10-metre grid.
    ctx.strokeStyle = 'rgba(120,150,190,0.10)';
    ctx.lineWidth = 1;
    const topLeft = this.toWorld(0, 0);
    const bottomRight = this.toWorld(w, h);
    for (let x = Math.floor(topLeft.x / 10) * 10; x < bottomRight.x; x += 10) {
      const s = this.toScreen({ x, z: 0 });
      ctx.beginPath(); ctx.moveTo(s.x, 0); ctx.lineTo(s.x, h); ctx.stroke();
    }
    for (let z = Math.floor(topLeft.z / 10) * 10; z < bottomRight.z; z += 10) {
      const s = this.toScreen({ x: 0, z });
      ctx.beginPath(); ctx.moveTo(0, s.z); ctx.lineTo(w, s.z); ctx.stroke();
    }

    const pts = this.map.points;
    const pieceMode = !!this.pieceEditor;
    const pieceOpen = this.pieceChainOpen();
    let model: TrackModel | null = null;
    if (pts.length >= 4 && !pieceOpen) {
      try {
        model = new TrackModel(this.map);
        model = this.applyBridges(model);
      } catch {
        model = null;
      }
    }
    if (!model) this.renderCrossingList([], [], []);

    if (model) {
      // Draw pit lane zone along the outside edge
      const pitLen = model.forwardDistance(model.pitEntryS, model.pitExitS);
      if (pitLen > 1) {
        ctx.beginPath();
        const steps = Math.max(8, Math.ceil(pitLen / 2));
        for (let i = 0; i <= steps; i++) {
          const s = model.wrapS(model.pitEntryS + (i / steps) * pitLen);
          const p = this.toScreen(model.pointAt(s, model.pitOffset));
          if (i === 0) ctx.moveTo(p.x, p.z); else ctx.lineTo(p.x, p.z);
        }
        ctx.lineWidth = Math.max(3, 2.4 * this.scale);
        ctx.strokeStyle = 'rgba(255,210,59,0.35)';
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // Draw main road spline (matches exact Centripetal Catmull-Rom)
      ctx.beginPath();
      for (let i = 0; i < model.samples.length; i++) {
        const s = this.toScreen(model.samples[i].pos);
        if (i === 0) ctx.moveTo(s.x, s.z); else ctx.lineTo(s.x, s.z);
      }
      ctx.closePath();
      ctx.lineWidth = Math.max(4, this.map.width * this.scale);
      ctx.strokeStyle = 'rgba(65,80,108,0.9)';
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Highlight elevated bridge segments
      if (this.map.elevations && this.map.elevations.some((e) => e.height > 0.6)) {
        ctx.beginPath();
        let drawing = false;
        for (let i = 0; i <= model.samples.length; i++) {
          const sample = model.samples[i % model.samples.length];
          const s = this.toScreen(sample.pos);
          if (sample.y > 0.6) {
            if (!drawing) { ctx.moveTo(s.x, s.z); drawing = true; }
            else ctx.lineTo(s.x, s.z);
          } else {
            drawing = false;
          }
        }
        ctx.lineWidth = Math.max(5, (this.map.width + 1.2) * this.scale);
        ctx.strokeStyle = 'rgba(123,107,255,0.45)';
        ctx.stroke();
      }

      // Draw individual slot lanes
      for (let lane = 0; lane < this.map.laneCount; lane++) {
        const lat = model.laneOffset(lane);
        ctx.beginPath();
        for (let i = 0; i < model.samples.length; i += 2) {
          const sample = model.samples[i];
          const p = this.toScreen({
            x: sample.pos.x + sample.normal.x * lat,
            z: sample.pos.z + sample.normal.z * lat,
          });
          if (i === 0) ctx.moveTo(p.x, p.z); else ctx.lineTo(p.x, p.z);
        }
        ctx.closePath();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = 'rgba(215,230,255,0.75)';
        ctx.stroke();
      }

      // Draw start/finish line at s = 0
      const sfA = this.toScreen(model.pointAt(0, -this.map.width / 2 - 0.8));
      const sfB = this.toScreen(model.pointAt(0, this.map.width / 2 + 0.8));
      ctx.beginPath();
      ctx.moveTo(sfA.x, sfA.z);
      ctx.lineTo(sfB.x, sfB.z);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#4ee36a';
      ctx.stroke();

      // Crossings: bridges in violet, flat crossings in amber.
      model.crossings.forEach((c, i) => {
        const p = this.toScreen(c.pos);
        const mode = this.map.crossings?.[i] ?? 'bridge';
        const bridged = Math.abs(model!.heightAtS(c.sA) - model!.heightAtS(c.sB)) > 0.6;
        ctx.beginPath();
        ctx.arc(p.x, p.z, 9, 0, Math.PI * 2);
        ctx.fillStyle = bridged ? 'rgba(123,107,255,0.9)' : mode === 'flat' ? 'rgba(255,176,46,0.9)' : 'rgba(255,59,92,0.9)';
        ctx.fill();
        ctx.fillStyle = '#0b0e15';
        ctx.font = 'bold 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), p.x, p.z + 0.5);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
      });

      // Draw lane-change markers
      for (const zone of model.laneChangeZones) {
        const p = this.toScreen(model.pointAt(zone.s, 0));
        ctx.beginPath();
        ctx.arc(p.x, p.z, 4, 0, Math.PI * 2);
        ctx.fillStyle = zone.dir === 0 ? '#2ee6ff' : '#ffb02e';
        ctx.fill();
      }
    } else if (pts.length >= 2 && !pieceMode) {
      ctx.beginPath();
      pts.forEach((p, i) => {
        const s = this.toScreen(p);
        if (i === 0) ctx.moveTo(s.x, s.z); else ctx.lineTo(s.x, s.z);
      });
      ctx.lineWidth = Math.max(4, this.map.width * this.scale);
      ctx.strokeStyle = 'rgba(80,95,125,0.85)';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(190,215,255,0.9)';
      ctx.stroke();
    }

    if (this.pieceEditor) {
      this.pieceEditor.draw(ctx, (p) => this.toScreen(p), this.scale, this.map.width, !!model);
    } else {
      pts.forEach((p, i) => {
        const s = this.toScreen(p);
        ctx.beginPath();
        ctx.arc(s.x, s.z, i === this.selected ? 8 : 6, 0, Math.PI * 2);
        ctx.fillStyle = i === this.selected ? '#ff3b5c' : '#2ee6ff';
        ctx.fill();
        ctx.strokeStyle = '#0b0e15';
        ctx.lineWidth = 2;
        ctx.stroke();
      });
    }

    ctx.fillStyle = '#7f8ba3';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText(this.pieceEditor
      ? `${this.pieceEditor.pieces.length} pieces${model ? ` · ${Math.round(model.length)} m lap` : ' · open chain'}`
      : `${pts.length} control points`, 12, 20);

    // Debounced so dragging a point around does not rebuild the check
    // every frame.
    this.scheduleCheck();
  }

  /** Regenerate the elevation profile from the crossing choices. */
  private applyBridges(model: TrackModel): TrackModel {
    if (!this.autoBridges) {
      this.renderCrossingList(model.crossings.map(() => 'bridge'), [], []);
      return model;
    }
    const modes: CrossingMode[] = model.crossings.map((_, i) => this.map.crossings?.[i] ?? 'bridge');
    const plan = planBridges(model, modes, this.bridgeHeight);
    this.map.crossings = modes;
    this.map.elevations = plan.elevations;
    const next = new TrackModel(this.map);
    // How high each bridged pass ends up — with stacked levels this shows
    // 5 m, 10 m, 15 m … so the author can see the multi-level plan.
    const heights: (number | null)[] = next.crossings.map((c) => {
      const rise = Math.abs(next.heightAtS(c.sA) - next.heightAtS(c.sB));
      return rise > 0.6 ? Math.max(next.heightAtS(c.sA), next.heightAtS(c.sB)) : null;
    });
    this.renderCrossingList(modes, plan.conflicts, heights);
    return next;
  }

  private renderCrossingList(
    modes: CrossingMode[],
    conflicts: number[],
    heights: (number | null)[],
    auto = this.autoBridges,
  ): void {
    const key = `${auto}|${modes.join(',')}|${conflicts.join(',')}|${heights.join(',')}`;
    if (key === this.crossingKey) return;
    this.crossingKey = key;
    if (!modes.length) {
      this.crossingList.innerHTML = '';
      return;
    }
    if (!auto) {
      this.crossingList.innerHTML = `<p class="hint">${modes.length} crossing(s) — automatic bridges are off, the saved elevation profile is kept.</p>`;
      return;
    }
    this.crossingList.innerHTML = modes.map((mode, i) => {
      const note = mode !== 'bridge' || heights[i] == null ? ''
        : conflicts.includes(i)
          ? '<span class="hint">No room for a ramp — stays flat</span>'
          : `<span class="crossing-level">${Math.round(heights[i]!)} m${Math.round(heights[i]!) > this.bridgeHeight + 0.5 ? ' — stacked level' : ''}</span>`;
      return `
      <label class="crossing-row">Crossing ${i + 1}
        <select data-crossing="${i}">
          <option value="bridge" ${mode === 'bridge' ? 'selected' : ''}>Bridge</option>
          <option value="flat" ${mode === 'flat' ? 'selected' : ''}>Flat crossing</option>
        </select>
        ${note}
      </label>`;
    }).join('');
    this.crossingList.querySelectorAll<HTMLSelectElement>('[data-crossing]').forEach((select) => {
      select.onchange = () => {
        const idx = Number(select.dataset.crossing);
        const next = [...(this.map.crossings ?? [])];
        next[idx] = select.value as CrossingMode;
        this.map.crossings = next;
        this.draw();
      };
    });
  }

  destroy(): void {
    this.cancelLongPress();
    if (this.checkTimer !== null) window.clearTimeout(this.checkTimer);
    this.checkTimer = null;
    if (this.keyHandler) window.removeEventListener('keydown', this.keyHandler);
    this.keyHandler = null;
    this.observer?.disconnect();
    this.observer = null;
    this.root.remove();
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
