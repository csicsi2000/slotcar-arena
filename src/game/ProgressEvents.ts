import type { SessionType } from '../core/types';
import type { Medal } from './Medals';

/**
 * Integration hooks for player progress: a tiny typed emitter that the
 * medal, sector and lap code fires and that an achievements system (or
 * anything else) can listen to. Nothing in the game depends on a listener
 * being attached.
 *
 *   import { progressEvents } from './game/ProgressEvents';
 *   const off = progressEvents.on('medalEarned', (e) => grant(e.mapId, e.medal));
 *   off(); // stop listening
 */
export interface ProgressEventMap {
  /** A time-trial lap earned a better medal on a circuit than the player
   * held before (fired once per new tier, the highest one reached). */
  medalEarned: {
    mapId: string;
    mapName: string;
    medal: Medal;
    /** The best medal held on this circuit before the lap, if any. */
    previous: Medal | null;
    lapTime: number;
  };
  /** The local driver set a personal best: a sector split or a full lap.
   * `scope` is 'session' for a best of the current session (the green
   * split) and 'allTime' for a lap that beat the saved time-trial ghost. */
  personalBest: {
    kind: 'sector' | 'lap';
    scope: 'session' | 'allTime';
    mapId: string;
    /** 0, 1 or 2 for a sector; absent for a lap. */
    sector?: number;
    time: number;
    /** The best it replaced, or null when it is the first. */
    previous: number | null;
    /** Also the fastest of anyone in the session (a purple split or lap). */
    overall: boolean;
    session: SessionType;
    timeTrial: boolean;
  };
}

type Listener<T> = (event: T) => void;

export class ProgressEmitter<M extends object = ProgressEventMap> {
  private listeners = new Map<keyof M, Set<Listener<never>>>();

  /** Subscribe; returns the unsubscribe function. */
  on<K extends keyof M>(type: K, listener: Listener<M[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener as Listener<never>);
    return () => { set!.delete(listener as Listener<never>); };
  }

  emit<K extends keyof M>(type: K, event: M[K]): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        (listener as Listener<M[K]>)(event);
      } catch (err) {
        // A broken listener must never take the game loop down with it.
        console.error(err);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

/** The game-wide progress hooks. */
export const progressEvents = new ProgressEmitter<ProgressEventMap>();
