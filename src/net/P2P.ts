import type { MapDefinition, RaceSnapshot, Vec2 } from '../core/types';

export type P2PRole = 'host' | 'guest';

export type NetMessage =
  | { type: 'hello'; name: string }
  | { type: 'welcome'; carId: number; hostName: string }
  | { type: 'map'; map: MapDefinition }
  | { type: 'input'; seq: number; throttle: number; brake: boolean; laneChangeHeld: boolean }
  | { type: 'lane'; seq: number; delta: number }
  | { type: 'pit'; seq: number }
  | { type: 'drag'; seq: number; active: boolean; carId: number; pos: Vec2 | null }
  | { type: 'recover'; carId: number; pos: Vec2 }
  | { type: 'state'; snapshot: RaceSnapshot }
  | { type: 'command'; cmd: 'practice' | 'qualifying' | 'race' | 'safety' | 'skip' }
  | { type: 'chat'; text: string }
  | { type: 'leave' };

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
}

const PREFIX = 'SCA1:';
const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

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

function encodeDescription(desc: RTCSessionDescription | RTCSessionDescriptionInit): string {
  const payload = { type: desc.type, sdp: desc.sdp };
  return PREFIX + btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
}

function decodeDescription(text: string): RTCSessionDescriptionInit {
  const trimmed = text.trim();
  if (!trimmed.startsWith(PREFIX)) throw new Error('This is not a SlotCar Arena invite code');
  const json = decodeURIComponent(escape(atob(trimmed.slice(PREFIX.length))));
  const parsed = JSON.parse(json) as { type: string; sdp: string };
  if ((parsed.type !== 'offer' && parsed.type !== 'answer') || !parsed.sdp) {
    throw new Error('The invite code is incomplete');
  }
  return { type: parsed.type, sdp: parsed.sdp } as RTCSessionDescriptionInit;
}

/**
 * Manual-signalling WebRTC transport. The host creates one invite per guest;
 * no signalling, relay or game server is ever contacted (STUN is only used
 * for NAT address discovery and the game still works on a LAN without it).
 */
export class P2P {
  /** STUN is only used for NAT address discovery; turn it off for local networks. */
  static useStun = true;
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

  private createPeer(): Peer {
    const pc = new RTCPeerConnection({ iceServers: P2P.useStun ? ICE_SERVERS : [] });
    const peer: Peer = { id: 0, pc };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (peer.id) this.handlers.onDisconnected(peer.id);
      }
    };
    return peer;
  }

  private attachChannel(peer: Peer, channel: RTCDataChannel): void {
    peer.channel = channel;
    channel.onopen = () => {
      this.handlers.onConnected(peer.id || -1);
    };
    channel.onclose = () => {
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
    this.pending.push(peer);
    return encodeDescription(peer.pc.localDescription!);
  }

  /** Complete the handshake with a guest's answer code. */
  async acceptAnswer(answerText: string): Promise<number> {
    const desc = decodeDescription(answerText);
    if (desc.type !== 'answer') throw new Error('Expected an answer code, not an offer');
    const peer = this.pending.shift();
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
    const desc = decodeDescription(offerText);
    if (desc.type !== 'offer') throw new Error('Expected an invite code, not an answer');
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
    return encodeDescription(peer.pc.localDescription!);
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
