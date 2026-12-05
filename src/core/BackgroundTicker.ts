/**
 * Keeps a hidden host tab simulating. Browsers stop requestAnimationFrame
 * in a background tab and throttle its timers to once a second, which would
 * freeze the race for every guest. A dedicated worker's timer is not
 * throttled that way, so it drives the simulation tick while the page is
 * hidden. Falls back to a plain interval where workers are unavailable.
 */
export class BackgroundTicker {
  private worker: Worker | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  /** True when the fallback (throttled) interval is in use. */
  degraded = false;

  constructor(private readonly onTick: () => void, private readonly periodMs = 33) {}

  get running(): boolean { return this.worker !== null || this.interval !== null; }

  start(): void {
    if (this.running) return;
    try {
      const source = `let t=null;onmessage=(e)=>{if(e.data==='stop'){clearInterval(t);t=null;return;}clearInterval(t);t=setInterval(()=>postMessage(0),${this.periodMs});};`;
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      this.worker = new Worker(url);
      URL.revokeObjectURL(url);
      this.worker.onmessage = () => this.onTick();
      this.worker.postMessage('start');
      this.degraded = false;
    } catch {
      this.worker = null;
      this.interval = setInterval(() => this.onTick(), this.periodMs);
      this.degraded = true;
    }
  }

  stop(): void {
    if (this.worker) {
      this.worker.postMessage('stop');
      this.worker.terminate();
      this.worker = null;
    }
    if (this.interval !== null) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }
}
