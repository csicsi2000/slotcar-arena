import type { CarVisual, GameEvent, MapDefinition, RaceSnapshot } from '../core/types';
import { buildCoachReport, traceFromGhost, type CoachReport } from './Coach';
import type { GhostLap } from './Ghost';
import {
  bestMedal, ensureReference, knownMedalTimes, loadMedalBook, MEDAL_LABEL, medalTimesFromReference, nextMedal,
  recordMedalLap, type Medal, type MedalTimes,
} from './Medals';
import { progressEvents, type ProgressEmitter, type ProgressEventMap } from './ProgressEvents';
import { SplitWatcher } from './Sectors';
import type { TimeTrial } from './TimeTrial';

/** What the controller shows; the game's UI implements it. */
export interface ProgressView {
  toast(text: string, kind?: GameEvent['kind']): void;
  medal(medal: Medal, lapTime: number, next: { medal: Medal; time: number | null } | null): void;
  coach(report: CoachReport): void;
  hideCoach(): void;
  /** The medal targets became known (refresh an open time-trial panel). */
  medalsReady(): void;
}

/** Medal info for the time-trial panel. */
export interface MedalInfo {
  times: MedalTimes | null;
  held: Medal | null;
  heldLap: number | null;
  pending: boolean;
}

/**
 * Glue between the race and the player's progress: loads a circuit's medal
 * targets for the time trial, awards medals for clean laps, builds the
 * lift-off coach report after every lap, and fires the progress hooks
 * (medal earned, personal-best sector or lap) for the local driver.
 */
export class ProgressController {
  private map: MapDefinition | null = null;
  private job = 0;
  private pending = false;
  private splits = new SplitWatcher();
  private lastBestLap = 0;
  private sessionKey = '';

  constructor(
    private view: ProgressView,
    private events: ProgressEmitter<ProgressEventMap> = progressEvents,
  ) {}

  /**
   * A circuit was loaded. In a time trial its medal targets are applied at
   * once when known (pinned or cached) and the reference lap — the
   * next-medal ghost and the coach's fallback reference — follows when it
   * has been simulated.
   */
  loadCircuit(map: MapDefinition, trial: TimeTrial, timeTrialMode: boolean): void {
    this.map = map;
    this.view.hideCoach();
    const job = ++this.job;
    this.pending = false;
    if (!timeTrialMode) return;
    const held = bestMedal(map);
    const known = knownMedalTimes(map);
    trial.setMedals(known, null, held);
    this.pending = !known;
    void ensureReference(map).then((ref) => {
      if (job !== this.job) return;
      this.pending = false;
      const times = known ?? (ref ? medalTimesFromReference(ref.lapTime) : null);
      trial.setMedals(times, ref, bestMedal(map));
      this.view.medalsReady();
    });
  }

  medalInfo(trial: TimeTrial): MedalInfo {
    const map = this.map;
    const book = loadMedalBook();
    const held = map ? bestMedal(map, book) : null;
    return { times: trial.medals, held, heldLap: held && map ? book[map.id]?.lapTime ?? null : null, pending: this.pending };
  }

  /** Every frame with a snapshot: personal-best hooks for the local driver. */
  frame(snap: RaceSnapshot, local: CarVisual | undefined, timeTrial: boolean): void {
    const key = `${snap.session.type}:${snap.session.startTime}:${snap.mapId}`;
    if (key !== this.sessionKey) {
      this.sessionKey = key;
      this.splits.reset();
      this.lastBestLap = 0;
    }
    if (!local || !this.map) return;
    const split = this.splits.update(local.sectors);
    if (split && split.personalBest) {
      this.events.emit('personalBest', {
        kind: 'sector', scope: 'session', mapId: this.map.id, sector: split.sector, time: split.time,
        previous: split.previousBest, overall: split.color === 2,
        session: snap.session.type, timeTrial,
      });
    }
    if (local.bestLap > 0 && local.bestLap !== this.lastBestLap) {
      const previous = this.lastBestLap > 0 ? this.lastBestLap : null;
      this.lastBestLap = local.bestLap;
      const fastest = Math.min(...snap.cars.filter((c) => !c.ghost && c.bestLap > 0).map((c) => c.bestLap));
      this.events.emit('personalBest', {
        kind: 'lap', scope: 'session', mapId: this.map.id, time: local.bestLap, previous,
        overall: local.bestLap <= fastest, session: snap.session.type, timeTrial,
      });
    }
  }

  /**
   * After TimeTrial.update: award a medal for a clean lap, report an
   * all-time best, and show the coach for the lap just finished.
   */
  timeTrialFrame(trial: TimeTrial, newBest: GhostLap | null, previousBest: number | null): void {
    const map = this.map;
    if (!map) return;
    if (newBest) {
      this.events.emit('personalBest', {
        kind: 'lap', scope: 'allTime', mapId: map.id, time: newBest.lapTime, previous: previousBest,
        overall: false, session: 'practice', timeTrial: true,
      });
    }
    const lap = trial.lapDone;
    if (lap !== null && trial.medals) {
      const won = recordMedalLap(map, lap, trial.medals);
      if (won) {
        const next = nextMedal(won.medal);
        this.view.medal(won.medal, lap, next ? { medal: next, time: trial.medals[next] } : null);
        this.view.toast(`${MEDAL_LABEL[won.medal]} medal on ${map.name} — ${lap.toFixed(3)} s`, 'good');
        if (won.medal === 'gold') this.view.toast(`Author time revealed: ${trial.medals.author.toFixed(2)} s`, 'info');
        this.events.emit('medalEarned', { mapId: map.id, mapName: map.name, medal: won.medal, previous: won.previous, lapTime: lap });
        // The next-medal ghost moves up a tier.
        trial.setMedals(trial.medals, trial.reference, won.medal);
      }
    }
    const trace = trial.traceDone;
    if (trace) {
      const target = trial.traceTarget;
      const ref = target
        ? { frames: target.ghost.frames, time: target.ghost.lapTime, label: target.label }
        : trial.reference?.frames
          ? { frames: trial.reference.frames, time: trial.reference.lapTime, label: 'reference lap' }
          : null;
      if (ref) this.view.coach(buildCoachReport(trace, traceFromGhost(ref.frames, trace.length), ref.label, ref.time));
    }
  }
}

