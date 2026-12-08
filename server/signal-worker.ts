/**
 * Self-hosted room signalling for SlotCar Arena (optional).
 *
 * The game normally signals through the free public PeerJS server. Build it
 * with VITE_SIGNAL_URL=wss://<your worker>/ to use this Worker instead; the
 * client side is `RoomSignaller` in src/net/signalling.ts, which documents
 * the protocol. One Durable Object ("lobby") keeps every open room in
 * memory: the service only relays offer/answer codes, never game traffic.
 *
 * With TURN_KEY_ID and TURN_KEY_API_TOKEN set (Cloudflare Realtime TURN),
 * every host and guest also gets short-lived TURN credentials with its
 * room/joined reply, so players behind symmetric NAT still connect.
 *
 * Deploy: see server/wrangler.toml.
 */
import { generateRoomCode, normaliseRoomCode } from '../src/net/signalling';

// Minimal Workers runtime types, so this file needs no extra packages.
interface DurableObjectId { readonly name?: string }
interface DurableObjectStub { fetch(request: Request): Promise<Response> }
interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}
interface WorkerSocket {
  accept(): void;
  send(text: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', fn: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close' | 'error', fn: () => void): void;
}
declare const WebSocketPair: { new (): { 0: WorkerSocket; 1: WorkerSocket } };

export interface Env {
  ROOMS: DurableObjectNamespace;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

const MAX_CAPACITY = 32;
const MAX_SIGNAL = 16_384;
const TURN_TTL = 6 * 3600;

interface Room {
  host: WorkerSocket;
  guests: Map<number, WorkerSocket>;
  nextGuest: number;
  capacity: number;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('SlotCar Arena signalling: connect with a WebSocket', { status: 426 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName('lobby')).fetch(request);
  },
};

export class Rooms {
  private readonly rooms = new Map<string, Room>();

  constructor(_state: unknown, private readonly env: Env) {}

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const socket = pair[1];
    socket.accept();
    const send = (msg: object) => { try { socket.send(JSON.stringify(msg)); } catch { /* closed */ } };
    let code: string | null = null;
    let guestId: number | null = null;

    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string' || event.data.length > MAX_SIGNAL + 256) return;
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(event.data) as Record<string, unknown>; } catch { return; }
      void this.handle(msg, socket, send, {
        get code() { return code; },
        set code(v) { code = v; },
        get guestId() { return guestId; },
        set guestId(v) { guestId = v; },
      });
    });
    const leave = () => {
      const room = code ? this.rooms.get(code) : undefined;
      if (!room) return;
      if (guestId === null && room.host === socket) {
        this.rooms.delete(code!);
      } else if (guestId !== null) {
        room.guests.delete(guestId);
        try { room.host.send(JSON.stringify({ t: 'left', guestId })); } catch { /* host gone */ }
      }
    };
    socket.addEventListener('close', leave);
    socket.addEventListener('error', leave);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  private async handle(
    msg: Record<string, unknown>,
    socket: WorkerSocket,
    send: (msg: object) => void,
    me: { code: string | null; guestId: number | null },
  ): Promise<void> {
    switch (msg.t) {
      case 'host': {
        if (me.code) return;
        const wanted = typeof msg.code === 'string' ? normaliseRoomCode(msg.code) : null;
        if (wanted && this.rooms.has(wanted)) {
          send({ t: 'error', reason: 'That room code is still in use' });
          return;
        }
        let code = wanted;
        while (!code || this.rooms.has(code)) code = generateRoomCode();
        const capacity = Math.max(1, Math.min(MAX_CAPACITY, Math.floor(Number(msg.capacity) || MAX_CAPACITY)));
        this.rooms.set(code, { host: socket, guests: new Map(), nextGuest: 1, capacity });
        me.code = code;
        send({ t: 'room', code, ...(await this.ice()) });
        return;
      }
      case 'join': {
        if (me.code) return;
        const code = typeof msg.code === 'string' ? normaliseRoomCode(msg.code) : null;
        const room = code ? this.rooms.get(code) : undefined;
        if (!code || !room) { send({ t: 'error', reason: 'No such room' }); return; }
        if (room.guests.size >= room.capacity) { send({ t: 'error', reason: 'The room is full' }); return; }
        const id = room.nextGuest++;
        room.guests.set(id, socket);
        me.code = code;
        me.guestId = id;
        send({ t: 'joined', guestId: id, ...(await this.ice()) });
        try { room.host.send(JSON.stringify({ t: 'guest', guestId: id })); } catch { /* host gone */ }
        return;
      }
      case 'signal': {
        const room = me.code ? this.rooms.get(me.code) : undefined;
        if (!room || typeof msg.data !== 'string' || msg.data.length > MAX_SIGNAL) return;
        if (me.guestId === null) {
          const target = room.guests.get(Number(msg.to));
          try { target?.send(JSON.stringify({ t: 'signal', from: 'host', data: msg.data })); } catch { /* gone */ }
        } else if (msg.to === 'host') {
          try { room.host.send(JSON.stringify({ t: 'signal', from: me.guestId, data: msg.data })); } catch { /* gone */ }
        }
        return;
      }
    }
  }

  /** Short-lived TURN credentials from Cloudflare Realtime, if configured. */
  private async ice(): Promise<{ ice?: unknown[] }> {
    const { TURN_KEY_ID: id, TURN_KEY_API_TOKEN: token } = this.env;
    if (!id || !token) return {};
    try {
      const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: TURN_TTL }),
      });
      if (!res.ok) return {};
      const body = await res.json() as { iceServers?: unknown };
      const servers = Array.isArray(body.iceServers) ? body.iceServers : body.iceServers ? [body.iceServers] : [];
      return servers.length ? { ice: servers } : {};
    } catch {
      return {};
    }
  }
}
