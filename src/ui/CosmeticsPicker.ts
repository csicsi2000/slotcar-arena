import { COSMETIC_SLOTS, isUnlocked, type Cosmetics, type CosmeticSlot, type UnlockState } from '../core/Cosmetics';
import { describeUnlock } from './AchievementsPanel';
import { esc } from './Panels';

/**
 * Racer-card rows for the cosmetic unlocks: one chip per item, the chosen
 * one highlighted, locked ones greyed with their unlock condition (in the
 * tooltip and, on tap, in the note under the rows — touch has no hover).
 */
export function cosmeticsPickerHtml(current: Cosmetics, state: UnlockState): string {
  const rows = COSMETIC_SLOTS.map(({ slot, label, items }) => {
    const chips = items.map((item) => {
      const open = isUnlocked(item.unlock, state);
      const active = current[slot] === item.id;
      const why = open ? item.hint : `Locked: ${describeUnlock(item.unlock)}`;
      const text = slot === 'number' && item.id !== 0 ? `#${item.label}` : item.label;
      return `<button type="button" class="cosmetic-chip ${active ? 'active' : ''} ${open ? '' : 'locked'}"
        data-cosmetic="${slot}" data-value="${esc(String(item.id))}" title="${esc(why)}"
        aria-pressed="${active}" ${open ? '' : 'aria-disabled="true"'} aria-label="${esc(`${label}: ${text}${open ? '' : ` (locked — ${describeUnlock(item.unlock)})`}`)}">${esc(text)}</button>`;
    }).join('');
    return `<div class="profile-row cosmetic-row"><span class="row-label">${esc(label)}</span><div class="cosmetic-chips">${chips}</div></div>`;
  }).join('');
  return `${rows}<div class="cosmetic-note" id="cosmetic-note" aria-live="polite"></div>`;
}

/** Wire the chips: unlocked ones emit the choice, locked ones explain. */
export function bindCosmeticsPicker(root: HTMLElement, choose: (slot: CosmeticSlot, value: string | number) => void): void {
  const note = root.querySelector<HTMLElement>('#cosmetic-note');
  root.querySelectorAll<HTMLButtonElement>('[data-cosmetic]').forEach((btn) => {
    btn.onclick = () => {
      const slot = btn.dataset.cosmetic as CosmeticSlot;
      if (btn.getAttribute('aria-disabled') === 'true') {
        if (note) note.textContent = btn.title;
        return;
      }
      const raw = btn.dataset.value ?? '';
      choose(slot, slot === 'number' ? Number(raw) : raw);
    };
  });
}
