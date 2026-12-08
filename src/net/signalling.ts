/**
 * Signalling seam: how two browsers swap their WebRTC offer and answer.
 *
 * By default rooms run on the free public PeerJS server (P2P.hostRoom /
 * joinRoom), with manual invite links as the fallback. The room-code helpers
 * below are shared with it. Building with VITE_SIGNAL_URL switches rooms to
 * our own service instead (`server/signal-worker.ts`, a Cloudflare Worker +
 * Durable Object per room); NetSession then drives this module:
 *
 *  - `Handshake` is all a signaller needs from the peer layer; P2P already
 *    implements it (createInvite / acceptAnswer / answerInvite), so a room
 *    signaller can drive the existing transport unchanged.
 *  - `RoomSignaller` is the complete client side of the room protocol below,
 *    with an injectable socket so it is testable without a network.
 *    `signallingConfig()` returns `null` (PeerJS rooms) until a service URL
 *    is configured (VITE_SIGNAL_URL at build time).
 *  - The service can also hand out short-lived TURN credentials (Cloudflare
 *    Realtime TURN) with the room/joined reply; the signaller passes them to
 *    `Handshake.setIceServers` before any peer connection is created, so
 *    players behind symmetric NAT get a relay without any other change.
 *
 * Room protocol (JSON over one WebSocket per browser):
 *
 *   client → service                       service → client
 *   { t: 'host', code?, capacity? }        { t: 'room', code, ice? }
 *   { t: 'join', code }                    { t: 'joined', guestId, ice? }  (to the guest)
 *                                          { t: 'guest', guestId }         (to the host)
 *   { t: 'signal', to, data }              { t: 'signal', from, data }     (relayed)
 *                                          { t: 'left', guestId }          (to the host)
 *                                          { t: 'error', reason }
 *
 * `code` on 'host' asks for a given code (host migration reclaims the old
 * one); `capacity` lets the service turn guests away from a full room before
 * any WebRTC work. The room PIN and the map checksum travel inside the game
 * protocol itself (hello / map), so they work on every signalling path.
 *
 * `to` / `from` are a guestId, or 'host'. `data` is the opaque SCA1 code the
 * manual flow already puts in links, so both paths share one wire format.
 * The service never sees game traffic: once the data channel opens, the
 * socket can be closed.
 */

/** What a signaller needs from the peer layer. P2P implements it. */
export interface Handshake {
  /** Host: a fresh offer code for one new guest. */
  createInvite(): Promise<string>;
  /** Host: complete the handshake with that guest's answer code. */
  acceptAnswer(answer: string): Promise<number>;
  /** Guest: turn the host's offer code into an answer code. */
  answerInvite(offer: string): Promise<string>;
  /** Extra ICE servers (TURN) to use for every peer created from now on. */
  setIceServers(servers: RTCIceServer[]): void;
}

export type SignalTarget = number | 'host';

export type ServiceMessage =
  | { t: 'room'; code: string; ice?: RTCIceServer[] }
  | { t: 'joined'; guestId: number; ice?: RTCIceServer[] }
  | { t: 'guest'; guestId: number }
  | { t: 'signal'; from: SignalTarget; data: string }
  | { t: 'left'; guestId: number }
  | { t: 'error'; reason: string };

export type ClientMessage =
  | { t: 'host'; code?: string; capacity?: number }
  | { t: 'join'; code: string }
  | { t: 'signal'; to: SignalTarget; data: string };

/** The bit of WebSocket the signaller uses (a fake one in tests). */
export interface SignalSocket {
  send(text: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface SignallingConfig {
  /** wss:// URL of the signalling service. */
  url: string;
}

/**
 * The configured signalling service, or null for the manual link flow.
 * Set VITE_SIGNAL_URL at build time to opt in once the Worker exists.
 */
export function signallingConfig(env: Record<string, unknown> = import.meta.env ?? {}): SignallingConfig | null {
  const url = env.VITE_SIGNAL_URL;
  return typeof url === 'string' && /^wss?:\/\//.test(url) ? { url } : null;
}

// ---------- Room codes ----------

/** No 0/O, 1/I/L: a code is read aloud and typed on phones. */
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;
const ROOM_MARKER = '#room=';

export function generateRoomCode(random: () => number = Math.random): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_ALPHABET[Math.floor(random() * ROOM_ALPHABET.length) % ROOM_ALPHABET.length];
  }
  return code;
}

/** Normalise user input into a room code, or null if it cannot be one. */
export function normaliseRoomCode(text: string): string | null {
  const at = text.lastIndexOf(ROOM_MARKER);
  const raw = (at >= 0 ? text.slice(at + ROOM_MARKER.length) : text).trim().toUpperCase();
  const code = raw.replace(/[\s-]/g, '').slice(0, ROOM_CODE_LENGTH);
  if (code.length !== ROOM_CODE_LENGTH) return null;
  for (const ch of code) if (!ROOM_ALPHABET.includes(ch)) return null;
  return code;
}

/** A one-tap join link for a room: `<game url>#room=ABC123`. */
export function roomLink(code: string, base: string): string {
  return `${base}${ROOM_MARKER}${code}`;
}

// ---------- Room signaller ----------

export interface RoomEvents {
  /** Host: the room is open; share this code. */
  onRoom?(code: string): void;
  /** Host: a guest's data channel handshake finished (P2P peer id). */
  onGuestConnected?(peerId: number): void;
  onError?(reason: string): void;
  onLog?(text: string): void;
}

/**
 * Client side of the room protocol: drives a `Handshake` through the
 * signalling service instead of copy-pasted links.
 */
export class RoomSignaller {
  private socket: SignalSocket | null = null;
  private role: 'host' | 'guest' | null = null;

  constructor(
    private readonly config: SignallingConfig,
    private readonly handshake: Handshake,
    private readonly events: RoomEvents = {},
    private readonly connect: (url: string) => SignalSocket = (url) => new WebSocket(url) as unknown as SignalSocket,
  ) {}

  /** Open a room as the host. Guests are handshaken as they arrive.
   * `code` asks for a given room code; `capacity` caps the guests. */
  host(options: { code?: string; capacity?: number } = {}): void {
    const code = options.code ? normaliseRoomCode(options.code) : null;
    this.open('host', {
      t: 'host',
      ...(code ? { code } : {}),
      ...(options.capacity ? { capacity: options.capacity } : {}),
    });
  }

  /** Join a room by code as a guest. */
  join(code: string): void {
    const clean = normaliseRoomCode(code);
    if (!clean) {
      this.events.onError?.('That is not a room code');
      return;
    }
    this.open('guest', { t: 'join', code: clean });
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
    this.role = null;
  }

  private open(role: 'host' | 'guest', hello: ClientMessage): void {
    this.close();
    this.role = role;
    const socket = this.connect(this.config.url);
    this.socket = socket;
    socket.onopen = () => this.send(hello);
    socket.onerror = () => this.events.onError?.('Could not reach the signalling service');
    socket.onclose = () => { if (this.socket === socket) this.socket = null; };
    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let msg: ServiceMessage;
      try {
        msg = JSON.parse(event.data) as ServiceMessage;
      } catch {
        return;
      }
      void this.handle(msg).catch((err) => this.events.onError?.((err as Error).message));
    };
  }

  private send(msg: ClientMessage): void {
    this.socket?.send(JSON.stringify(msg));
  }

  private async handle(msg: ServiceMessage): Promise<void> {
    switch (msg.t) {
      case 'room':
        if (msg.ice?.length) this.handshake.setIceServers(msg.ice);
        this.events.onRoom?.(msg.code);
        return;
      case 'joined':
        if (msg.ice?.length) this.handshake.setIceServers(msg.ice);
        this.events.onLog?.('Joined the room — waiting for the host');
        return;
      case 'guest': {
        if (this.role !== 'host') return;
        const offer = await this.handshake.createInvite();
        this.send({ t: 'signal', to: msg.guestId, data: offer });
        return;
      }
      case 'signal':
        if (this.role === 'host' && msg.from !== 'host') {
          const peerId = await this.handshake.acceptAnswer(msg.data);
          this.events.onGuestConnected?.(peerId);
        } else if (this.role === 'guest' && msg.from === 'host') {
          const answer = await this.handshake.answerInvite(msg.data);
          this.send({ t: 'signal', to: 'host', data: answer });
        }
        return;
      case 'left':
        // A guest closes its signalling socket as soon as its data channel
        // is open; real departures are reported by the peer layer.
        return;
      case 'error':
        this.events.onError?.(msg.reason);
        return;
    }
  }
}
