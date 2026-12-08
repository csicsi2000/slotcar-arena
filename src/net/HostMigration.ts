import type { RaceSnapshot } from '../core/types';

/**
 * Host migration: when the host vanishes, every guest that still holds the
 * last snapshot works out the same plan on its own, with no extra messages.
 *
 *  - The successor is the connected human driver with the lowest car id. It
 *    reclaims the old room code and seeds a fresh `RaceManager` from the
 *    snapshot (`RaceManager.restore`).
 *  - The authority's own car must be id 0, so the successor's car and car 0
 *    (the old host's, if it had one) swap ids. Every other id stays.
 *  - Each other guest rejoins the same code and claims its car by its new id.
 *  - Until a driver claims their car back an AI drives it, so nobody is left
 *    as a stationary obstacle on the racing line.
 */
export interface MigrationPlan {
  /** Old car id of the guest that becomes the host. */
  successor: number;
  /** Old car id → car id under the new host. */
  mapId: (id: number) => number;
  /** New ids of the other human drivers, who may claim their car back. */
  claimable: number[];
  /** New ids of every car the new host's AI drives for now. */
  robots: number[];
}

/** Connected human drivers of a snapshot: the old host stamps `human` on them. */
export function humanCarIds(snap: RaceSnapshot): number[] {
  return snap.cars.filter((c) => c.human && !c.ghost).map((c) => c.id).sort((a, b) => a - b);
}

/**
 * The migration plan for a snapshot, or null when no guest can take over.
 * `successor` forces who takes over (a driver re-hosting by hand after the
 * automatic migration failed); by default it is the lowest human car id.
 */
export function planMigration(snap: RaceSnapshot, successor?: number): MigrationPlan | null {
  const humans = humanCarIds(snap);
  if (successor === undefined) {
    if (!humans.length) return null;
    successor = humans[0];
  } else if (!snap.cars.some((c) => c.id === successor && !c.ghost)) {
    return null;
  }
  const heir = successor;
  const mapId = (id: number): number => (id === heir ? 0 : id === 0 ? heir : id);
  const claimable = humans.filter((id) => id !== heir).map(mapId);
  const robots = snap.cars.filter((c) => !c.ghost && mapId(c.id) !== 0).map((c) => mapId(c.id));
  return { successor: heir, mapId, claimable, robots };
}

/** A guest keeps trying to reach the successor's reclaimed room this long:
 * the successor itself may need ~20 s before the server frees the old code. */
export const REJOIN_WINDOW_MS = 60_000;
export const REJOIN_DELAY_MS = 3000;
