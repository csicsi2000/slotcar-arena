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
  /** Push-to-pass held (the host decides whether it does anything). */
  boost?: boolean;
  /** Legacy: a grade the guest judged itself. Never trusted any more. */
  qte?: [number, number];
  /** Pit-crew dial press: [sequence number, guest dial clock in ms]. */
  press?: [number, number];
  /** Sequence number of this input message. */
  seq?: number;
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
  /** Host: each spectator's lasting identity (driver id, else token), so a
   * returning watcher is recognised by the social features. */
  readonly spectatorIds = new Map<number, string>();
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
  /** Host after a migration: cars of the old room whose drivers may claim
   * them back by id when they reconnect. */
  readonly claimable = new Set<number>();
  /** Host: when each guest car last sent an input, on the host's clock. */
  readonly lastInputAt = new Map<number, number>();
  /** Host: the last pit-crew press sequence number taken per car. */
  readonly qteSeen = new Map<number, number>();
  /** Host: a pit-crew press waiting to be graded by the host's own dial,
   * as the guest's dial clock in seconds. */
  readonly pendingPress = new Map<number, number>();
  /** Host: the newest input sequence number processed per guest car, echoed
   * in snapshots so the guest can replay what is still unacknowledged. */
  readonly lastSeq = new Map<number, number>();
  /** Host: input messages that never arrived, per guest car. */
  readonly lostInputs = new Map<number, number>();
  /** Host: the car id the next new guest gets. */
  private nextCarId = 1;

  /** Forget every peer (a new room, or leaving one). The pit-crew sequence
   * cursor survives, as it always has: grades are numbered per tab. */
  clear(): void {
    this.peerCars.clear();
    this.profiles.clear();
    this.spectators.clear();
    this.spectatorIds.clear();
    this.tokens.clear();
    this.parked.clear();
    this.pings.clear();
    this.rematchVotes.clear();
    this.lobbyReady.clear();
    this.remoteInputs.clear();
    this.lastInputAt.clear();
    this.claimable.clear();
    this.pendingPress.clear();
    this.lastSeq.clear();
    this.lostInputs.clear();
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

  /** Never hand out these ids to a new guest (cars restored by a host
   * migration). Robot ids at or above `ceiling` are ignored. */
  reserveCarIds(ids: Iterable<number>, ceiling = 50): void {
    for (const id of ids) if (id < ceiling && id >= this.nextCarId) this.nextCarId = id + 1;
  }

  /** A fresh car id for a new guest. */
  allocateCarId(): number {
    return this.nextCarId++;
  }

  addSpectator(peerId: number, name: string, pid?: string, token?: string): void {
    this.spectators.set(peerId, name);
    if (pid) this.spectatorIds.set(peerId, `id:${pid}`);
    else if (token) this.spectatorIds.set(peerId, `tok:${token}`);
  }

  /**
   * A key for a peer that survives reconnects: the persistent driver id,
   * else the reconnect token, else the peer id. Votes and picks are keyed by
   * it, so a guest who drops and comes back replaces rather than doubles
   * them. Null for a peer that has not joined.
   */
  identity(peerId: number): string | null {
    const watcher = this.spectators.get(peerId);
    if (watcher !== undefined) return this.spectatorIds.get(peerId) ?? `peer:${peerId}`;
    if (!this.peerCars.has(peerId)) return null;
    const pid = this.profiles.get(peerId)?.id;
    if (pid) return `id:${pid}`;
    const token = this.tokens.get(peerId);
    return token ? `tok:${token}` : `peer:${peerId}`;
  }

  /** Display name of a joined peer (driver or spectator). */
  nameOf(peerId: number): string | null {
    return this.profiles.get(peerId)?.name ?? this.spectators.get(peerId) ?? null;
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
    this.spectatorIds.delete(peerId);
    this.rematchVotes.delete(peerId);
    if (carId !== undefined) {
      this.lobbyReady.delete(carId);
      this.remoteInputs.delete(carId);
      this.lastInputAt.delete(carId);
      this.pendingPress.delete(carId);
      this.lastSeq.delete(carId);
      this.lostInputs.delete(carId);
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
      this.spectatorIds.delete(peerId);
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
    input.boost = msg.boost === true;
    this.lastInputAt.set(carId, now);
    const seq = Number(msg.seq);
    if (Number.isFinite(seq)) {
      const last = this.lastSeq.get(carId);
      if (last === undefined || seq > last) {
        // Gaps in the sequence are inputs the network lost.
        if (last !== undefined && seq > last + 1) {
          this.lostInputs.set(carId, (this.lostInputs.get(carId) ?? 0) + Math.min(1000, seq - last - 1));
        }
        this.lastSeq.set(carId, seq);
      }
    }
    // A grade the guest judged itself is ignored: only *when* it pressed
    // travels, and the host grades that against its own dial.
    const press = msg.press;
    if (Array.isArray(press) && press.length >= 2) {
      const pressSeq = Number(press[0]);
      const at = Number(press[1]);
      if (Number.isFinite(pressSeq) && Number.isFinite(at) && at >= 0
          && pressSeq !== this.qteSeen.get(carId)) {
        this.qteSeen.set(carId, pressSeq);
        this.pendingPress.set(carId, at / 1000);
      }
    }
  }

  /** Host: take the press waiting for a car, if any. */
  takePress(carId: number): number | undefined {
    const at = this.pendingPress.get(carId);
    this.pendingPress.delete(carId);
    return at;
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
      if (input.throttle !== 0 || input.laneChangeHeld || input.horn || input.boost) {
        input.throttle = 0;
        input.laneChangeHeld = false;
        input.horn = false;
        input.boost = false;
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
