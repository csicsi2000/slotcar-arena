import { achievementById, CATEGORY_LABELS, type AchievementCategory, type AchievementProgress } from '../game/Achievements';
import { COSMETIC_SLOTS, type CosmeticItem, type CosmeticSlot, type UnlockRule } from '../core/Cosmetics';
import { esc } from './Panels';
import './progression.css';

const SLOT_NOUN: Record<CosmeticSlot, string> = {
  finish: 'finish', livery: 'livery', number: 'racing number', horn: 'horn',
};
const TIER_LABEL = { bronze: 'Bronze (or better)', silver: 'Silver (or better)', gold: 'Gold (or better)', author: 'Author' } as const;

/** "Win a race (Chequered Flag)" / "Gold medals on 3 circuits". */
export function describeUnlock(rule: UnlockRule): string {
  if (rule.kind === 'free') return 'Always available';
  if (rule.kind === 'achievement') {
    const def = achievementById(rule.id);
    return def ? `${def.description.replace(/\.$/, '')} (${def.title})` : 'A secret achievement';
  }
  return `${TIER_LABEL[rule.tier]} medal${rule.count > 1 ? 's' : ''} on ${rule.count} circuit${rule.count > 1 ? 's' : ''}`;
}

/** The cosmetic items an achievement unlocks. */
export function rewardsFor(achievementId: string): { slot: CosmeticSlot; item: CosmeticItem<string | number> }[] {
  const out: { slot: CosmeticSlot; item: CosmeticItem<string | number> }[] = [];
  for (const { slot, items } of COSMETIC_SLOTS) {
    for (const item of items) {
      if (item.unlock.kind === 'achievement' && item.unlock.id === achievementId) out.push({ slot, item });
    }
  }
  return out;
}

export function rewardText(achievementId: string): string {
  return rewardsFor(achievementId)
    .map(({ slot, item }) => `${slot === 'number' ? `#${item.label}` : item.label} ${SLOT_NOUN[slot]}`)
    .join(', ');
}

export type AchievementFilter = 'all' | 'unlocked' | 'locked';

/** The Achievements panel: a summary, a filter and one card per
 * achievement with its progress bar and locked/unlocked state. */
export function achievementsPanelHtml(progress: AchievementProgress[], filter: AchievementFilter = 'all'): string {
  const done = progress.filter((p) => p.unlocked).length;
  const pct = progress.length ? Math.round((done / progress.length) * 100) : 0;
  const shown = progress.filter((p) => filter === 'all' || (filter === 'unlocked') === p.unlocked);
  const cats = [...new Set(shown.map((p) => p.def.category))] as AchievementCategory[];
  const card = (p: AchievementProgress) => {
    const { def } = p;
    const multi = p.goal > 1;
    const reward = rewardText(def.id);
    const when = p.unlocked && p.unlockedAt > 0 ? new Date(p.unlockedAt).toLocaleDateString() : '';
    return `<li class="ach-card ${p.unlocked ? 'unlocked' : 'locked'}">
      <div class="ach-icon" aria-hidden="true">${def.icon}</div>
      <div class="ach-title">${esc(def.title)} <span class="ach-state">${p.unlocked ? `Unlocked${when ? ` · ${esc(when)}` : ''}` : 'Locked'}</span></div>
      <div class="ach-desc">${esc(def.description)}</div>
      ${multi ? `<div class="ach-progress"><span class="ach-bar" role="progressbar" aria-label="${esc(def.title)} progress"
        aria-valuemin="0" aria-valuemax="${p.goal}" aria-valuenow="${p.current}"><span style="width:${((p.current / p.goal) * 100).toFixed(1)}%"></span></span>
        <span>${p.current}/${p.goal}</span></div>` : ''}
      ${reward ? `<div class="ach-reward">Unlocks: ${esc(reward)}</div>` : ''}
    </li>`;
  };
  const filters = (['all', 'unlocked', 'locked'] as AchievementFilter[]).map((f) => `
    <button class="btn small ${f === filter ? 'primary' : 'ghost'}" data-ach-filter="${f}" aria-pressed="${f === filter}">${f[0].toUpperCase() + f.slice(1)}</button>`).join('');
  return `
    <div class="ach-summary">
      <span class="ach-summary-count">${done}/${progress.length}</span>
      <span class="ach-bar" role="progressbar" aria-label="Achievements unlocked" aria-valuemin="0" aria-valuemax="${progress.length}" aria-valuenow="${done}"><span style="width:${pct}%"></span></span>
      <span class="hint">${pct}% complete · unlocks paint finishes, liveries, racing numbers and horns for your racer card</span>
    </div>
    <div class="ach-filters" role="group" aria-label="Show">${filters}</div>
    ${cats.map((cat) => `<h3 class="ach-cat">${esc(CATEGORY_LABELS[cat])}</h3>
      <ul class="ach-grid" role="list">${shown.filter((p) => p.def.category === cat).map(card).join('')}</ul>`).join('')}
    ${shown.length ? '' : '<p class="hint">Nothing here yet.</p>'}`;
}

/** Unlock pop-ups: their own polite live region, shown above everything
 * (menu and results included) so an unlock is never missed. */
export class AchievementToaster {
  private host: HTMLElement | null = null;

  private ensureHost(): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    if (this.host?.isConnected) return this.host;
    const host = document.createElement('div');
    host.className = 'ach-toasts';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    host.setAttribute('aria-atomic', 'false');
    document.body.appendChild(host);
    this.host = host;
    return host;
  }

  show(icon: string, kicker: string, title: string, text: string): void {
    const host = this.ensureHost();
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'ach-toast';
    el.innerHTML = `<div class="ach-toast-icon" aria-hidden="true">${icon}</div>
      <div><div class="ach-toast-kicker">${esc(kicker)}</div><div class="ach-toast-title">${esc(title)}</div>
      <div class="ach-toast-text">${esc(text)}</div></div>`;
    host.appendChild(el);
    while (host.children.length > 3) host.firstElementChild?.remove();
    window.setTimeout(() => {
      el.classList.add('leaving');
      window.setTimeout(() => el.remove(), 400);
    }, 5200);
  }
}
