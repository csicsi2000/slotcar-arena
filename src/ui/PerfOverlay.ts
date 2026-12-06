/** What the renderer reports for the performance overlay. */
export interface PerfInfo {
  calls: number;
  triangles: number;
  preset: string;
  level: number;
  pixelRatio: number;
  frameMs: number;
  antialias: boolean;
  smoke: number;
}

/**
 * F3 performance overlay: frame rate, draw calls, triangles and the
 * graphics quality actually in force (preset, adaptive trim, pixel ratio).
 */
export class PerfOverlay {
  private readonly el: HTMLElement;
  private shown = false;
  private frames = 0;
  private since = 0;
  private fps = 0;

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'perf-overlay';
    this.el.setAttribute('aria-hidden', 'true');
    this.el.style.display = 'none';
    root.append(this.el);
  }

  get visible(): boolean {
    return this.shown;
  }

  toggle(): void {
    this.shown = !this.shown;
    this.el.style.display = this.shown ? '' : 'none';
    this.frames = 0;
    this.since = performance.now();
  }

  /** Call once per drawn frame; refreshes the text four times a second. */
  frame(now: number, read: () => PerfInfo): void {
    if (!this.shown) return;
    this.frames++;
    const elapsed = now - this.since;
    if (elapsed < 250) return;
    this.fps = (this.frames * 1000) / elapsed;
    this.frames = 0;
    this.since = now;
    const info = read();
    const tris = info.triangles >= 1e6 ? `${(info.triangles / 1e6).toFixed(2)}M` : `${Math.round(info.triangles / 1000)}k`;
    this.el.textContent = [
      `${Math.round(this.fps)} fps · ${info.frameMs.toFixed(1)} ms`,
      `${info.calls} draw calls · ${tris} tris`,
      `${info.preset}${info.level ? ` −${info.level}` : ''} · ${info.pixelRatio.toFixed(2)}× · AA ${info.antialias ? 'on' : 'off'}`,
      `smoke ${info.smoke}`,
    ].join('\n');
  }
}
