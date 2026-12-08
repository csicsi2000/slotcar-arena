import { CAR_COLORS } from '../core/types';
import type { DotdView, SocialFrame, SocialView } from '../game/Social';
import { PICK_LABELS } from '../game/Social';
import { PREDICTION_CATEGORIES } from '../game/Predictions';
import { REACTIONS, reactionEmoji, type ReactionId } from '../net/Reactions';
import './social.css';

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function paint(colorIndex: number | undefined): string {
  if (colorIndex === undefined) return '#cfd8e8';
  const n = CAR_COLORS[((colorIndex % CAR_COLORS.length) + CAR_COLORS.length) % CAR_COLORS.length];
  return '#' + n.toString(16).padStart(6, '0');
}

/** At most this many reactions float at once; the oldest make room. */
const MAX_FLOATS = 24;

/**
 * The screen side of the social features: floating reactions, the reaction
 * bar, a phone's Driver of the Day card, the big screen's compact picks
 * panel, and the social slots in the lobby menu and the party classification.
 * Clicks on `[data-social]` controls are handed to `onAction`.
 */
export class SocialHud implements SocialView {
  /** Set by the owner: a `data-social` control was clicked. */
  onAction: (action: string) => void = () => {};
  private layer: HTMLElement;
  private bar: HTMLElement;
  private vote: HTMLElement;
  private picks: HTMLElement;
  private keys = { menu: '', bc: '', vote: '', picks: '' };
  private slots: { menu: HTMLElement | null; bc: HTMLElement | null } = { menu: null, bc: null };
  private floats: HTMLElement[] = [];
  private barOpen = false;
  private voteDeadline = 0;

  constructor(private readonly root: HTMLElement) {
    this.layer = this.add('sx-layer');
    this.layer.setAttribute('aria-hidden', 'true');
    this.bar = this.add('sx-react');
    this.bar.style.display = 'none';
    this.bar.innerHTML = `
      <button class="sx-react-toggle" data-social="react-toggle" aria-expanded="false" aria-label="Reactions" title="Send a reaction">😀</button>
      <div class="sx-react-list" role="group" aria-label="Send a reaction">${REACTIONS.map((r) =>
        `<button class="sx-react-btn" data-social="react:${r.id}" aria-label="${esc(r.label)}" title="${esc(r.label)}">${r.emoji}</button>`).join('')}</div>`;
    this.vote = this.add('sx-phone-vote');
    this.vote.style.display = 'none';
    this.vote.setAttribute('role', 'dialog');
    this.vote.setAttribute('aria-label', 'Driver of the Day vote');
    this.picks = this.add('sx-bc-picks');
    this.picks.style.display = 'none';
    root.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement)?.closest?.<HTMLElement>('[data-social]');
      if (!el || !root.contains(el) || (el as HTMLButtonElement).disabled) return;
      const action = el.dataset.social!;
      if (action === 'react-toggle') {
        this.barOpen = !this.barOpen;
        this.bar.classList.toggle('open', this.barOpen);
        el.setAttribute('aria-expanded', String(this.barOpen));
        return;
      }
      if (action === 'dotd-close') { this.vote.style.display = 'none'; this.keys.vote = 'closed'; }
      this.onAction(action);
    });
  }

  private add(className: string): HTMLElement {
    const el = document.createElement('div');
    el.className = className;
    this.root.appendChild(el);
    return el;
  }

  private get reduced(): boolean {
    return document.documentElement.classList.contains('reduce-motion');
  }

  /** A reaction floats up next to its sender's name (or fades in place
   * with reduced motion). `big` on the party screen. */
  showReaction(id: ReactionId, name: string, colorIndex: number | undefined, big: boolean): void {
    const emoji = reactionEmoji(id);
    if (!emoji) return;
    const el = document.createElement('div');
    const still = this.reduced;
    el.className = `sx-float${big ? ' big' : ''}${still ? ' still' : ''}`;
    el.style.left = `${8 + Math.random() * 70}%`;
    if (still) el.style.bottom = `${14 + Math.random() * 30}%`;
    el.style.setProperty('--paint', paint(colorIndex));
    el.innerHTML = `<span class="sx-emoji">${emoji}</span><span class="sx-name">${esc(name)}</span>`;
    this.layer.appendChild(el);
    this.floats.push(el);
    while (this.floats.length > MAX_FLOATS) this.floats.shift()!.remove();
    const done = () => {
      el.remove();
      this.floats = this.floats.filter((f) => f !== el);
    };
    if (still) {
      // Reduced motion: no travel, just a brief fade in and out.
      requestAnimationFrame(() => el.classList.add('in'));
      window.setTimeout(() => el.classList.remove('in'), 1400);
      window.setTimeout(done, 1900);
    } else {
      el.addEventListener('animationend', done, { once: true });
      window.setTimeout(done, 4000);
    }
  }

  frame(f: SocialFrame, now: number): void {
    // ----- Reaction bar -----
    this.bar.style.display = f.canReact ? '' : 'none';

    // ----- Menu slot (lobby) -----
    this.fillSlot('menu', '#menu-social', f.menuHtml);
    // ----- Party classification slot -----
    this.fillSlot('bc', '#bc-social', f.broadcastHtml);

    // ----- Big screen: who picked what, before the start -----
    const snap = f.snap;
    const lobbyOpen = !!this.root.querySelector('.menu-wrap');
    const preStart = !!snap && snap.session.type === 'race' && snap.session.phase === 'countdown';
    const showPicks = f.party && preStart && !lobbyOpen && f.picks.length > 0;
    this.picks.style.display = showPicks ? '' : 'none';
    if (showPicks && snap) {
      const names = new Map(snap.cars.map((c) => [c.id, c]));
      const rows = f.picks.slice(0, 8).map((p) => `<div class="sx-bcp-row"><b>${esc(p.name)}</b>${PREDICTION_CATEGORIES.map((c) => {
        const car = p.picks[c] !== undefined ? names.get(p.picks[c]!) : undefined;
        return `<span title="${PICK_LABELS[c]}"><i>${c === 'winner' ? 'WIN' : c === 'deslot' ? 'OFF' : 'FL'}</i>${car ? `<em style="background:${paint(car.colorIndex)}"></em>${esc(car.name)}` : '–'}</span>`;
      }).join('')}</div>`).join('');
      const more = f.picks.length > 8 ? `<div class="sx-bcp-more">+${f.picks.length - 8} more</div>` : '';
      const html = `<div class="sx-bcp-head">Predictions</div>${rows}${more}`;
      if (html !== this.keys.picks) {
        this.keys.picks = html;
        this.picks.innerHTML = html;
      }
    }

    // ----- Phone: Driver of the Day vote -----
    this.updateVote(f.phoneVote, now);
  }

  private fillSlot(which: 'menu' | 'bc', selector: string, html: string): void {
    const slot = this.root.querySelector<HTMLElement>(selector);
    if (!slot) { this.slots[which] = null; return; }
    if (slot !== this.slots[which] || html !== this.keys[which]) {
      this.slots[which] = slot;
      this.keys[which] = html;
      slot.innerHTML = html;
    }
  }

  private updateVote(v: DotdView | null, now: number): void {
    if (!v || (!v.open && v.winner === null && !v.tally.length)) {
      this.vote.style.display = 'none';
      this.keys.vote = '';
      return;
    }
    const left = v.open ? Math.max(0, Math.ceil((v.deadline - now) / 1000)) : 0;
    const key = JSON.stringify([v.open, v.mine, v.winner, v.candidates.map((c) => c.carId), v.tally]);
    if (this.keys.vote === 'closed' && !v.open) return;
    if (key !== this.keys.vote) {
      this.keys.vote = key;
      this.vote.innerHTML = this.voteHtml(v);
    }
    this.vote.style.display = '';
    if (v.open && left !== this.voteDeadline) {
      this.voteDeadline = left;
      const clock = this.vote.querySelector('.sx-vote-clock');
      if (clock) clock.textContent = `${left}s`;
    }
  }

  private voteHtml(v: DotdView): string {
    if (v.open) {
      return `<div class="sx-vote-head"><b>Driver of the Day</b><span class="sx-vote-clock">${Math.max(0, Math.ceil((v.deadline - performance.now()) / 1000))}s</span></div>
        <p class="sx-vote-hint">${v.mine !== null ? 'Vote sent — tap another driver to change it' : 'Who drove the race of the day? Tap to vote.'}</p>
        <div class="sx-vote-list">${v.candidates.filter((c) => c.carId !== v.exclude).map((c) => `<button class="sx-vote-btn ${v.mine === c.carId ? 'on' : ''}" data-social="dotd:${c.carId}" style="--paint:${paint(c.colorIndex)}">${esc(c.name)}</button>`).join('')
        || '<span class="sx-vote-hint">Nobody else finished.</span>'}</div>`;
    }
    const all = [...v.candidates];
    const winner = all.find((c) => c.carId === v.winner);
    const votes = v.tally.find((t) => t.carId === v.winner)?.votes ?? 0;
    return `<div class="sx-vote-head"><b>Driver of the Day</b><button class="sx-vote-close" data-social="dotd-close" aria-label="Close">✕</button></div>
      <div class="sx-vote-winner">${winner ? `<em style="background:${paint(winner.colorIndex)}"></em>${esc(winner.name)}${winner.carId === v.exclude ? ' — that is you!' : ''}` : v.winner !== null ? 'Chosen!' : 'No votes this time'}</div>
      ${v.winner !== null ? `<p class="sx-vote-hint">${votes} vote${votes === 1 ? '' : 's'}</p>` : ''}`;
  }
}
