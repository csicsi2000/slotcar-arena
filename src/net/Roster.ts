import { clamp, emptyInput, type CarInput } from '../core/types';
import type { PlayerProfile } from '../core/Profile';

/** How long a dropped guest's car is kept for them to reconnect to. */
export const RECONNECT_GRACE_MS = 120_000;
/** A guest that stops streaming inputs has its controls released after this
 * long, so a backgrounded tab cannot hold the throttle down forever. */
export const INPUT_TIMEOUT_MS = 500;

/** A car kept on the grid for a guest whose connection dropped. */
export interface ParkedCar {
  carId: number;
  /** Wall-clock time (ms) after which the car can no longer be reclaimed. */
  until: number;
}

/** What `drop` found out about a peer that went away. */
export type DroppedPeer =
  | { kind: 'spectator'; name: string }
  | {
    kind: 'driver';
    /** Their car, if they had one. */
    carId?: number;
    name: string;
    /** Their reconnect token, if they sent one. */
    token?: string;
    /** They were READY in the lobby (so the lobby changed). */
    wasReady: boolean;
  };

/** Input fields a guest streams to the host. */
export interface RemoteInputMessage {
  throttle: number;
  laneChangeHeld: boolean;
  horn?: boolean;
  qte?: [number, number];
}

/**
 * Per-peer bookkeeping of a multiplayer room: which peer drives which car,
 * their profiles, spectators, reconnect tokens, cars parked for dropped
 * guests, pings, rematch votes, lobby READY state and the guests' latest
 * inputs. Plain data — no DOM, no transport — so it can be unit tested.
 *
 * The host fills all of it. A guest only mirrors `lobbyReady` from the
 * host's `lobby` messages.
 */
export class Roster {
  /** Host: peer id → car id of every racing guest. */
  readonly peerCars = new Map<number, number>();
  /** Host: each racing guest's name, paint, body and setup. */
  readonly profiles = new Map<number, PlayerProfile>();
  /** Host: peer id → name of every guest who joined only to watch. */
  readonly spectators = new Map<number, string>();
  /** Host: each guest's reconnect token. */
  readonly tokens = new Map<number, string>();
  /** Host: cars of guests who dropped, keyed by their token, kept for a while. */
  readonly parked = new Map<string, ParkedCar>();
  /** Host: round-trip time per car id, in ms. */
  readonly pings = new Map<number, number>();
  /** Host: peers who voted for a rematch on the results screen. */
  readonly rematchVotes = new Set<number>();
  /** Car ids READY in the menu lobby for the next session (host: the
   * guests' cars; guest: the host's broadcast copy). */
  readonly lobbyReady = new Set<number>();
  /** Host: the latest input streamed for each guest car. */
  readonly remoteInputs = new Map<number, CarInput>();
  /** Host: when each guest car last sent an input, on the host's clock. */
  readonly lastInputAt = new Map<number, number>();
  /** Host: the last pit-crew grade sequence number applied per car. */
  readonly qteSeen = new Map<number, number>();
  /** Host: the car id the next new guest gets. */
  private nextCarId = 1;

  /** Forget every peer (a new room, or leaving one). The pit-crew sequence
   * cursor survives, as it always has: grades are numbered per tab. */
  clear(): void {
    this.peerCars.clear();
    this.profiles.clear();
    this.spectators.clear();
    this.tokens.clear();
    this.parked.clear();
    this.pings.clear();
    this.rematchVotes.clear();
    this.lobbyReady.clear();
    this.remoteInputs.clear();
    this.lastInputAt.clear();
  }

  /** Everyone in the room for the network panel; spectators are marked. */
  nameList(): string[] {
    return [
      ...[...this.profiles.values()].map((p) => p.name),
      ...[...this.spectators.values()].map((n) => `${n} (watching)`),
    ];
  }

  /** The peer already joined, as a driver or a spectator. */
  knows(peerId: number): boolean {
    return this.peerCars.has(peerId) || this.spectators.has(peerId);
  }

  carOf(peerId: number): number | undefined {
    return this.peerCars.get(peerId);
  }

  /** After the grid is rebuilt: new guests number on from every car still
   * held by a connected or parked guest. */
  resetCarIds(): void {
    this.nextCarId = Math.max(0, ...this.peerCars.values(), ...[...this.parked.values()].map((p) => p.carId)) + 1;
  }

  /** A fresh car id for a new guest. */
  allocateCarId(): number {
    return this.nextCarId++;
  }

  addSpectator(peerId: number, name: string): void {
    this.spectators.set(peerId, name);
  }

  /** Register a racing guest. */
  admit(peerId: number, carId: number, profile: PlayerProfile, token?: string): void {
    this.peerCars.set(peerId, carId);
    this.profiles.set(peerId, profile);
    if (token) this.tokens.set(peerId, token);
  }

  /**
   * Forget every trace of a peer: its car, profile, token, spectator seat,
   * input, ping, rematch vote and READY flag. Used when a tab reclaims a car
   * from an older connection, so the old peer leaves no phantom behind.
   */
  private forgetPeer(peerId: number): number | undefined {
    const carId = this.peerCars.get(peerId);
    this.peerCars.delete(peerId);
    this.profiles.delete(peerId);
    this.tokens.delete(peerId);
    this.spectators.delete(peerId);
    this.rematchVotes.delete(peerId);
    if (carId !== undefined) {
      this.lobbyReady.delete(carId);
      this.remoteInputs.delete(carId);
      this.lastInputAt.delete(carId);
      this.pings.delete(carId);
    }
    return carId;
  }

  /**
   * A returning guest's car, if their token still holds one: either a car
   * still registered under an old peer id (the drop has not been noticed
   * yet), or a parked car whose grace period has not run out. `hasCar` says
   * whether the car is still on the grid.
   *
   * A token held by a peer whose connection is still open is rejected: a
   * duplicated tab that cloned `sessionStorage` must not steal a car from a
   * driver who is still racing. `isOpen` is supplied by the transport.
   */
  reclaimCar(
    token: string | undefined, peerId: number, hasCar: (carId: number) => boolean,
    now = Date.now(), isOpen?: (peerId: number) => boolean,
  ): number | undefined {
    if (!token) return undefined;
    for (const [oldPeer, t] of this.tokens) {
      if (t !== token || oldPeer === peerId) continue;
      // The same token on an open connection is a duplicate tab, not a
      // reconnect: refuse it and leave the live driver untouched.
      if (isOpen?.(oldPeer)) return undefined;
      const carId = this.forgetPeer(oldPeer);
      if (carId !== undefined && hasCar(carId)) return carId;
    }
    const parked = this.parked.get(token);
    this.parked.delete(token);
    if (parked && parked.until > now && hasCar(parked.carId)) return parked.carId;
    return undefined;
  }

  /**
   * A peer went away. A spectator is simply forgotten; a driver's car is
   * parked under their token for `RECONNECT_GRACE_MS`, so they can reclaim
   * it by reconnecting from the same tab.
   */
  drop(peerId: number, now = Date.now()): DroppedPeer {
    const watcher = this.spectators.get(peerId);
    if (watcher !== undefined) {
      this.spectators.delete(peerId);
      return { kind: 'spectator', name: watcher };
    }
    const carId = this.peerCars.get(peerId);
    const name = this.profiles.get(peerId)?.name ?? `Player ${peerId}`;
    const token = this.tokens.get(peerId);
    const wasReady = carId !== undefined && this.lobbyReady.has(carId);
    this.forgetPeer(peerId);
    if (carId !== undefined && token) {
      this.parked.set(token, { carId, until: now + RECONNECT_GRACE_MS });
    }
    return { kind: 'driver', carId, name, token, wasReady };
  }

  /** The input a guest car is driven by, created released on first use. */
  remoteInput(carId: number): CarInput {
    let input = this.remoteInputs.get(carId);
    if (!input) {
      input = emptyInput();
      this.remoteInputs.set(carId, input);
    }
    return input;
  }

  /**
   * Apply a guest's streamed input; a pit-crew grade counts only once.
   * Everything is clamped and coerced here as well as at the transport
   * boundary, so `clamp(NaN)` can never leak into the simulation.
   */
  applyInput(carId: number, msg: RemoteInputMessage, now = Date.now()): void {
    const input = this.remoteInput(carId);
    const throttle = Number(msg.throttle);
    input.throttle = Number.isFinite(throttle) ? clamp(throttle, 0, 1) : 0;
    input.laneChangeHeld = msg.laneChangeHeld === true;
    input.horn = !!msg.horn;
    this.lastInputAt.set(carId, now);
    const qte = msg.qte;
    if (Array.isArray(qte) && qte.length >= 2) {
      const seq = Number(qte[0]);
      const grade = Number(qte[1]);
      if (Number.isFinite(seq) && seq !== this.qteSeen.get(carId)) {
        this.qteSeen.set(carId, seq);
        input.pitQte = Number.isFinite(grade) ? clamp(Math.round(grade), 0, 3) : 0;
      }
    }
  }

  /**
   * Release the controls of any guest car that has not sent an input for
   * `timeout` ms. A backgrounded tab stops streaming while the host keeps
   * simulating, so without this its last throttle would stay pinned down.
   * Returns the car ids that were released.
   */
  decayStaleInputs(now = Date.now(), timeout = INPUT_TIMEOUT_MS): number[] {
    const released: number[] = [];
    for (const [carId, input] of this.remoteInputs) {
      const last = this.lastInputAt.get(carId);
      if (last === undefined || now - last <= timeout) continue;
      if (input.throttle !== 0 || input.laneChangeHeld || input.horn) {
        input.throttle = 0;
        input.laneChangeHeld = false;
        input.horn = false;
        released.push(carId);
      }
    }
    return released;
  }

  /**
   * Drop parked cars whose reconnect grace has elapsed. Returns the car ids
   * the host must now hand to an AI or remove.
   */
  expireParked(now = Date.now()): number[] {
    const expired: number[] = [];
    for (const [token, parked] of this.parked) {
      if (parked.until > now) continue;
      this.parked.delete(token);
      expired.push(parked.carId);
    }
    return expired;
  }

  /** A guest echoed our ping stamped `sentAt`; `now` on the same clock. */
  recordPong(peerId: number, sentAt: number, now: number): void {
    const carId = this.peerCars.get(peerId);
    if (carId !== undefined) this.pings.set(carId, Math.max(0, now - sentAt));
  }

  setLobbyReady(carId: number, ready: boolean): void {
    if (ready) this.lobbyReady.add(carId); else this.lobbyReady.delete(carId);
  }

  /** Guest: take over the host's list of READY cars. */
  replaceLobbyReady(ids: number[]): void {
    this.lobbyReady.clear();
    for (const id of ids) this.lobbyReady.add(id);
  }

  /** Names of the racing guests not READY yet. */
  notReadyNames(): string[] {
    return [...this.peerCars]
      .filter(([, carId]) => !this.lobbyReady.has(carId))
      .map(([peerId, carId]) => this.profiles.get(peerId)?.name ?? `Player ${carId + 1}`);
  }

  /**
   * A guest's rematch vote, which is also a READY for the next race.
   * Null when the peer has no car; otherwise the tally after the vote.
   */
  voteRematch(peerId: number, want: boolean): { name: string; votes: number; needed: number } | null {
    const carId = this.peerCars.get(peerId);
    if (carId === undefined) return null;
    if (want) this.rematchVotes.add(peerId); else this.rematchVotes.delete(peerId);
    this.setLobbyReady(carId, want);
    return {
      name: this.profiles.get(peerId)?.name ?? 'A guest',
      votes: this.rematchVotes.size,
      needed: this.peerCars.size,
    };
  }
}
