import type { MapDefinition, Theme, Vec2 } from '../core/types';
import { uid } from '../core/types';
import { validateMap } from '../track/MapFormat';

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
  private zoom = 1;
  private pan: Vec2 = { x: 0, z: 0 };
  private status: HTMLElement;
  private scale = 1;
  private offset: Vec2 = { x: 0, z: 0 };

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

    this.root = document.createElement('div');
    this.root.className = 'editor';
    this.root.innerHTML = `
      <div class="editor-head">
        <div>
          <h2>Track Editor</h2>
          <p class="muted">Click empty space to add a point · drag points to move · right-click a point to delete</p>
        </div>
        <button class="btn ghost" data-act="close">Close</button>
      </div>
      <div class="editor-body">
        <div class="editor-side">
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
          <label style="display:flex;gap:8px;align-items:center"><input id="ed-bridge" type="checkbox" style="width:auto;margin:0" /> Elevated bridge section</label>
          <label>Bridge height <span class="value" id="ed-bridge-h-v">5 m</span>
            <input id="ed-bridge-h" type="range" min="2" max="10" step="0.5" value="5" /></label>
          <label>Lane-change points <span class="value" id="ed-lc-v">6</span>
            <input id="ed-lc" type="range" min="0" max="12" step="1" value="6" /></label>
          <p class="hint">The pit lane runs along the outside of the track between these two points of the lap. Lane-change points alternate between two-way and one-way.</p>
          <div class="editor-actions">
            <button class="btn primary" data-act="save">Save to library</button>
            <button class="btn" data-act="test">Race this track</button>
            <button class="btn" data-act="export">Export JSON</button>
            <button class="btn danger" data-act="clear">Clear points</button>
          </div>
          <div class="editor-status" id="ed-status"></div>
        </div>
        <canvas id="ed-canvas"></canvas>
      </div>`;
    root.appendChild(this.root);

    this.canvas = this.root.querySelector('#ed-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.status = this.root.querySelector('#ed-status') as HTMLElement;
    (this.root.querySelector('#ed-theme') as HTMLSelectElement).value = this.map.theme;
    (this.root.querySelector('#ed-lanes') as HTMLSelectElement).value = String(this.map.laneCount);
    const bridge = this.root.querySelector('#ed-bridge') as HTMLInputElement;
    const bridgeH = this.root.querySelector('#ed-bridge-h') as HTMLInputElement;
    const lc = this.root.querySelector('#ed-lc') as HTMLInputElement;
    bridge.checked = (this.map.elevations?.length ?? 0) > 0;
    const heights = (this.map.elevations ?? []).map((e) => e.height);
    bridgeH.value = String(Math.max(2, ...heights));
    (this.root.querySelector('#ed-bridge-h-v') as HTMLElement).textContent = `${bridgeH.value} m`;
    lc.value = String(this.map.laneChanges?.length ?? 6);
    (this.root.querySelector('#ed-lc-v') as HTMLElement).textContent = lc.value;

    this.bindInputs();
    this.bindCanvas();
    this.draw();
    const observer = new ResizeObserver(() => this.draw());
    observer.observe(this.canvas);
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
    theme.onchange = () => { this.map.theme = theme.value as Theme; };
    width.oninput = () => {
      this.map.width = Number(width.value);
      (this.root.querySelector('#ed-width-v') as HTMLElement).textContent = `${this.map.width.toFixed(1)} m`;
    };
    lanes.onchange = () => { this.map.laneCount = Number(lanes.value); };
    pit0.oninput = () => {
      this.map.pit.start = Number(pit0.value) / 100;
      (this.root.querySelector('#ed-pit0-v') as HTMLElement).textContent = `${pit0.value}%`;
    };
    pit1.oninput = () => {
      this.map.pit.end = Number(pit1.value) / 100;
      (this.root.querySelector('#ed-pit1-v') as HTMLElement).textContent = `${pit1.value}%`;
    };

    const bridge = this.root.querySelector('#ed-bridge') as HTMLInputElement;
    const bridgeH = this.root.querySelector('#ed-bridge-h') as HTMLInputElement;
    const lc = this.root.querySelector('#ed-lc') as HTMLInputElement;
    const updateElevation = () => {
      if (!bridge.checked) {
        this.map.elevations = [];
      } else {
        const h = Number(bridgeH.value);
        this.map.elevations = [
          { at: 0, height: 0 }, { at: 0.30, height: 0 }, { at: 0.38, height: h },
          { at: 0.50, height: h }, { at: 0.58, height: 0 },
        ];
      }
    };
    bridge.onchange = updateElevation;
    bridgeH.oninput = () => {
      (this.root.querySelector('#ed-bridge-h-v') as HTMLElement).textContent = `${bridgeH.value} m`;
      updateElevation();
    };
    lc.oninput = () => {
      const n = Number(lc.value);
      (this.root.querySelector('#ed-lc-v') as HTMLElement).textContent = lc.value;
      const dirs: (-1 | 0 | 1)[] = [0, 1, 0, -1];
      this.map.laneChanges = Array.from({ length: n }, (_, i) => ({
        at: Math.min(0.97, (i + 0.5) / Math.max(1, n)),
        dir: dirs[i % dirs.length],
      }));
    };

    this.root.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((btn) => {
      btn.onclick = () => {
        switch (btn.dataset.act) {
          case 'close': this.callbacks.onClose(); break;
          case 'clear': this.map.points = []; this.selected = -1; this.draw(); break;
          case 'save': this.submit('save'); break;
          case 'test': this.submit('test'); break;
          case 'export': this.submit('export'); break;
        }
      };
    });
  }

  private submit(mode: 'save' | 'test' | 'export'): void {
    const result = validateMap(this.map);
    if (!result.ok || !result.map) {
      this.setStatus(result.errors.join(' · '), true);
      return;
    }
    this.map = result.map;
    this.setStatus('Track looks good!', false);
    if (mode === 'save') this.callbacks.onSave(this.map);
    else if (mode === 'test') this.callbacks.onTest(this.map);
    else this.callbacks.onExport(this.map);
  }

  private setStatus(text: string, error: boolean): void {
    this.status.textContent = text;
    this.status.className = `editor-status ${error ? 'error' : 'ok'}`;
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
    if (pts.length) {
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

  private bindCanvas(): void {
    const local = (e: PointerEvent | MouseEvent): Vec2 => {
      const rect = this.canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, z: e.clientY - rect.top };
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const p = local(e);
      let nearest = -1;
      let best = 16;
      this.map.points.forEach((point, i) => {
        const s = this.toScreen(point);
        const d = Math.hypot(s.x - p.x, s.z - p.z);
        if (d < best) { best = d; nearest = i; }
      });
      if (nearest >= 0) {
        this.selected = nearest;
        this.dragging = true;
        this.canvas.setPointerCapture(e.pointerId);
      } else {
        this.map.points.push(this.toWorld(p.x, p.z));
        this.selected = this.map.points.length - 1;
      }
      this.draw();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging || this.selected < 0) return;
      const p = local(e);
      this.map.points[this.selected] = this.toWorld(p.x, p.z);
      this.draw();
    });

    const end = () => { this.dragging = false; };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const p = local(e);
      const idx = this.map.points.findIndex((point) => {
        const s = this.toScreen(point);
        return Math.hypot(s.x - p.x, s.z - p.z) < 16;
      });
      if (idx >= 0) {
        this.map.points.splice(idx, 1);
        this.selected = -1;
        this.draw();
      }
    });

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = Math.max(0.5, Math.min(3, this.zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
      this.draw();
    }, { passive: false });
  }

  private catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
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
    if (pts.length >= 2) {
      ctx.beginPath();
      if (pts.length >= 4) {
        const n = pts.length;
        for (let i = 0; i < n; i++) {
          const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
          for (let j = 0; j < 20; j++) {
            const t = j / 20;
            const world = {
              x: this.catmull(p0.x, p1.x, p2.x, p3.x, t),
              z: this.catmull(p0.z, p1.z, p2.z, p3.z, t),
            };
            const s = this.toScreen(world);
            if (i === 0 && j === 0) ctx.moveTo(s.x, s.z);
            else ctx.lineTo(s.x, s.z);
          }
        }
        ctx.closePath();
      } else {
        pts.forEach((p, i) => {
          const s = this.toScreen(p);
          if (i === 0) ctx.moveTo(s.x, s.z); else ctx.lineTo(s.x, s.z);
        });
      }
      ctx.lineWidth = Math.max(4, this.map.width * this.scale);
      ctx.strokeStyle = 'rgba(80,95,125,0.85)';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(190,215,255,0.9)';
      ctx.stroke();
    }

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

    ctx.fillStyle = '#7f8ba3';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText(`${pts.length} control points`, 12, 20);
  }

  destroy(): void {
    this.root.remove();
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
