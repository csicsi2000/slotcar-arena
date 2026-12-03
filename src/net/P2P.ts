import type { MapDefinition, RaceSnapshot } from '../core/types';
import { uid } from '../core/types';
import type { Handshake } from './signalling';

export type P2PRole = 'host' | 'guest';

/**
 * Everything that crosses the data channel. Guests send their profile once
 * (hello), then inputs and READY toggles; the host owns the simulation and
 * answers with the map, the car assignment and 30 Hz snapshots.
 */
export type NetMessage =
  /** Guest → host on connect: who is driving, in which paint and body. */
  | { type: 'hello'; name: string; colorIndex?: number; design?: number }
  /** Guest → host: the driver changed their name / paint / body in the menu. */
  | { type: 'profile'; name: string; colorIndex: number; design: number }
  | { type: 'welcome'; carId: number; hostName: string }
  | { type: 'map'; map: MapDefinition }
  | {
    type: 'input'; seq: number; throttle: number; brake: boolean; laneChangeHeld: boolean;
    horn?: boolean;
  }
  | { type: 'ready'; ready: boolean }
  | { type: 'state'; snapshot: RaceSnapshot };

export interface P2PHandlers {
  onMessage(peerId: number, msg: NetMessage): void;
  onConnected(peerId: number): void;
  onDisconnected(peerId: number): void;
  onLog(text: string): void;
}

interface Peer {
  id: number;
  pc: RTCPeerConnection;
  channel?: RTCDataChannel;
  /** Correlates an answer code with the exact invite it replies to. */
  inviteId?: string;
}

const PREFIX = 'SCA1:';
/** Marks an invite/reply link: `#sca=<encoded code>` at the end of the game URL. */
const LINK_MARKER = '#sca=';
const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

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
 * WebRTC transport. The host creates one invite per guest. Today the codes
 * travel by hand (manual signalling, see the network modal) and no
 * signalling, relay or game server is ever contacted (STUN is only used for
 * NAT address discovery and the game still works on a LAN without it). The
 * class implements `Handshake`, so the prepared RoomSignaller in
 * signalling.ts can drive the very same handshake through a room service.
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

  constructor(handlers: P2PHandlers) {
    this.handlers = handlers;
  }

  setIceServers(servers: RTCIceServer[]): void {
    this.extraIce = [...servers];
  }

  /** ICE configuration for the next peer connection. */
  iceServers(): RTCIceServer[] {
    return [...(P2P.useStun ? ICE_SERVERS : []), ...this.extraIce];
  }

  private createPeer(): Peer {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers() });
    const peer: Peer = { id: 0, pc };
    pc.onconnectionstatechange = () => {
      // Closing a connection ourselves also fires this event; don't report a
      // "player left" for a deliberate leave or a fresh handshake.
      if (this.closed || pc.connectionState !== 'failed') return;
      if (peer.id) this.handlers.onDisconnected(peer.id);
    };
    return peer;
  }

  private attachChannel(peer: Peer, channel: RTCDataChannel): void {
    peer.channel = channel;
    channel.onopen = () => {
      this.handlers.onConnected(peer.id || -1);
    };
    channel.onclose = () => {
      if (this.closed) return;
      if (peer.id) this.handlers.onDisconnected(peer.id);
    };
    channel.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        this.handlers.onMessage(peer.id || 0, JSON.parse(event.data) as NetMessage);
      } catch (err) {
        console.warn('Malformed network message', err);
      }
    };
  }

  // ---------- Host side ----------

  /** Create a fresh invite code for one guest. Call once per guest. */
  async createInvite(): Promise<string> {
    if (this.role !== 'host') throw new Error('Only the host can create invites');
    const peer = this.createPeer();
    const channel = peer.pc.createDataChannel('slotcar', { ordered: true });
    this.attachChannel(peer, channel);
    const offer = await peer.pc.createOffer();
    await peer.pc.setLocalDescription(offer);
    await waitForIce(peer.pc);
    peer.inviteId = uid('i_');
    this.pending.push(peer);
    return encodeDescription(peer.pc.localDescription!, peer.inviteId);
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
    await peer.pc.setRemoteDescription(desc);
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
    if (this.guestPeer) {
      this.guestPeer.channel?.close();
      this.guestPeer.pc.close();
    }
    const peer = this.createPeer();
    peer.id = 0;
    peer.pc.ondatachannel = (event) => this.attachChannel(peer, event.channel);
    await peer.pc.setRemoteDescription(desc);
    const answer = await peer.pc.createAnswer();
    await peer.pc.setLocalDescription(answer);
    await waitForIce(peer.pc);
    this.guestPeer = peer;
    this.handlers.onLog('Answer generated — paste it back to the host');
    this.watchConnection(peer);
    return encodeDescription(peer.pc.localDescription!, inviteId);
  }

  private watchConnection(peer: Peer): void {
    window.setTimeout(() => {
      if (!this.closed && peer.channel?.readyState !== 'open') {
        this.handlers.onLog('Connection is taking long — try toggling STUN and creating a fresh invite.');
      }
    }, 12000);
  }

  // ---------- Shared ----------

  send(peerId: number | null, msg: NetMessage): void {
    const targets = peerId === null
      ? [...this.peers.values()]
      : [...this.peers.values()].filter((p) => p.id === peerId);
    for (const peer of targets) this.sendTo(peer, msg);
  }

  /** Guest -> host. */
  sendToHost(msg: NetMessage): void {
    if (this.guestPeer) this.sendTo(this.guestPeer, msg);
  }

  private sendTo(peer: Peer, msg: NetMessage): void {
    if (peer.channel?.readyState === 'open') {
      peer.channel.send(JSON.stringify(msg));
    }
  }

  connectedIds(): number[] {
    return [...this.peers.values()]
      .filter((p) => p.channel?.readyState === 'open')
      .map((p) => p.id);
  }

  close(): void {
    this.closed = true;
    for (const peer of [...this.peers.values(), ...this.pending, ...(this.guestPeer ? [this.guestPeer] : [])]) {
      peer.channel?.close();
      peer.pc.close();
    }
    this.peers.clear();
    this.pending = [];
    this.guestPeer = null;
  }

  get isClosed(): boolean {
    return this.closed;
  }
}
