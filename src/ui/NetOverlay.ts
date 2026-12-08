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
  private readonly retry: HTMLButtonElement;
  private readonly rehost: HTMLButtonElement;
  private last = '';
  /** A migration message or the "host left" choice, shown over the
   * automatic reconnecting / stalled banner. */
  private notice: { text: string; hostLeft: boolean } | null = null;

  constructor(root: HTMLElement, actions: { retry(): void; exit(): void; rehost(): void }) {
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
    this.retry = retry;
    const rehost = document.createElement('button');
    rehost.className = 'btn primary';
    rehost.textContent = 'Host a new room';
    rehost.style.display = 'none';
    rehost.onclick = () => actions.rehost();
    this.rehost = rehost;
    const exit = document.createElement('button');
    exit.className = 'btn';
    exit.textContent = 'Exit to menu';
    exit.onclick = () => actions.exit();
    this.banner.append(this.bannerText, rehost, retry, exit);
    root.append(this.strip, this.banner);
  }

  /** Host migration in progress (`hostLeft` false) or failed: the host is
   * gone for good and the driver may re-host (`hostLeft` true). Null clears. */
  setNotice(text: string | null, hostLeft = false): void {
    this.notice = text ? { text, hostLeft } : null;
    if (!this.notice) return;
    this.bannerText.textContent = text;
    this.rehost.style.display = hostLeft ? '' : 'none';
    this.retry.style.display = hostLeft ? 'none' : '';
    this.banner.style.display = '';
  }

  /** `renderDelay` in seconds (guest), `visible` false hides the strip. */
  update(stats: NetStats | null, renderDelay: number | null, ownPing: number | null, visible: boolean): void {
    if (this.notice) {
      // Migration owns the banner; the strip follows the new transport.
      this.strip.style.display = 'none';
      return;
    }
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
      this.rehost.style.display = 'none';
      this.retry.style.display = '';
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
