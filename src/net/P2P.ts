import type { CarSetup, MapDefinition, RaceSnapshot } from '../core/types';
import type { Cosmetics } from '../core/Cosmetics';
import { uid } from '../core/types';
import type { Handshake } from './signalling';
import { generateRoomCode, normaliseRoomCode } from './signalling';
import { validateNetMessage } from './validate';
import { SnapshotDecoder } from './SnapshotDelta';
import type { SocialMessage } from './socialMessages';
import type { DataConnection, Peer as PeerJsPeer, PeerError } from 'peerjs';

export type P2PRole = 'host' | 'guest';

/**
 * Everything that crosses the data channel. Guests send their profile once
 * (hello), then inputs and READY toggles; the host owns the simulation and
 * answers with the map, the car assignment and 30 Hz snapshots.
 */
export type NetMessage =
  /** Guest → host on connect: who is driving, in which paint and body. */
  /** Guest → host on connect: who is driving, in which paint, body and
   * setup. `token` identifies this browser across reconnects, so a guest
   * whose connection dropped gets their own car back. `spectator` joins
   * without a car. */
  | {
    type: 'hello'; name: string; colorIndex?: number; design?: number; setup?: CarSetup;
    /** Finish, livery, number and horn (cosmetic only, never checked). */
    cosmetics?: Cosmetics;
    token?: string; spectator?: boolean;
    /** The guest's persistent driver id (championship identity). */
    pid?: string;
    /** Resume handshake: the newest snapshot counter this guest saw before
     * its link dropped, so the host can replay what it missed. */
    resume?: number;
    /** The room PIN, when the host set one. */
    pin?: string;
    /** After a host migration: the car this guest drove under the old host. */
    claim?: number;
  }
  /** Host → guest: the join was refused (room full, wrong PIN). */
  | { type: 'reject'; reason: string }
  /** Guest → host: the driver changed their name / paint / body / setup in the menu. */
  | { type: 'profile'; name: string; colorIndex: number; design: number; setup?: CarSetup; cosmetics?: Cosmetics }
  /** Host → guest: your car (or -1 when spectating). */
  | { type: 'welcome'; carId: number; hostName: string; spectator?: boolean; rejoined?: boolean; party?: boolean }
  /** Host → guest: the host's magnet and gearing, and whether every car in
   * the room runs it (`shared`) or each driver tunes their own. */
  | { type: 'setup'; setup: CarSetup; shared?: boolean }
  /** Guest → host: READY (or not) in the menu lobby for the next session. */
  | { type: 'lobby-ready'; ready: boolean }
  /** Host → guest: which cars are READY in the lobby; `nudge` when the host
   * tried to start and is waiting on someone. */
  | { type: 'lobby'; ready: number[]; nudge?: boolean }
  /** Round-trip timing: either side pings, the other echoes the stamp. */
  | { type: 'ping'; t: number }
  | { type: 'pong'; t: number }
  /** Guest → host: vote for an immediate rematch on the results screen. */
  | { type: 'rematch'; want: boolean }
  /** `checksum` lets the guest verify the circuit arrived intact. */
  | { type: 'map'; map: MapDefinition; checksum?: string }
  | {
    type: 'input'; seq: number; throttle: number; laneChangeHeld: boolean;
    horn?: boolean;
    /** Push-to-pass held. Only a wish: the host owns budget and DRS. */
    boost?: boolean;
    /** Legacy self-graded pit-crew result; the host ignores it. */
    qte?: [number, number];
    /** Latest pit-crew dial press: [sequence number, dial clock in ms]. */
    press?: [number, number];
  }
  | { type: 'ready'; ready: boolean }
  /** Host → guest: a snapshot. `n` counts up per broadcast, so a guest on
   * the unordered state channel can drop one that arrives late. */
  | { type: 'state'; snapshot: RaceSnapshot; n?: number }
  /** Host → guest: a short notice for the guest's screen (host backgrounded,
   * host migrating…). */
  | { type: 'notice'; text: string; kind?: 'info' | 'warn' | 'good' }
  /** Host → guest: a race event the guest missed while it was away, replayed
   * after a resume handshake. */
  | { type: 'missed'; events: { text: string; kind: 'info' | 'warn' | 'penalty' | 'good' }[] }
  /** Predictions, reactions, Driver of the Day and driver ids (socialMessages.ts). */
  | SocialMessage;

export interface P2PHandlers {
  onMessage(peerId: number, msg: NetMessage): void;
  onConnected(peerId: number): void;
  onDisconnected(peerId: number): void;
  onLog(text: string): void;
  /** Guest: the link to the host dropped (not a deliberate leave). */
  onHostLost?(): void;
}

interface Peer {
  id: number;
  /** Manual-link peers own their connection; PeerJS peers use `conn`. */
  pc?: RTCPeerConnection;
  channel?: RTCDataChannel;
  /** A connection made through the PeerJS room service. */
  conn?: DataConnection;
  /** Correlates an answer code with the exact invite it replies to. */
  inviteId?: string;
  /** When this peer last sent anything (for the ping-timeout watchdog). */
  lastSeen?: number;
  /** "This player left" has already been reported for this peer. */
  lost?: boolean;
  /** Unordered side channel for snapshots, so one lost packet never holds
   * every later snapshot back behind it (no head-of-line blocking). */
  stateChannel?: RTCDataChannel;
  stateConn?: DataConnection;
  /** Room guests: pairs the main connection with its state connection. */
  pairKey?: string;
}

/** Label of the unordered snapshot channel. */
const STATE_LABEL = 'slotcar-state';

const PREFIX = 'SCA1:';
/** Marks an invite/reply link: `#sca=<encoded code>` at the end of the game URL. */
const LINK_MARKER = '#sca=';
const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];
/**
 * The free public TURN relays run by the PeerJS project (the same ones its
 * default config uses). Only room connections use them: a relay is what lets
 * two players behind strict NATs reach each other at all.
 */
const PEERJS_TURN: RTCIceServer = {
  urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'],
  username: 'peerjs',
  credential: 'peerjsp',
};
/**
 * Room ids live on the shared public PeerServer (0.peerjs.com), so they are
 * namespaced to keep other apps' peers out of our rooms.
 */
const ROOM_ID_PREFIX = 'slotcar-arena-room-';

export function roomPeerId(code: string): string {
  return ROOM_ID_PREFIX + code;
}

/** Loaded on first use so solo play never downloads the PeerJS client. */
async function createPeerJs(id: string | undefined, iceServers: RTCIceServer[]): Promise<PeerJsPeer> {
  const { Peer } = await import('peerjs');
  // No host option: PeerJS defaults to its free cloud PeerServer.
  const options = { config: { iceServers }, debug: 1 };
  return id ? new Peer(id, options) : new Peer(options);
}

function peerErrorText(err: PeerError<string> | Error): string {
  switch ((err as PeerError<string>).type) {
    case 'peer-unavailable': return 'Room not found — check the code, or ask the host for a fresh link';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed': return 'Could not reach the PeerJS room service — use a manual link instead';
    case 'browser-incompatible': return 'This browser does not support WebRTC';
    default: return err.message || 'Room connection failed';
  }
}

/**
 * Wrap an invite or reply code in a shareable link. The code rides in the URL
 * fragment, so it never touches a server; chat apps also make links one-tap
 * openable, which raw base64 blobs are not. `base` defaults to the current page.
 */
export function codeToLink(code: string, base = location.origin + location.pathname): string {
  return `${base}${LINK_MARKER}${encodeURIComponent(code)}`;
}

/**
 * Accept a raw code, a full link (`https://…#sca=…`) or a bare fragment and
 * return the code inside. Anything that is not a link is passed through
 * untouched so the caller's code validation can produce its own error.
 */
export function codeFromText(text: string): string {
  const trimmed = text.trim();
  const at = trimmed.lastIndexOf(LINK_MARKER);
  if (at < 0) return trimmed;
  // The encoded fragment contains no whitespace, so cut at the first gap to
  // survive links pasted with surrounding prose or chat quoting.
  const raw = trimmed.slice(at + LINK_MARKER.length).split(/\s/, 1)[0];
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** The room code carried by a `#room=CODE` link the page was opened with, or null. */
export function roomCodeFromLocation(): string | null {
  const at = location.hash.lastIndexOf('#room=');
  if (at < 0) return null;
  const code = normaliseRoomCode(location.hash.slice(at));
  history.replaceState(null, '', location.pathname + location.search);
  return code;
}

/** The invite code carried by the URL the page was opened with, or null. */
export function inviteCodeFromLocation(): string | null {
  const at = location.hash.lastIndexOf(LINK_MARKER);
  if (at < 0) return null;
  const code = codeFromText(location.hash.slice(at));
  // Consume the link so a refresh or a shared bookmark cannot re-run a stale
  // invite against a session that no longer exists.
  history.replaceState(null, '', location.pathname + location.search);
  return code.startsWith(PREFIX) ? code : null;
}

function waitForIce(pc: RTCPeerConnection, timeoutMs = 7000): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    let timer: number;
    const done = () => {
      if (pc.iceGatheringState === 'complete') {
        window.clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', done);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', done);
    timer = window.setTimeout(() => {
      pc.removeEventListener('icegatheringstatechange', done);
      resolve();
    }, timeoutMs);
  });
}

function encodeDescription(desc: RTCSessionDescription | RTCSessionDescriptionInit, inviteId?: string): string {
  const payload = { type: desc.type, sdp: desc.sdp, inviteId };
  return PREFIX + btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
}

function decodeDescription(text: string): { desc: RTCSessionDescriptionInit; inviteId?: string } {
  // Pasted text may be a whole link, a bare fragment or the raw code.
  const trimmed = codeFromText(text);
  if (!trimmed.startsWith(PREFIX)) throw new Error('This is not a SlotCar Arena invite code');
  const json = decodeURIComponent(escape(atob(trimmed.slice(PREFIX.length))));
  const parsed = JSON.parse(json) as { type: string; sdp: string; inviteId?: string };
  if ((parsed.type !== 'offer' && parsed.type !== 'answer') || !parsed.sdp) {
    throw new Error('The invite code is incomplete');
  }
  return {
    desc: { type: parsed.type, sdp: parsed.sdp } as RTCSessionDescriptionInit,
    inviteId: typeof parsed.inviteId === 'string' ? parsed.inviteId : undefined,
  };
}

/**
 * WebRTC transport with two ways in:
 *
 *  - Rooms (the default): the host registers a short room code on the free
 *    public PeerJS server (0.peerjs.com) and guests connect by code or by a
 *    `#room=CODE` link. PeerJS only brokers the handshake; game traffic
 *    flows directly between the browsers (or through the free PeerJS TURN
 *    relay when NATs leave no direct path).
 *  - Manual links (fallback): one invite per guest, the SDP travels by hand
 *    and no signalling server is contacted at all.
 *
 * Both kinds of guest end up in the same peer table, so the game sees one
 * transport.
 */
export class P2P implements Handshake {
  /** STUN is only used for NAT address discovery; turn it off for local networks. */
  static useStun = true;
  /** Extra ICE servers — TURN relays with short-lived credentials, handed
   * out by a signalling service. Empty in the manual link flow. */
  private extraIce: RTCIceServer[] = [];
  role: P2PRole = 'host';
  readonly peers = new Map<number, Peer>();
  private pending: Peer[] = [];
  private guestPeer: Peer | null = null;
  private handlers: P2PHandlers;
  private nextPeerId = 1;
  private closed = false;
  /** Our registration on the PeerJS room service, while hosting or joining. */
  private roomPeer: PeerJsPeer | null = null;
  /** Host: the code guests type or open as `#room=CODE`. */
  roomCode: string | null = null;
  /** Guest: the room last joined, for reconnecting after a drop. */
  joinedRoom: string | null = null;
  /** A hostRoom/joinRoom call already in flight: a double-click reuses it
   * instead of leaking a second room or a second guest peer. */
  private hostInFlight: Promise<string> | null = null;
  private joinInFlight: Promise<void> | null = null;
  /** Peers are declared lost after this long without a single message. */
  private static readonly SILENCE_MS = 25_000;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  constructor(handlers: P2PHandlers) {
    this.handlers = handlers;
    // A crashed tab can hold a data channel open long enough for the browser
    // to give up on it. A cheap application-level watchdog closes that gap.
    this.watchdog = setInterval(() => this.checkSilentPeers(), 5000);
  }

  /** Note that a peer is alive (any inbound frame, including its pings). */
  private touch(peer: Peer): void {
    peer.lastSeen = Date.now();
    peer.lost = false;
  }

  /**
   * Report a peer as gone exactly once, whichever transport event gets there
   * first (ICE failure, channel close, error, watchdog). Manual and room
   * connections therefore produce one "player left", not two.
   */
  private reportDisconnect(peer: Peer): void {
    if (this.closed || peer.lost) return;
    peer.lost = true;
    if (peer.id) {
      this.peers.delete(peer.id);
      this.handlers.onDisconnected(peer.id);
    } else if (peer === this.guestPeer) {
      this.handlers.onHostLost?.();
    }
  }

  private checkSilentPeers(): void {
    if (this.closed) return;
    const now = Date.now();
    for (const peer of [...this.peers.values()]) {
      if (!P2P.isOpen(peer)) continue;
      const seen = peer.lastSeen ?? now;
      if (now - seen > P2P.SILENCE_MS) {
        peer.conn?.close();
        peer.channel?.close();
        peer.pc?.close();
        this.reportDisconnect(peer);
      }
    }
  }

  setIceServers(servers: RTCIceServer[]): void {
    this.extraIce = [...servers];
  }

  /** ICE configuration for the next peer connection. */
  iceServers(): RTCIceServer[] {
    return [...(P2P.useStun ? ICE_SERVERS : []), ...this.extraIce];
  }

  private createPeer(): Peer & { pc: RTCPeerConnection } {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers() });
    const peer = { id: 0, pc } as Peer & { pc: RTCPeerConnection };
    pc.onconnectionstatechange = () => {
      // Closing a connection ourselves also fires this event; don't report a
      // "player left" for a deliberate leave or a fresh handshake.
      if (this.closed || pc.connectionState !== 'failed') return;
      this.reportDisconnect(peer);
    };
    return peer;
  }

  /** Inbound frames on any channel of a peer. */
  private receive(peer: Peer, data: unknown): void {
    if (typeof data !== 'string') return;
    this.touch(peer);
    try {
      const raw = JSON.parse(data) as unknown;
      // Snapshots leave unchanged slow fields out: fill them back in first.
      if (raw && typeof raw === 'object' && (raw as { type?: unknown }).type === 'state') {
        const r = raw as { snapshot?: unknown; n?: unknown };
        r.snapshot = this.snapshots.decode(r.snapshot, typeof r.n === 'number' ? r.n : undefined);
        if (!r.snapshot) return;
      }
      const msg = validateNetMessage(raw);
      if (msg) this.handlers.onMessage(peer.id || 0, msg);
    } catch (err) {
      console.warn('Malformed network message', err);
    }
  }

  private attachStateChannel(peer: Peer, channel: RTCDataChannel): void {
    peer.stateChannel = channel;
    channel.onmessage = (event) => this.receive(peer, event.data);
  }

  private attachChannel(peer: Peer, channel: RTCDataChannel): void {
    peer.channel = channel;
    channel.onopen = () => {
      this.touch(peer);
      this.handlers.onConnected(peer.id || -1);
    };
    channel.onclose = () => {
      this.reportDisconnect(peer);
    };
    channel.onmessage = (event) => this.receive(peer, event.data);
  }

  // ---------- Rooms (PeerJS signalling) ----------

  /** ICE servers for room connections: ours plus the PeerJS TURN relays. */
  private roomIceServers(): RTCIceServer[] {
    return P2P.useStun ? [...this.iceServers(), PEERJS_TURN] : this.iceServers();
  }

  /**
   * Host: open a room on the public PeerJS server and accept every guest who
   * connects to it, for as long as the session lasts. Resolves with the code.
   */
  async hostRoom(code?: string): Promise<string> {
    if (this.hostInFlight) return this.hostInFlight;
    const task = this.openRoom(code);
    this.hostInFlight = task;
    try {
      return await task;
    } finally {
      if (this.hostInFlight === task) this.hostInFlight = null;
    }
  }

  private async openRoom(wanted?: string): Promise<string> {
    if (this.role !== 'host') throw new Error('Only the host can open a room');
    if (this.roomCode && this.roomPeer && !this.roomPeer.destroyed) return this.roomCode;
    // Host migration reclaims a given code: the old host's registration can
    // linger on the server for a little while, so keep trying it.
    const attempts = wanted ? 8 : 4;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (wanted && attempt > 0) await new Promise((r) => window.setTimeout(r, 2500));
      const code = wanted ?? generateRoomCode();
      const peer = await createPeerJs(roomPeerId(code), this.roomIceServers());
      try {
        await new Promise<void>((resolve, reject) => {
          peer.once('open', () => resolve());
          peer.once('error', reject);
        });
      } catch (err) {
        peer.destroy();
        // Someone else holds this id on the shared server: roll a new code.
        if ((err as PeerError<string>).type === 'unavailable-id') continue;
        throw new Error(peerErrorText(err as PeerError<string>));
      }
      if (this.closed) {
        peer.destroy();
        throw new Error('The session was closed');
      }
      this.roomPeer = peer;
      this.roomCode = code;
      peer.on('connection', (conn) => this.acceptRoomGuest(conn));
      // The signalling socket can drop (sleep, network change); open data
      // channels survive that, but new guests need the room back.
      peer.on('disconnected', () => {
        if (!this.closed && !peer.destroyed) window.setTimeout(() => peer.reconnect(), 1500);
      });
      peer.on('error', (err) => {
        if (!this.closed) this.handlers.onLog(`Room: ${peerErrorText(err)}`);
      });
      return code;
    }
    throw new Error('Could not reserve a room code — try again');
  }

  /** Host: state connections that arrived before their main connection. */
  private orphanState = new Map<string, DataConnection>();

  private acceptRoomGuest(conn: DataConnection): void {
    const meta = (conn.metadata ?? {}) as { pair?: unknown; state?: unknown };
    const pair = typeof meta.pair === 'string' ? meta.pair.slice(0, 40) : undefined;
    if (meta.state === true) {
      // The unordered snapshot side channel of a guest: pair it with that
      // guest's main connection (which may not be open yet).
      const owner = pair ? [...this.peers.values()].find((p) => p.pairKey === pair) : undefined;
      if (owner) owner.stateConn = conn;
      else if (pair) this.orphanState.set(pair, conn);
      conn.on('data', (data) => { if (owner) this.receive(owner, data); });
      conn.on('close', () => { if (pair) this.orphanState.delete(pair); });
      return;
    }
    const peer: Peer = { id: 0, conn, pairKey: pair };
    if (pair && this.orphanState.has(pair)) {
      peer.stateConn = this.orphanState.get(pair);
      this.orphanState.delete(pair);
    }
    conn.on('open', () => {
      if (this.closed) { conn.close(); return; }
      peer.id = this.nextPeerId++;
      this.peers.set(peer.id, peer);
      this.handlers.onLog(`Player ${peer.id} connected`);
      this.handlers.onConnected(peer.id);
    });
    this.wireRoomConnection(peer, conn);
  }

  /**
   * Guest: join a room by code (or a pasted `#room=` link). Resolves once the
   * data channel to the host is open.
   */
  async joinRoom(text: string): Promise<void> {
    // A double-click on Join must reuse the attempt in flight, not race two
    // handshakes and leave one of them dangling.
    if (this.joinInFlight) return this.joinInFlight;
    const task = this.joinRoomNow(text);
    this.joinInFlight = task;
    try {
      await task;
    } finally {
      if (this.joinInFlight === task) this.joinInFlight = null;
    }
  }

  private async joinRoomNow(text: string): Promise<void> {
    if (this.role !== 'guest') throw new Error('Switch to Join mode first');
    const code = normaliseRoomCode(text);
    if (!code) throw new Error('That is not a room code — it has 6 letters and digits');
    this.joinedRoom = code;
    this.leaveGuestPeer();
    this.roomPeer?.destroy();
    const room = await createPeerJs(undefined, this.roomIceServers());
    this.roomPeer = room;
    await new Promise<void>((resolve, reject) => {
      // The open event and the 20 s timeout race each other. Whichever wins
      // must settle the promise once and cancel the loser, or a late timeout
      // destroys a connection that has already opened.
      let settled = false;
      let timer: number | undefined;
      let fail: (err: PeerError<string> | Error) => void;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        room.off('error', fail);
        if (err) {
          room.destroy();
          reject(new Error(peerErrorText(err)));
        } else {
          // Connected. The room service is no longer needed by a guest once
          // the snapshot side channel is up too (or has had time to be).
          const leaveRoom = () => { if (!room.destroyed && !room.disconnected) room.disconnect(); };
          const state = this.guestPeer?.stateConn;
          if (state && !state.open) {
            const t = window.setTimeout(leaveRoom, 5000);
            state.once('open', () => { window.clearTimeout(t); leaveRoom(); });
          } else leaveRoom();
          this.handlers.onConnected(-1);
          resolve();
        }
      };
      fail = (err: PeerError<string> | Error) => finish(err as Error);
      room.once('error', fail);
      room.once('open', () => {
        if (settled) return;
        const pair = uid('p_');
        const conn = room.connect(roomPeerId(code), { reliable: true, serialization: 'raw', metadata: { pair } });
        // Unordered side channel for snapshots (see Peer.stateConn).
        const stateConn = room.connect(roomPeerId(code), {
          reliable: false, serialization: 'raw', label: STATE_LABEL, metadata: { pair, state: true },
        });
        const peer: Peer = { id: 0, conn, stateConn, pairKey: pair };
        stateConn.on('data', (data) => this.receive(peer, data));
        this.guestPeer = peer;
        this.wireRoomConnection(peer, conn);
        timer = window.setTimeout(() => {
          if (!conn.open) finish(new Error('The host did not answer — check the code, or try a manual link'));
        }, 20000);
        conn.once('open', () => finish());
      });
    });
  }

  private wireRoomConnection(peer: Peer, conn: DataConnection): void {
    conn.on('data', (data) => this.receive(peer, data));
    conn.on('close', () => {
      if (!peer.id) this.handlers.onLog('Lost the connection to the host');
      this.reportDisconnect(peer);
    });
    // A WebRTC error is as final as a close: route it through the same
    // single-report path so a failure cannot be swallowed.
    conn.on('error', (err) => {
      console.warn('Room connection error', err);
      this.handlers.onLog(`Connection error: ${(err as Error)?.message ?? 'unknown'}`);
      this.reportDisconnect(peer);
    });
    // A crashed tab or a dropped network never says goodbye, and the browser
    // only declares the link 'failed' after a long timeout. Give a
    // 'disconnected' link a few seconds to recover, then let the driver go.
    let lost: number | undefined;
    conn.on('iceStateChanged', (state) => {
      window.clearTimeout(lost);
      if (state === 'disconnected') {
        lost = window.setTimeout(() => {
          if (conn.peerConnection?.iceConnectionState === 'disconnected') {
            conn.close();
            this.reportDisconnect(peer);
          }
        }, 8000);
      }
    });
  }

  private leaveGuestPeer(): void {
    if (!this.guestPeer) return;
    this.guestPeer.stateConn?.close();
    this.guestPeer.conn?.close();
    this.guestPeer.channel?.close();
    this.guestPeer.pc?.close();
    this.guestPeer = null;
  }

  // ---------- Host side ----------

  /** Create a fresh invite code for one guest. Call once per guest. */
  async createInvite(): Promise<string> {
    if (this.role !== 'host') throw new Error('Only the host can create invites');
    const peer = this.createPeer();
    const channel = peer.pc.createDataChannel('slotcar', { ordered: true });
    this.attachChannel(peer, channel);
    // Snapshots go on their own unordered, no-retransmit channel: a stale
    // snapshot is worthless, so a lost one is simply skipped.
    this.attachStateChannel(peer, peer.pc.createDataChannel(STATE_LABEL, { ordered: false, maxRetransmits: 0 }));
    const pc = peer.pc;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIce(pc);
    peer.inviteId = uid('i_');
    this.pending.push(peer);
    return encodeDescription(pc.localDescription!, peer.inviteId);
  }

  /** Complete the handshake with a guest's answer code. */
  async acceptAnswer(answerText: string): Promise<number> {
    const { desc, inviteId } = decodeDescription(answerText);
    if (desc.type !== 'answer') throw new Error('Expected an answer code, not an offer');
    // Match the answer to its invite rather than blindly taking the oldest
    // pending peer; the UI only keeps the most recent invite code visible.
    const index = inviteId
      ? this.pending.findIndex((p) => p.inviteId === inviteId)
      : 0;
    const peer = index >= 0 ? this.pending.splice(index, 1)[0] : undefined;
    if (!peer) throw new Error('Create an invite first');
    await peer.pc!.setRemoteDescription(desc);
    peer.id = this.nextPeerId++;
    this.peers.set(peer.id, peer);
    this.handlers.onLog(`Player ${peer.id} connected`);
    this.watchConnection(peer);
    return peer.id;
  }

  // ---------- Guest side ----------

  /** Turn a host invite into an answer code to paste back to the host. */
  async answerInvite(offerText: string): Promise<string> {
    if (this.role !== 'guest') throw new Error('Switch to Join mode first');
    const { desc, inviteId } = decodeDescription(offerText);
    if (desc.type !== 'offer') throw new Error('Expected an invite code, not an answer');
    // Starting a second handshake must not leak the first peer connection.
    this.leaveGuestPeer();
    const peer = this.createPeer();
    const pc = peer.pc;
    peer.id = 0;
    pc.ondatachannel = (event) => {
      if (event.channel.label === STATE_LABEL) this.attachStateChannel(peer, event.channel);
      else this.attachChannel(peer, event.channel);
    };
    await pc.setRemoteDescription(desc);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIce(pc);
    this.guestPeer = peer;
    this.handlers.onLog('Answer generated — paste it back to the host');
    this.watchConnection(peer);
    return encodeDescription(pc.localDescription!, inviteId);
  }

  private watchConnection(peer: Peer): void {
    window.setTimeout(() => {
      if (!this.closed && peer.channel?.readyState !== 'open') {
        this.handlers.onLog('Connection is taking long — try toggling STUN and creating a fresh invite.');
      }
    }, 12000);
  }

  // ---------- Shared ----------

  /** Bytes handed to the transport, for the network overlay. */
  bytesSent = 0;

  /** Guest: rebuilds the host's delta snapshots. */
  private snapshots = new SnapshotDecoder();

  /** Guest: a new host baseline (fresh welcome). */
  resetSnapshots(): void {
    this.snapshots.reset();
  }

  send(peerId: number | null, msg: NetMessage): void {
    const targets = peerId === null
      ? [...this.peers.values()]
      : [...this.peers.values()].filter((p) => p.id === peerId);
    if (targets.length === 0) return;
    // Serialise once for the whole room, not once per guest.
    const text = JSON.stringify(msg);
    const unordered = msg.type === 'state';
    for (const peer of targets) this.sendText(peer, text, unordered);
  }

  /** Guest -> host. */
  sendToHost(msg: NetMessage): void {
    if (this.guestPeer) this.sendText(this.guestPeer, JSON.stringify(msg), false);
  }

  private sendText(peer: Peer, text: string, unordered: boolean): void {
    this.bytesSent += text.length;
    if (unordered) {
      if (peer.stateConn?.open) { void peer.stateConn.send(text); return; }
      if (peer.stateChannel?.readyState === 'open') {
        try { peer.stateChannel.send(text); return; } catch { /* fall back to the main channel */ }
      }
    }
    if (peer.conn) {
      if (peer.conn.open) void peer.conn.send(text);
    } else if (peer.channel?.readyState === 'open') {
      peer.channel.send(text);
    }
  }

  /** Back from the back/forward cache: re-register the room, or report a
   * dead host link so the guest reconnects. */
  resume(): void {
    if (this.closed) return;
    if (this.roomPeer && !this.roomPeer.destroyed && this.roomPeer.disconnected && this.role === 'host') {
      this.roomPeer.reconnect();
    }
    if (this.role === 'guest' && this.guestPeer && !P2P.isOpen(this.guestPeer)) this.reportDisconnect(this.guestPeer);
  }

  /** Host: close one guest's link (a refused join). */
  dropPeer(peerId: number): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    peer.lost = true;
    this.peers.delete(peerId);
    peer.stateConn?.close();
    peer.stateChannel?.close();
    peer.conn?.close();
    peer.channel?.close();
    peer.pc?.close();
  }

  private static isOpen(peer: Peer): boolean {
    return peer.conn ? peer.conn.open : peer.channel?.readyState === 'open';
  }

  connectedIds(): number[] {
    return [...this.peers.values()]
      .filter((p) => P2P.isOpen(p))
      .map((p) => p.id);
  }

  close(): void {
    this.closed = true;
    if (this.watchdog !== null) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    for (const conn of this.orphanState.values()) conn.close();
    this.orphanState.clear();
    for (const peer of [...this.peers.values(), ...this.pending, ...(this.guestPeer ? [this.guestPeer] : [])]) {
      peer.stateConn?.close();
      peer.stateChannel?.close();
      peer.conn?.close();
      peer.channel?.close();
      peer.pc?.close();
    }
    this.peers.clear();
    this.pending = [];
    this.guestPeer = null;
    this.roomPeer?.destroy();
    this.roomPeer = null;
    this.roomCode = null;
  }

  get isClosed(): boolean {
    return this.closed;
  }
}
