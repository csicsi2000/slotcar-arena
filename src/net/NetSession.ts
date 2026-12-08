import type { CarInput, CarSetup, MapDefinition, RaceSnapshot } from '../core/types';
import { CAR_COLORS } from '../core/types';
import { SnapshotEncoder } from './SnapshotDelta';
import { cleanName, sanitizeProfile, type PlayerProfile } from '../core/Profile';
import { mapChecksum } from '../track/MapFormat';
import { P2P, type NetMessage } from './P2P';
import { normaliseRoomCode, RoomSignaller, signallingConfig, type SignallingConfig } from './signalling';
import { Roster } from './Roster';
import { isSocialMessage, type SocialMessage } from './socialMessages';

/** Car id of a guest who joined only to watch. */
export const SPECTATOR_ID = -1;

export type NetRole = 'solo' | 'host' | 'guest';
export type ToastKind = 'info' | 'warn' | 'good';

/** The host's `welcome` as a guest receives it. */
export type WelcomeMessage = Extract<NetMessage, { type: 'welcome' }>;

/**
 * What the network session needs from the game. The session owns the
 * transport, the wire protocol and the room roster; everything that touches
 * the race, the map or the screen goes through here.
 */
export interface NetHost {
  // ----- Feedback -----
  toast(text: string, kind?: ToastKind): void;
  /** A line in the network panel's log. */
  netLog(text: string): void;
  /** The room's member list changed (network panel). */
  peersChanged(): void;
  /** The menu's players panel should show the current drivers. */
  playersChanged(): void;
  /** Redraw the menu if it is open. */
  refreshMenu(): void;

  // ----- Host -----
  currentMap(): MapDefinition;
  /** The name guests see for the host ('Party' for a party screen). */
  hostName(): string;
  isParty(): boolean;
  /** The magnet and gearing every car runs when the setup is shared. */
  roomSetup(): CarSetup;
  sharedSetup(): boolean;
  /** A session is under way (late joiners start from the pit lane). */
  sessionRunning(): boolean;
  hasCar(carId: number): boolean;
  /** Put a newly joined guest's car on the grid. */
  addGuestCar(carId: number, peerId: number, profile: PlayerProfile): void;
  /** A guest's car is driven by its human again (or parked as a robot). */
  setCarHuman(carId: number, human: boolean): void;
  /** A guest changed name / paint / body / setup in their menu. */
  applyGuestProfile(carId: number, peerId: number, profile: PlayerProfile): void;
  /** A guest's READY in a gated weekend stage. */
  setWeekendReady(carId: number, ready: boolean): void;
  /** The lobby tally for READY toasts. */
  lobbyInfo(): { readyCount: number; guests: number } | null;
  /** Every racing guest voted for a rematch and the countdown ran out. */
  startRematch(): void;
  /** Optional room PIN ('' for none) and the most drivers the room takes. */
  roomPin(): string;
  roomCapacity(): number;

  // ----- Guest -----
  /** The local driver, sent to the host on connect. */
  localProfile(): PlayerProfile;
  onWelcome(msg: WelcomeMessage): void;
  onMap(map: MapDefinition): void;
  onSetup(setup: CarSetup, shared: boolean): void;
  /** A host snapshot arrived at `at` (performance.now()). */
  onSnapshot(snapshot: RaceSnapshot, at: number): void;
  /** The host's lobby READY list arrived (already in the roster). */
  onLobby(nudge: boolean): void;
  /** The host refused the join (room full, wrong PIN). */
  onReject(reason: string): void;
  /** Reconnecting gave up: the host is gone. `code` is the room it ran. */
  onHostGone(code: string | null): void;
  /** The link state changed (reconnecting started or ended). */
  linkChanged(): void;

  // ----- Both -----
  /** A prediction, reaction, Driver of the Day or driver-id message
   * (already validated). The host gets the guests' side, guests the host's. */
  onSocial?(peerId: number, msg: SocialMessage): void;
  /** Host: a peer left (after the roster dropped it). */
  peerLeft?(peerId: number): void;
}

/** Network health for the overlay. */
export interface NetStats {
  role: NetRole;
  /** Round trip to the host (guest) or the worst guest (host), ms. */
  pingMs: number | null;
  reconnects: number;
  reconnecting: boolean;
  /** Seconds since the newest snapshot arrived (guest). */
  snapshotAge: number | null;
  /** Input messages the host never received, all guests. */
  lostInputs: number;
  /** Bytes per second handed to the transport. */
  sendRate: number;
  peers: number;
}

/** A guest's identity for reconnecting: kept per browser tab. */
export function netToken(): string {
  const KEY = 'slotcar.netToken';
  try {
    let token = sessionStorage.getItem(KEY);
    if (!token) {
      token = Math.random().toString(36).slice(2) + Date.now().toString(36);
      sessionStorage.setItem(KEY, token);
    }
    return token;
  } catch {
    return 'tab-' + Math.random().toString(36).slice(2);
  }
}

/**
 * One multiplayer session, host or guest: the P2P transport, the message
 * handling, connect / disconnect / reconnect, and the host's roster.
 */
export class NetSession {
  readonly roster = new Roster();
  private _role: NetRole = 'solo';
  private _p2p: P2P | null = null;
  /** Bumped whenever the transport is replaced, so async flows can tell
   * that the session they started in is gone. */
  private _generation = 0;
  /** Guest: join without a car, just to watch. */
  spectatorJoin = false;
  /** Guest: the PIN to present to a locked room. */
  pin = '';
  /** Guest after a host migration: the car to claim back from the new host. */
  claim: number | null = null;
  /** Guest: reconnecting after the host link dropped. */
  reconnecting = false;
  /** Our own signalling service (VITE_SIGNAL_URL), or null for PeerJS rooms. */
  private readonly signal: SignallingConfig | null = signallingConfig();
  /** Host: the open room on our signalling service, kept for the session. */
  private signaller: RoomSignaller | null = null;
  private serviceRoom: Promise<string> | null = null;
  /** Guest: resolves a service join once the data channel to the host opens. */
  private guestOpen: (() => void) | null = null;
  private rematchTimer: number | undefined;
  private lastBroadcast = 0;
  private lastPing = 0;
  private lastInputSend = 0;
  private seq = 0;
  /** Host: snapshot broadcast counter. Guest: the newest one received. */
  private snapshotN = 0;
  /** Leaves unchanged slow fields out of most snapshots (see SnapshotDelta). */
  private encoder = new SnapshotEncoder();
  private lastSnapshotAt = 0;
  /** Host: recent race events with the snapshot counter they first rode
   * on, so a resuming guest gets what it missed. */
  private eventLog: { n: number; id: number; text: string; kind: 'info' | 'warn' | 'penalty' | 'good' }[] = [];
  private reconnectCount = 0;
  private rateWindow = { at: 0, bytes: 0, rate: 0 };

  constructor(private readonly host: NetHost) {}

  /** Sequence number of the newest input message sent (guest). */
  get inputSeq(): number { return this.seq; }

  /** Network health for the overlay. */
  stats(now = performance.now()): NetStats {
    const p2p = this._p2p;
    if (p2p && now - this.rateWindow.at > 1000) {
      const span = (now - this.rateWindow.at) / 1000;
      this.rateWindow.rate = this.rateWindow.at > 0 ? (p2p.bytesSent - this.rateWindow.bytes) / span : 0;
      this.rateWindow.at = now;
      this.rateWindow.bytes = p2p.bytesSent;
    }
    let lost = 0;
    for (const n of this.roster.lostInputs.values()) lost += n;
    const pings = [...this.roster.pings.values()];
    return {
      role: this._role,
      pingMs: this._role === 'host' ? (pings.length ? Math.max(...pings) : null) : null,
      reconnects: this.reconnectCount,
      reconnecting: this.reconnecting,
      snapshotAge: this._role === 'guest' && this.lastSnapshotAt > 0 ? (now - this.lastSnapshotAt) / 1000 : null,
      lostInputs: lost,
      sendRate: this.rateWindow.rate,
      peers: p2p?.connectedIds().length ?? 0,
    };
  }

  get role(): NetRole { return this._role; }
  /** A transport is open (hosting or joined). */
  get active(): boolean { return this._p2p !== null; }
  get generation(): number { return this._generation; }

  // ---------- Lifecycle ----------

  /** Open a fresh session as host or guest, dropping any previous one. */
  start(role: 'host' | 'guest'): void {
    this.closeSignaller();
    this._p2p?.close();
    this._role = role;
    this.roster.clear();
    this.reconnecting = false;
    this.resetSessionState();
    // Tag this transport so a late packet or callback from a closed room can
    // never overwrite the state of the session that replaced it.
    const generation = ++this._generation;
    const current = () => generation === this._generation;
    this._p2p = new P2P({
      onMessage: (peer, msg) => { if (current()) this.onMessage(peer, msg); },
      onConnected: (peer) => { if (current()) this.onPeerConnected(peer); },
      onDisconnected: (peer) => { if (current()) this.onPeerDisconnected(peer); },
      onLog: (text) => { if (current()) this.host.netLog(text); },
      onHostLost: () => { if (current()) void this.reconnectToHost(); },
    });
    this._p2p.role = role;
  }

  /** Leave the session and go back to solo. */
  stop(): void {
    this.closeSignaller();
    this._p2p?.close();
    this._p2p = null;
    this._generation++;
    this._role = 'solo';
    this.spectatorJoin = false;
    this.reconnecting = false;
    this.roster.clear();
    this.resetSessionState();
  }

  /** Everything scoped to one transport: a timer or counter from an old
   * session must never act on the next one. */
  private resetSessionState(): void {
    window.clearTimeout(this.rematchTimer);
    this.rematchTimer = undefined;
    this.snapshotN = 0;
    this.encoder.reset();
    this.lastSnapshotAt = 0;
    this.eventLog = [];
    this.reconnectCount = 0;
  }

  /** The page came back from the back/forward cache. */
  resumeAfterBfcache(): void {
    this._p2p?.resume();
  }

  /** Tear the channels down (the tab is closing) without resetting state. */
  closeTransport(): void {
    this._p2p?.close();
  }

  // ---------- Connecting ----------

  /** Host: open a PeerJS room; resolves to its code. */
  async hostRoom(): Promise<string> {
    if (!this._p2p) throw new Error('Not in a multiplayer session');
    if (this.signal) return this.hostOnService(this._p2p, this.signal);
    return this._p2p.hostRoom();
  }

  /** Guest: join a room by code or link. */
  async joinRoom(code: string): Promise<void> {
    const p2p = this._p2p;
    if (!p2p) return;
    if (this.signal) await this.joinOnService(p2p, this.signal, code);
    else await p2p.joinRoom(code);
  }

  /** Host migration: open the room under the code the old host used. */
  async reclaimRoom(code: string): Promise<string> {
    if (!this._p2p) throw new Error('Not in a multiplayer session');
    if (this.signal) return this.hostOnService(this._p2p, this.signal, code);
    return this._p2p.hostRoom(code);
  }

  // ---------- Own signalling service ----------

  private closeSignaller(): void {
    this.signaller?.close();
    this.signaller = null;
    this.serviceRoom = null;
    this.guestOpen = null;
  }

  /**
   * Host: open a room on our signalling service. It hands out TURN
   * credentials with the room and handshakes every guest who arrives for as
   * long as the session lasts. Resolves with the room code.
   */
  private hostOnService(p2p: P2P, config: SignallingConfig, code?: string): Promise<string> {
    if (this.serviceRoom && !code) return this.serviceRoom;
    this.signaller?.close();
    const task = new Promise<string>((resolve, reject) => {
      let settled = false;
      const settle = (err: Error | null, room?: string) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (err) {
          if (this.serviceRoom === task) this.closeSignaller();
          reject(err);
        } else {
          resolve(room!);
        }
      };
      const timer = window.setTimeout(() => settle(new Error('The signalling service did not answer')), 15000);
      const signaller = new RoomSignaller(config, p2p, {
        onRoom: (room) => settle(null, room),
        onGuestConnected: (peer) => this.host.netLog(`Player ${peer} finished the handshake`),
        onError: (reason) => {
          if (!settled) settle(new Error(reason));
          else this.host.netLog(reason);
        },
        onLog: (text) => this.host.netLog(text),
      });
      this.signaller = signaller;
      signaller.host({ code, capacity: this.host.roomCapacity() });
    });
    this.serviceRoom = task;
    return task;
  }

  /**
   * Guest: join a room through our signalling service. Resolves once the data
   * channel to the host is open; the service socket is closed after that.
   */
  private joinOnService(p2p: P2P, config: SignallingConfig, text: string): Promise<void> {
    const code = normaliseRoomCode(text);
    if (!code) return Promise.reject(new Error('That is not a room code — it has 6 letters and digits'));
    p2p.joinedRoom = code;
    this.signaller?.close();
    let signaller: RoomSignaller | null = null;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (err: Error | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        this.guestOpen = null;
        signaller?.close();
        if (this.signaller === signaller) this.signaller = null;
        if (err) reject(err);
        else resolve();
      };
      const timer = window.setTimeout(() => settle(new Error('The host did not answer — is the room still open?')), 20000);
      this.guestOpen = () => settle(null);
      signaller = new RoomSignaller(config, p2p, {
        onError: (reason) => settle(new Error(reason)),
        onLog: (log) => this.host.netLog(log),
      });
      this.signaller = signaller;
      signaller.join(code);
    });
  }

  /** Host: a manual invite code ('' without a session). */
  async createInvite(): Promise<string> {
    return await this._p2p?.createInvite() ?? '';
  }

  /** Host: accept a guest's manual reply. */
  async acceptAnswer(answer: string): Promise<void> {
    await this._p2p?.acceptAnswer(answer);
  }

  /** Guest: answer a manual invite ('' without a session). */
  async answerInvite(offer: string): Promise<string> {
    return await this._p2p?.answerInvite(offer) ?? '';
  }

  /** Guest: the host link dropped — try the room again a few times. */
  private async reconnectToHost(): Promise<void> {
    const p2p = this._p2p;
    const code = p2p?.joinedRoom;
    if (!p2p || this._role !== 'guest' || this.reconnecting) return;
    if (!code) {
      this.host.toast('Lost the connection to the host.', 'warn');
      this.host.onHostGone(null);
      return;
    }
    this.reconnecting = true;
    this.host.linkChanged();
    for (let attempt = 1; attempt <= 5; attempt++) {
      await new Promise((r) => window.setTimeout(r, 1500 + attempt * 1000));
      if (this._p2p !== p2p || this._role !== 'guest') return;
      this.host.netLog(`Reconnecting to room ${code}… (try ${attempt}/5)`);
      try {
        await this.joinRoom(code);
        if (this._p2p !== p2p) return;
        this.reconnecting = false;
        this.reconnectCount++;
        this.host.linkChanged();
        this.host.toast('Reconnected', 'good');
        return;
      } catch { /* next attempt */ }
    }
    if (this._p2p !== p2p) return;
    this.reconnecting = false;
    this.host.linkChanged();
    this.host.onHostGone(code);
  }

  /** Guest: try the room once more (from the "reconnecting" screen). */
  retryHost(): void {
    if (this._role === 'guest' && !this.reconnecting) void this.reconnectToHost();
  }

  /** The room code the guest joined (for host migration), if any. */
  get joinedRoom(): string | null { return this._p2p?.joinedRoom ?? null; }

  // ---------- Sending ----------

  /** Host: to every guest (or one). No-op without a session. */
  send(peerId: number | null, msg: NetMessage): void {
    this._p2p?.send(peerId, msg);
  }

  /** Guest: to the host. No-op without a session. */
  sendToHost(msg: NetMessage): void {
    this._p2p?.sendToHost(msg);
  }

  /** Host: a new circuit for every guest. */
  sendMap(map: MapDefinition): void {
    if (this._role !== 'guest' && this._p2p) this._p2p.send(null, this.mapMessage(map));
  }

  private mapMessage(map: MapDefinition): NetMessage {
    return { type: 'map', map, checksum: mapChecksum(map) };
  }

  /** Host: a short notice on every guest's screen. */
  notice(text: string, kind: 'info' | 'warn' | 'good' = 'info'): void {
    if (this._role === 'host') this._p2p?.send(null, { type: 'notice', text, kind });
  }

  /** Host: tell every guest who is READY in the lobby. */
  broadcastLobby(nudge = false): void {
    if (this._role !== 'host') return;
    this._p2p?.send(null, { type: 'lobby', ready: [...this.roster.lobbyReady], nudge });
  }

  /**
   * Host, every simulated frame: stamp the guests' pings on the snapshot,
   * send it at 30 Hz and ping every two seconds.
   */
  publishSnapshot(snapshot: RaceSnapshot, now: number): void {
    if (!this._p2p) return;
    const guests = new Set(this.roster.peerCars.values());
    for (const car of snapshot.cars) {
      if (guests.has(car.id)) car.human = true;
      const ping = this.roster.pings.get(car.id);
      if (ping !== undefined) car.ping = ping;
      const ack = this.roster.lastSeq.get(car.id);
      if (ack !== undefined) car.ack = ack;
    }
    // 33 ms snapshots (30 Hz) feed the guests' interpolation buffers with
    // fine enough steps that the render delay can stay under ~100 ms.
    if (now - this.lastBroadcast > 33) {
      const n = ++this.snapshotN;
      this.logEvents(snapshot, n);
      this._p2p.send(null, { type: 'state', snapshot: this.encoder.encode(snapshot) as unknown as RaceSnapshot, n });
      this.lastBroadcast = now;
    }
    if (now - this.lastPing > 2000) {
      this._p2p.send(null, { type: 'ping', t: now });
      this.lastPing = now;
    }
  }

  /**
   * Guest, every frame: stream the local input to the host at ~30 Hz.
   * `read` is only called when a message is due.
   */
  streamInput(now: number, read: () => { input: CarInput; press?: [number, number] }): void {
    if (this._role !== 'guest' || !this._p2p || now - this.lastInputSend <= 33) return;
    const { input, press } = read();
    this._p2p.sendToHost({
      type: 'input', seq: ++this.seq, throttle: input.throttle,
      laneChangeHeld: input.laneChangeHeld, horn: input.horn,
      ...(input.boost ? { boost: true } : {}),
      ...(press ? { press } : {}),
    });
    this.lastInputSend = now;
  }

  /** Host: remember new race events with the snapshot they rode on. */
  private logEvents(snapshot: RaceSnapshot, n: number): void {
    const newest = this.eventLog.length ? this.eventLog[this.eventLog.length - 1].id : -1;
    for (const e of snapshot.events) {
      if (e.id > newest) this.eventLog.push({ n, id: e.id, text: e.text, kind: e.kind });
    }
    if (this.eventLog.length > 60) this.eventLog.splice(0, this.eventLog.length - 60);
  }

  /** Host: a new session started — forget the rematch votes. */
  cancelRematch(): void {
    this.roster.rematchVotes.clear();
    window.clearTimeout(this.rematchTimer);
    this.rematchTimer = undefined;
  }

  // ---------- Peers ----------

  private onPeerConnected(peerId: number): void {
    if (peerId > 0 && this._p2p) {
      this._p2p.send(peerId, this.mapMessage(this.host.currentMap()));
      this.host.peersChanged();
      this.host.toast(`Player ${peerId} connected`, 'good');
    } else if (peerId === -1 && this._p2p) {
      this.guestOpen?.();
      const profile = this.host.localProfile();
      this._p2p.sendToHost({
        type: 'hello', name: profile.name,
        colorIndex: profile.colorIndex, design: profile.design, setup: profile.setup,
        ...(profile.cosmetics ? { cosmetics: profile.cosmetics } : {}),
        ...(profile.id ? { pid: profile.id } : {}),
        token: netToken(), spectator: this.spectatorJoin,
        // Resume: what we saw last, so the host can fill the gap.
        ...(this.snapshotN > 0 ? { resume: this.snapshotN } : {}),
        ...(this.pin ? { pin: this.pin } : {}),
        ...(this.claim !== null ? { claim: this.claim } : {}),
      });
      this.host.netLog(this.spectatorJoin ? 'Connected to host — joining as a spectator.' : 'Connected to host — waiting for your car assignment.');
    }
  }

  private onPeerDisconnected(peerId: number): void {
    const left = this.roster.drop(peerId);
    this.host.peerLeft?.(peerId);
    if (left.kind === 'spectator') {
      this.host.peersChanged();
      this.host.playersChanged();
      this.host.toast(`${left.name} stopped watching`);
      return;
    }
    if (left.wasReady) this.broadcastLobby();
    // Their car stays on the grid but no longer counts as a waiting human,
    // otherwise the weekend's READY gate could never complete. They can
    // reclaim it by reconnecting from the same tab for a while.
    if (left.carId !== undefined) this.host.setCarHuman(left.carId, false);
    this.host.peersChanged();
    this.host.toast(`${left.name} left${left.token && left.carId !== undefined ? ' — their car waits two minutes for them to reconnect' : ''}`, 'warn');
    this.host.playersChanged();
  }

  // ---------- Messages ----------

  private onMessage(peerId: number, msg: NetMessage): void {
    const host = this.host;
    const roster = this.roster;
    if (isSocialMessage(msg)) {
      // Guest-sent social messages only count from a peer that has joined.
      const fromGuest = msg.type === 'predict' || msg.type === 'react' || msg.type === 'dotd-vote';
      if (fromGuest ? this._role === 'host' && roster.knows(peerId) : this._role === 'guest') host.onSocial?.(peerId, msg);
      return;
    }
    switch (msg.type) {
      case 'hello': {
        if (this._role !== 'host' || !this._p2p || roster.knows(peerId)) return;
        const pin = host.roomPin();
        if (pin && msg.pin !== pin) {
          this.refuse(peerId, msg.pin ? 'Wrong room PIN' : 'This room needs a PIN');
          return;
        }
        if (msg.spectator) {
          const name = cleanName(msg.name) || 'Spectator';
          roster.addSpectator(peerId, name, msg.pid, msg.token);
          this._p2p.send(peerId, this.mapMessage(host.currentMap()));
          this.encoder.forceKey();
          this._p2p.send(peerId, {
            type: 'welcome', carId: SPECTATOR_ID, hostName: host.hostName(),
            spectator: true, party: host.isParty(),
          });
          host.playersChanged();
          host.peersChanged();
          host.toast(`${name} is watching`, 'good');
          return;
        }
        let reclaimed = roster.reclaimCar(
          msg.token, peerId, (id) => host.hasCar(id), Date.now(),
          (id) => !!this._p2p?.connectedIds().includes(id),
        );
        // After a host migration the new host knows nobody's token, so a
        // returning driver claims their old car by id, once.
        if (reclaimed === undefined && msg.claim !== undefined && roster.claimable.has(msg.claim)
            && host.hasCar(msg.claim) && ![...roster.peerCars.values()].includes(msg.claim)) {
          roster.claimable.delete(msg.claim);
          reclaimed = msg.claim;
        }
        if (reclaimed === undefined && roster.peerCars.size >= host.roomCapacity()) {
          this.refuse(peerId, `The room is full (${host.roomCapacity()} drivers) — join as a spectator instead`);
          return;
        }
        const carId = reclaimed ?? roster.allocateCarId();
        // Older clients send only a name; their paint follows the car number.
        const profile = sanitizeProfile({
          name: msg.name,
          colorIndex: msg.colorIndex ?? carId % CAR_COLORS.length,
          design: msg.design,
          setup: msg.setup,
          cosmetics: msg.cosmetics,
          id: msg.pid,
        });
        roster.admit(peerId, carId, profile, msg.token);
        // A guest can arrive at any time: between sessions they take the next
        // grid slot, mid-session they roll out of their pit box.
        const live = host.sessionRunning();
        if (reclaimed !== undefined) host.setCarHuman(carId, true);
        else host.addGuestCar(carId, peerId, profile);
        // Map first, then the welcome: loading the map resets the guest's
        // view, and the car id must survive that.
        this._p2p.send(peerId, this.mapMessage(host.currentMap()));
        this.encoder.forceKey();
        this._p2p.send(peerId, {
          type: 'welcome', carId, hostName: host.hostName(),
          rejoined: reclaimed !== undefined, party: host.isParty(),
        });
        this._p2p.send(peerId, { type: 'setup', setup: host.roomSetup(), shared: host.sharedSetup() });
        this.broadcastLobby();
        // Resume handshake: replay the race events the guest missed while
        // its link was down (only for a returning driver).
        if (reclaimed !== undefined && msg.resume !== undefined) {
          const missed = this.eventLog.filter((e) => e.n > msg.resume!).slice(-30)
            .map((e) => ({ text: e.text, kind: e.kind }));
          if (missed.length) this._p2p.send(peerId, { type: 'missed', events: missed });
        }
        host.peersChanged();
        host.toast(
          reclaimed !== undefined ? `${profile.name} reconnected — back in their car`
            : live ? `${profile.name} joined mid-session — out of the pit lane` : `${profile.name} joined as car ${carId + 1}`,
          'good',
        );
        host.playersChanged();
        break;
      }
      case 'profile': {
        const carId = roster.carOf(peerId);
        if (carId === undefined) return;
        // A profile change (rename, new paint) keeps the driver's identity
        // from the hello: only that one counts.
        const id = roster.profiles.get(peerId)?.id;
        const profile = { ...sanitizeProfile(msg), ...(id ? { id } : {}) };
        roster.profiles.set(peerId, profile);
        host.applyGuestProfile(carId, peerId, profile);
        host.peersChanged();
        host.playersChanged();
        break;
      }
      case 'welcome':
        if (this._role !== 'guest') break;
        // A fresh car assignment: count snapshots from this host anew.
        this.snapshotN = 0;
        this._p2p?.resetSnapshots();
        host.onWelcome(msg);
        break;
      case 'map':
        if (this._role !== 'guest') break;
        if (msg.checksum && msg.checksum !== mapChecksum(msg.map)) {
          host.netLog('The circuit arrived damaged — asking the host again.');
          host.toast('The circuit did not arrive intact; it will be resent when you rejoin', 'warn');
        }
        host.onMap(msg.map);
        break;
      case 'reject':
        if (this._role === 'guest') host.onReject(msg.reason);
        break;
      case 'notice':
        if (this._role === 'guest') host.toast(msg.text, msg.kind);
        break;
      case 'missed':
        if (this._role === 'guest' && msg.events.length) {
          host.netLog(`While you were away: ${msg.events.map((e) => e.text).join(' · ')}`);
          const last = msg.events.slice(-3);
          for (const e of last) host.toast(e.text, e.kind === 'penalty' ? 'warn' : e.kind);
        }
        break;
      case 'setup':
        if (this._role === 'guest') host.onSetup(msg.setup, msg.shared !== false);
        break;
      case 'state': {
        if (this._role !== 'guest') break;
        // Snapshots ride an unordered channel: one that arrives after a
        // newer one is simply stale. A much smaller counter is a new host.
        if (msg.n !== undefined) {
          if (msg.n <= this.snapshotN && this.snapshotN - msg.n < 300) break;
          this.snapshotN = msg.n;
        }
        this.lastSnapshotAt = performance.now();
        host.onSnapshot(msg.snapshot, this.lastSnapshotAt);
        break;
      }
      case 'input': {
        const carId = roster.carOf(peerId);
        if (carId === undefined) return;
        roster.applyInput(carId, msg, performance.now());
        break;
      }
      case 'ready': {
        // Guest READY toggles arrive here; the host owns the weekend state.
        const carId = roster.carOf(peerId);
        if (carId === undefined) return;
        host.setWeekendReady(carId, msg.ready);
        break;
      }
      case 'ping':
        if (this._role === 'guest') this._p2p?.sendToHost({ type: 'pong', t: msg.t });
        break;
      case 'pong':
        roster.recordPong(peerId, msg.t, performance.now());
        break;
      case 'rematch':
        if (this._role === 'host') this.onRematchVote(peerId, msg.want);
        break;
      case 'lobby-ready': {
        const carId = roster.carOf(peerId);
        if (this._role !== 'host' || carId === undefined) return;
        roster.setLobbyReady(carId, msg.ready);
        const name = roster.profiles.get(peerId)?.name ?? `Player ${carId + 1}`;
        const info = host.lobbyInfo();
        if (msg.ready && info) {
          host.toast(info.readyCount >= info.guests
            ? `${name} is READY — every guest is set`
            : `${name} is READY (${info.readyCount}/${info.guests})`, 'good');
        }
        this.broadcastLobby();
        host.refreshMenu();
        break;
      }
      case 'lobby':
        if (this._role === 'guest') {
          roster.replaceLobbyReady(Array.isArray(msg.ready) ? msg.ready.filter((n) => Number.isFinite(n)) : []);
          host.onLobby(!!msg.nudge);
        }
        break;
    }
  }

  /** Host: turn a guest away with a reason, then close its link. */
  private refuse(peerId: number, reason: string): void {
    const p2p = this._p2p;
    if (!p2p) return;
    p2p.send(peerId, { type: 'reject', reason });
    this.host.netLog(`Refused a guest: ${reason}`);
    window.setTimeout(() => { if (this._p2p === p2p) p2p.dropPeer(peerId); }, 400);
  }

  /** Host: when every racing guest asks for a rematch, start one. */
  private onRematchVote(peerId: number, want: boolean): void {
    const tally = this.roster.voteRematch(peerId, want);
    if (!tally) return;
    // A rematch vote is a READY for the next race as well.
    this.broadcastLobby();
    if (!want) return;
    if (tally.votes < tally.needed) {
      this.host.toast(`${tally.name} wants a rematch (${tally.votes}/${tally.needed}) — press Race again to start it`, 'info');
      return;
    }
    // A repeated vote must not re-arm the countdown, and a countdown from a
    // session that has since been left must never start a race in the next.
    if (this.rematchTimer !== undefined) return;
    this.host.toast('Everyone wants a rematch — lights in 4 seconds', 'good');
    const generation = this._generation;
    this.rematchTimer = window.setTimeout(() => {
      this.rematchTimer = undefined;
      if (this._role !== 'host' || this._generation !== generation) return;
      this.host.startRematch();
    }, 4000);
  }
}
