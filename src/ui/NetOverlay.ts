import type { NetStats } from '../net/NetSession';

/**
 * Network quality for multiplayer: a compact strip with the round trip,
 * render delay, input loss and reconnect count, plus a proper
 * "reconnecting… / exit to menu" banner instead of toast-only feedback.
 */
export class NetOverlay {
  private readonly strip: HTMLElement;
  private readonly banner: HTMLElement;
  private readonly bannerText: HTMLElement;
  private last = '';

  constructor(root: HTMLElement, actions: { retry(): void; exit(): void }) {
    this.strip = document.createElement('div');
    this.strip.className = 'net-overlay';
    this.strip.setAttribute('aria-hidden', 'true');
    this.strip.style.display = 'none';

    this.banner = document.createElement('div');
    this.banner.className = 'net-banner';
    this.banner.setAttribute('role', 'alert');
    this.banner.style.display = 'none';
    this.bannerText = document.createElement('span');
    const retry = document.createElement('button');
    retry.className = 'btn';
    retry.textContent = 'Retry';
    retry.onclick = () => actions.retry();
    const exit = document.createElement('button');
    exit.className = 'btn';
    exit.textContent = 'Exit to menu';
    exit.onclick = () => actions.exit();
    this.banner.append(this.bannerText, retry, exit);
    root.append(this.strip, this.banner);
  }

  /** `renderDelay` in seconds (guest), `visible` false hides the strip. */
  update(stats: NetStats | null, renderDelay: number | null, ownPing: number | null, visible: boolean): void {
    if (!stats || stats.role === 'solo') {
      this.strip.style.display = 'none';
      this.banner.style.display = 'none';
      this.last = '';
      return;
    }
    const ping = stats.role === 'guest' ? ownPing : stats.pingMs;
    const parts = [
      `<span class="q ${quality(ping, stats.snapshotAge)}"></span>`,
      `${stats.role === 'host' ? 'Hosting' : 'Ping'} ${ping !== null ? `${Math.round(ping)} ms` : '—'}`,
    ];
    if (renderDelay !== null) parts.push(`delay ${Math.round(renderDelay * 1000)} ms`);
    if (stats.role === 'host') parts.push(`${stats.peers} guest${stats.peers === 1 ? '' : 's'}`);
    if (stats.lostInputs > 0) parts.push(`lost ${stats.lostInputs}`);
    if (stats.reconnects > 0) parts.push(`reconnects ${stats.reconnects}`);
    parts.push(`${(stats.sendRate / 1024).toFixed(1)} KB/s`);
    const html = parts.join(' · ');
    if (html !== this.last) {
      this.strip.innerHTML = html;
      this.last = html;
    }
    this.strip.style.display = visible ? '' : 'none';
    const stalled = stats.role === 'guest' && stats.snapshotAge !== null && stats.snapshotAge > 3;
    if (stats.reconnecting || stalled) {
      this.bannerText.textContent = stats.reconnecting
        ? 'Connection to the host lost — reconnecting…'
        : 'No updates from the host — waiting…';
      this.banner.style.display = '';
    } else {
      this.banner.style.display = 'none';
    }
  }
}

function quality(ping: number | null, age: number | null): string {
  if (age !== null && age > 1) return 'bad';
  if (ping === null) return 'ok';
  return ping < 90 ? 'good' : ping < 180 ? 'ok' : 'bad';
}
