import type { MapDefinition, RaceSnapshot, ResultRow } from '../core/types';
import {
  allowedCosmetics, DEFAULT_COSMETICS, unlockedItems, type Cosmetics, type CosmeticSlot, type HornId, type UnlockState,
} from '../core/Cosmetics';
import { BUILTIN_MAPS } from '../track/builtinMaps';
import { AchievementTracker, type AchievementDef, type AchievementStorage } from './Achievements';
import { AwardsBoard, type RaceAward, type VoteTally } from './Awards';
import { driverKey, standings, type ChampionshipState } from './Championship';
import { RaceEventInbox, type RaceEvent, type RaceEventBody } from './RaceEvents';
import { achievementsPanelHtml, AchievementToaster, rewardText, type AchievementFilter } from '../ui/AchievementsPanel';
import { awardsHtml, awardsInner, podiumAwardsHtml } from '../ui/AwardsView';
import { cosmeticsPickerHtml } from '../ui/CosmeticsPicker';
import type { ModalApi } from '../ui/Panels';
import { shareResultCard, type ShareOutcome } from '../ui/ResultCard';

const SLOT_NOUN: Record<CosmeticSlot, string> = { finish: 'paint finish', livery: 'livery', number: 'racing number', horn: 'horn' };

/**
 * The glue between the race and the player's progress: reads the
 * structured events out of every snapshot (host and guests alike), feeds
 * the local driver's achievements, pops the unlock toasts, and owns the
 * session's awards (with the Driver of the Day override) and the result
 * card. The game calls `observe` once per frame.
 */
export class Progression {
  readonly tracker: AchievementTracker;
  readonly inbox = new RaceEventInbox();
  readonly awards = new AwardsBoard();
  private toaster = new AchievementToaster();
  private hornWas = false;
  private podiumKey = '';
  private podiumHtmlCache = '';
  private panelFilter: AchievementFilter = 'all';

  constructor(storage?: AchievementStorage | null, private notify = true) {
    this.tracker = new AchievementTracker(storage, () => BUILTIN_MAPS.map((m) => m.id));
    // Built-in circuits added since the last visit can complete an
    // "every circuit" goal (or, on removal, never take one away).
    this.tracker.recheck();
  }

  /** The unlock view the cosmetics catalogue checks against. */
  unlockState(): UnlockState {
    return {
      achievements: this.tracker.unlockedIds(),
      medalCount: (tier) => this.tracker.medalCount(tier),
    };
  }

  /** The player's cosmetics with any locked choice reset to its default. */
  allowed(raw: unknown): Cosmetics {
    return allowedCosmetics(raw ?? DEFAULT_COSMETICS, this.unlockState());
  }

  pickerHtml(current: Cosmetics | undefined): string {
    return cosmeticsPickerHtml(this.allowed(current), this.unlockState());
  }

  /**
   * One frame: new race events from the snapshot, and the local horn.
   * `me` is the local driver's car (null for a spectator or the party
   * screen: events are still collected for the awards).
   */
  observe(snap: RaceSnapshot | null, me: number | null, hornHeld = false): RaceEvent[] {
    const fresh = snap ? this.inbox.ingest(snap.raceEvents, snap.mapId) : [];
    if (!fresh.length && !(hornHeld && !this.hornWas)) {
      this.hornWas = hornHeld;
      return fresh;
    }
    const before = this.unlockedKeys();
    const gained: AchievementDef[] = [];
    for (const e of fresh) {
      if (e.type === 'sessionStart') this.awards.reset();
      gained.push(...this.tracker.handle(e, me));
    }
    if (hornHeld && !this.hornWas && me !== null) gained.push(...this.tracker.honk());
    this.hornWas = hornHeld;
    if (this.notify) this.announce(gained, before);
    return fresh;
  }

  /**
   * An event only this screen knows about (a time-trial medal, a pass made
   * while boosting): it feeds the local driver's achievements directly,
   * without going through the host's event log. `quiet` records it without
   * toasts, to seed progress earned before achievements existed.
   */
  record(body: RaceEventBody, me: number, quiet = false): void {
    const before = this.unlockedKeys();
    const gained = this.tracker.handle({ ...body, id: 0, t: 0 } as RaceEvent, me);
    if (this.notify && !quiet) this.announce(gained, before);
  }

  private unlockedKeys(): Set<string> {
    return new Set(unlockedItems(this.unlockState()).map((u) => `${u.slot}:${u.item.id}`));
  }

  /** Toast new achievements, and items unlocked by medal counts. */
  private announce(gained: AchievementDef[], before: Set<string>): void {
    for (const def of gained) {
      const reward = rewardText(def.id);
      this.toaster.show(def.icon, 'Achievement unlocked', def.title, reward ? `${def.description} Unlocks: ${reward}.` : def.description);
    }
    // Items unlocked by medal counts have no achievement of their own.
    for (const u of unlockedItems(this.unlockState())) {
      const key = `${u.slot}:${u.item.id}`;
      if (before.has(key) || u.item.unlock.kind !== 'medals') continue;
      this.toaster.show('🎁', 'New unlock', `${u.slot === 'number' ? `#${u.item.label}` : u.item.label}`, `New ${SLOT_NOUN[u.slot]} for your racer card.`);
    }
  }

  // ---------- Achievements panel ----------

  openPanel(api: ModalApi): void {
    const render = () => {
      const modal = api.open(`
        <div class="modal-head"><h2>Achievements</h2><button class="btn ghost small" data-modal="close">Close</button></div>
        ${achievementsPanelHtml(this.tracker.progress(), this.panelFilter)}
        <div class="modal-actions"><button class="btn primary" data-modal="close">Done</button></div>`);
      modal.querySelectorAll<HTMLButtonElement>('[data-modal="close"]').forEach((b) => { b.onclick = () => api.close(); });
      modal.querySelectorAll<HTMLButtonElement>('[data-ach-filter]').forEach((b) => {
        b.onclick = () => {
          this.panelFilter = b.dataset.achFilter as AchievementFilter;
          render();
          // The panel was rebuilt: keep keyboard focus on the filter.
          document.querySelector<HTMLElement>(`[data-ach-filter="${this.panelFilter}"]`)?.focus();
        };
      });
    };
    render();
  }

  // ---------- Awards ----------

  /** Awards for a finished session, from its results and its events. */
  computeAwards(snap: RaceSnapshot): RaceAward[] {
    return this.awards.compute(snap.session.results, snap.session.type, this.inbox.sessionEvents());
  }

  resultsAwardsHtml(snap: RaceSnapshot, localId: number): string {
    return awardsHtml(this.computeAwards(snap), localId);
  }

  /** Re-render the awards on an open results screen (the Driver of the
   * Day changed after a vote). */
  refreshResultsAwards(snap: RaceSnapshot | null, localId: number): void {
    if (!snap || snap.session.phase !== 'finished' || typeof document === 'undefined') return;
    const el = document.getElementById('race-awards');
    if (el) el.innerHTML = awardsInner(this.computeAwards(snap), localId);
  }

  /** Party podium strip, cached per session and award decision. */
  podiumHtml(snap: RaceSnapshot): string {
    const s = snap.session;
    if (s.phase !== 'finished' || s.type !== 'race') return '';
    const key = `${s.startTime}:${s.results.length}:${this.awards.version}:${this.inbox.sessionEvents().length}`;
    if (key !== this.podiumKey) {
      this.podiumKey = key;
      this.podiumHtmlCache = podiumAwardsHtml(this.computeAwards(snap));
    }
    return this.podiumHtmlCache;
  }

  setDriverOfTheDay(driverId: number | null): void {
    this.awards.setDriverOfTheDay(driverId);
  }

  setDriverOfTheDayVotes(tally: VoteTally | null): void {
    this.awards.setDriverOfTheDayVotes(tally);
  }

  // ---------- Result card ----------

  shareCard(snap: RaceSnapshot, circuit: MapDefinition | null, localId: number): Promise<ShareOutcome> {
    return shareResultCard({
      circuit, sessionType: snap.session.type, rows: snap.session.results,
      awards: snap.session.type === 'race' ? this.computeAwards(snap) : [], localId,
      footer: typeof location !== 'undefined' && location.host && !/^(localhost|127\.)/.test(location.host)
        ? `Race me: ${location.host}${location.pathname.replace(/index\.html$/, '')}` : undefined,
    });
  }
}

/** Every car's horn sound, for the horn mixer. */
export function hornOf(car: { cosmetics?: Cosmetics }): HornId {
  return car.cosmetics?.horn ?? 'classic';
}

/**
 * The championshipEnd event for a championship whose last round has just
 * been scored: final standings mapped back to the car ids of that round.
 */
export function championshipEndEvent(
  state: ChampionshipState, results: ResultRow[], robots: Set<number>, driverIds: Map<number, string>,
): RaceEventBody {
  const order = standings(state);
  const out: { carId: number; position: number }[] = [];
  for (const row of results) {
    const key = driverKey(row, robots.has(row.carId), driverIds.get(row.carId));
    const index = order.findIndex((d) => d.key === key);
    if (index >= 0) out.push({ carId: row.carId, position: index + 1 });
  }
  return { type: 'championshipEnd', standings: out };
}
